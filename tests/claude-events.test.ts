import { describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  collectClaudeEvents,
  collectClaudeSubagentBacklog,
  isSubagentSession,
  parseClaudeJsonl,
} from '@/lib/adapters/claude-events'
import { createDb, insertEvents, eventTokenGroups } from '@/lib/db'
import { createMemoryCursorStore } from '@/lib/fileCursor'

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-session.jsonl'), 'utf8')

describe('parseClaudeJsonl', () => {
  it('只解析带 usage 的 assistant 行，跳过非法行', () => {
    const events = parseClaudeJsonl(fixture, 'myproj')
    expect(events).toHaveLength(3)
    expect(events.map((e) => e.dedupeKey)).toEqual(['claude:a-001', 'claude:a-002', 'claude:a-003'])
  })

  it('分开记录常规输入、缓存写入、缓存读取', () => {
    const [first] = parseClaudeJsonl(fixture, 'myproj')
    expect(first.inputTokens).toBe(2)
    expect(first.cacheWriteTokens).toBe(30985)
    expect(first.cacheReadTokens).toBe(20423)
    expect(first.outputTokens).toBe(854)
    expect(first.model).toBe('claude-fable-5')
    expect(first.project).toBe('myproj')
    expect(first.ts).toBe(Math.floor(Date.parse('2026-07-21T03:00:10.000Z') / 1000))
  })
})

describe('collectClaudeEvents', () => {
  it('按目录扫描 jsonl 并按 sinceTs 过滤事件', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-events-'))
    const projDir = path.join(base, 'projects', '-Users-dev-Desktop-myself-demo')
    fs.mkdirSync(projDir, { recursive: true })
    fs.writeFileSync(path.join(projDir, 's1.jsonl'), fixture)

    const all = await collectClaudeEvents(base, 0)
    expect(all).toHaveLength(3)
    expect(all[0].project).toBe('Desktop-myself-demo')

    const since = Math.floor(Date.parse('2026-07-21T03:00:30.000Z') / 1000)
    const later = await collectClaudeEvents(base, since)
    expect(later.map((e) => e.dedupeKey)).toEqual(['claude:a-002', 'claude:a-003'])
  })
})

describe('子代理会话', () => {
  // 子代理的日志埋在 projects/<项目>/<会话>/subagents/ 下。只扫顶层会把它们
  // 整块漏掉：真出过这个问题，大量带 usage 的记录一条都没进过库。

  const makeTree = () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sub-'))
    const proj = path.join(base, 'projects', '-Users-dev-Desktop-myself-demo')
    const nested = path.join(proj, 'sess-uuid', 'subagents', 'workflows', 'wf_1')
    fs.mkdirSync(nested, { recursive: true })
    fs.writeFileSync(path.join(proj, 's1.jsonl'), fixture)
    fs.writeFileSync(path.join(nested, 'agent-x.jsonl'), fixture.replace(/a-00/g, 'sub-00'))
    return base
  }

  it('递归扫到子代理的用量', async () => {
    const events = await collectClaudeEvents(makeTree(), 0)
    expect(events).toHaveLength(6) // 顶层 3 + 子代理 3
    expect(events.some((e) => e.dedupeKey === 'claude:sub-001')).toBe(true)
  })

  it('子代理的用量归到所属项目，而不是会话或工作流的 id', async () => {
    // 父目录是 wf_1。用父目录名的话，项目列表里会冒出一堆 uuid 和 wf_ 前缀
    const events = await collectClaudeEvents(makeTree(), 0)
    expect(new Set(events.map((e) => e.project))).toEqual(new Set(['Desktop-myself-demo']))
  })

  it('补采只取子代理那一层，且不受 mtime 影响', async () => {
    // 常规增量按 mtime 过滤，而这些文件的 mtime 早老于游标，永远进不来。
    // 补采必须无视 mtime，也不该重复扫顶层——那部分早就在库里了。
    const backlog = await collectClaudeSubagentBacklog(makeTree())
    expect(backlog).toHaveLength(3)
    expect(backlog.every((e) => e.dedupeKey.startsWith('claude:sub-'))).toBe(true)
  })

  it('isSubagentSession 只认路径里独立的 subagents 段', () => {
    expect(isSubagentSession('/a/projects/p/s/subagents/x.jsonl')).toBe(true)
    expect(isSubagentSession('/a/projects/p/s1.jsonl')).toBe(false)
    // 不能用 includes 子串匹配：项目就叫 my-subagents-tool 时会被整个误判
    expect(isSubagentSession('/a/projects/my-subagents-tool/s1.jsonl')).toBe(false)
  })
})

describe('流式重复行去重', () => {
  // Claude Code 在消息生成期间会把同一条消息反复追加进 JSONL：uuid 每行都换，
  // message.id 不变，usage 是累计值。按 uuid 去重会把一次调用算成四次，
  // 这会让全站成本虚高好几倍。
  const streamed = [
    { uuid: 'u1', out: 10, ts: '2026-01-15T10:00:00.000Z' },
    { uuid: 'u2', out: 10, ts: '2026-01-15T10:00:01.000Z' },
    { uuid: 'u3', out: 250, ts: '2026-01-15T10:00:02.000Z' },
  ]
    .map((r) =>
      JSON.stringify({
        type: 'assistant',
        uuid: r.uuid,
        timestamp: r.ts,
        message: {
          id: 'msg_SAME',
          model: 'claude-opus-4-8',
          usage: {
            input_tokens: 2,
            cache_creation_input_tokens: 30000,
            cache_read_input_tokens: 0,
            output_tokens: r.out,
          },
        },
      }),
    )
    .join('\n')

  it('同一 message.id 的多行共用一个去重键', () => {
    const events = parseClaudeJsonl(streamed, 'demo')
    expect(events).toHaveLength(3)
    expect(new Set(events.map((e) => e.dedupeKey)).size).toBe(1)
    expect(events[0].dedupeKey).toBe('claude:msg_SAME')
  })

  it('入库后只剩一条，且 output 取到流式最终值而不是首行残值', () => {
    const db = createDb(':memory:')
    insertEvents(db, parseClaudeJsonl(streamed, 'demo'))
    const rows = eventTokenGroups(db, 0)
    expect(rows).toHaveLength(1)
    expect(rows[0].outputTokens).toBe(250) // 不是首行的 10
    expect(rows[0].cacheWriteTokens).toBe(30000) // 没有被累加成 3 倍
  })

  it('缺少 message.id 的老格式退回 uuid，不会把不同消息并成一条', () => {
    const legacy = [
      { uuid: 'a' },
      { uuid: 'b' },
    ]
      .map((r) =>
        JSON.stringify({
          type: 'assistant',
          uuid: r.uuid,
          timestamp: '2026-01-15T10:00:00.000Z',
          message: { model: 'claude-opus-4-8', usage: { output_tokens: 5 } },
        }),
      )
      .join('\n')
    const events = parseClaudeJsonl(legacy, 'demo')
    expect(new Set(events.map((e) => e.dedupeKey)).size).toBe(2)
  })
})

describe('字节游标增量采集', () => {
  // 主循环每 60 秒一拍，活跃会话每轮只长几 KB。没有字节游标就要把整个文件重啃
  // 一遍，代价随文件长度线性增长——长期使用的会话能长到几百 MB。

  const line = (id: string, out: number) =>
    JSON.stringify({
      type: 'assistant',
      uuid: `u-${id}`,
      timestamp: '2026-08-01T10:00:00.000Z',
      message: { id, model: 'claude-opus-5', usage: { output_tokens: out } },
    })

  const setup = () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-tail-'))
    const dir = path.join(base, 'projects', '-Users-dev-demo')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 's.jsonl')
    fs.writeFileSync(file, `${line('m1', 10)}\n`)
    return { base, file }
  }

  it('第二轮不再重读同一段字节', async () => {
    const { base } = setup()
    const cursors = createMemoryCursorStore()
    expect(await collectClaudeEvents(base, 0, cursors)).toHaveLength(1)
    expect(await collectClaudeEvents(base, 0, cursors)).toHaveLength(0)
  })

  it('只交出新追加的那几行', async () => {
    const { base, file } = setup()
    const cursors = createMemoryCursorStore()
    await collectClaudeEvents(base, 0, cursors)
    fs.appendFileSync(file, `${line('m2', 20)}\n`)

    const next = await collectClaudeEvents(base, 0, cursors)
    expect(next.map((e) => e.dedupeKey)).toEqual(['claude:m2'])
  })

  it('不传游标就退回整读，行为和以前一样', async () => {
    const { base } = setup()
    expect(await collectClaudeEvents(base, 0)).toHaveLength(1)
    expect(await collectClaudeEvents(base, 0)).toHaveLength(1)
  })

  it('头一次见到的老文件只记游标不整读', async () => {
    // 启用增量的第一轮不能把全部历史文件重跑一遍
    const { base, file } = setup()
    const old = 1_000_000
    fs.utimesSync(file, old, old)
    const cursors = createMemoryCursorStore()

    const events = await collectClaudeEvents(base, old + 3600, cursors)
    expect(events).toEqual([])
    expect(cursors.read(file)?.offset).toBe(fs.statSync(file).size)
  })

  it('半行还没写完时不推进游标，补全后照样采到', async () => {
    const { base, file } = setup()
    const cursors = createMemoryCursorStore()
    await collectClaudeEvents(base, 0, cursors)

    const half = line('m3', 30)
    fs.appendFileSync(file, half.slice(0, 20)) // 写了一半
    expect(await collectClaudeEvents(base, 0, cursors)).toEqual([]) // 半截 JSON 解析不出来

    fs.appendFileSync(file, `${half.slice(20)}\n`)
    const done = await collectClaudeEvents(base, 0, cursors)
    expect(done.map((e) => e.dedupeKey)).toEqual(['claude:m3'])
  })

  it('文件被截断后从头重读，而不是接着老偏移读出错位的垃圾', async () => {
    const { base, file } = setup()
    const cursors = createMemoryCursorStore()
    fs.appendFileSync(file, `${line('m2', 20)}\n`)
    await collectClaudeEvents(base, 0, cursors)

    // 「变短」是判定依据。同长度的原地重写检测不到——会话日志只追加不重写，
    // 这个盲区在真实数据上不成立，不值得为它每轮多存一次 mtime 去比对
    fs.writeFileSync(file, `${line('m9', 90)}\n`)
    const after = await collectClaudeEvents(base, 0, cursors)
    expect(after.map((e) => e.dedupeKey)).toEqual(['claude:m9'])
  })
})
