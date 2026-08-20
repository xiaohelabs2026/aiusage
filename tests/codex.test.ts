import { describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createCodexAdapter, parseCodexJsonl } from '@/lib/adapters/codex'
import { createMemoryCursorStore } from '@/lib/fileCursor'

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'codex-rollout.jsonl'), 'utf8')

describe('parseCodexJsonl', () => {
  it('取最后一个 rate_limits，按 window_minutes 映射窗口', () => {
    const { rateLimits } = parseCodexJsonl(fixture, 'rollout-x.jsonl')
    expect(rateLimits).toEqual([
      { kind: '5h', usedPercent: 19.0, resetsAt: 1784801000 },
      { kind: '7d', usedPercent: 5.0, resetsAt: 1785001000 },
    ])
  })

  it('secondary 为 null 时只返回存在的窗口', () => {
    const single = JSON.stringify({
      timestamp: '2026-07-21T08:05:00.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { last_token_usage: { input_tokens: 1, output_tokens: 1 } },
        rate_limits: {
          primary: { used_percent: 2.5, window_minutes: 10080, resets_at: 1785002000 },
          secondary: null,
        },
      },
    })
    const { rateLimits } = parseCodexJsonl(single, 'f.jsonl')
    expect(rateLimits).toEqual([{ kind: '7d', usedPercent: 2.5, resetsAt: 1785002000 }])
  })

  it('生成事件：last_token_usage 行，project 取 cwd basename，model 取 turn_context', () => {
    const { events } = parseCodexJsonl(fixture, 'rollout-x.jsonl')
    expect(events).toHaveLength(2)
    const [first, second] = events
    expect(first.tool).toBe('codex')
    expect(first.project).toBe('demo')
    expect(first.model).toBe('gpt-5.5')
    expect(first.inputTokens).toBe(200) // 1000 总输入 - 800 缓存
    expect(first.cacheReadTokens).toBe(800)
    expect(first.cacheWriteTokens).toBe(0)
    expect(first.outputTokens).toBe(100)
    expect(first.ts).toBe(Math.floor(Date.parse('2026-07-21T08:05:00.000Z') / 1000))
    expect(first.dedupeKey).toBe('codex:rollout-x.jsonl:2')
    expect(second.dedupeKey).toBe('codex:rollout-x.jsonl:4')
  })

  it('没有 rate_limits 的内容返回 null', () => {
    const { rateLimits, events } = parseCodexJsonl('{"type":"other"}\n', 'f.jsonl')
    expect(rateLimits).toBeNull()
    expect(events).toEqual([])
  })
})

describe('字节游标增量采集', () => {
  // Codex 的去重键是 codex:<文件名>:<行号>，项目名和模型只在文件开头出现。
  // 分片续读把这三样都放在了刀口上：行号一归零，同一条事件会换个身份重新入库，
  // 更糟的是撞上前面某条的键把它改掉；开头的两行看不到，项目和模型集体退化成
  // 兜底名 'codex'——都不报错。

  const meta = (cwd: string) => JSON.stringify({ type: 'session_meta', payload: { cwd } })
  const turn = (model: string) =>
    JSON.stringify({ type: 'turn_context', payload: { model } })
  const tokens = (n: number, ts: string) =>
    JSON.stringify({
      type: 'event_msg',
      timestamp: ts,
      payload: {
        type: 'token_count',
        info: { last_token_usage: { input_tokens: n, cached_input_tokens: 0, output_tokens: n } },
      },
    })

  const HEAD = [meta('/Users/dev/myproj'), turn('gpt-5-codex')]
  const TAIL = [
    tokens(10, '2026-08-01T10:00:00.000Z'),
    tokens(20, '2026-08-01T10:01:00.000Z'),
  ]

  const setup = (lines: string[]) => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-tail-'))
    const dir = path.join(base, 'sessions', '2026', '08', '01')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'rollout-x.jsonl')
    fs.writeFileSync(file, lines.map((l) => `${l}\n`).join(''))
    return { base, file, adapter: createCodexAdapter(base) }
  }

  it('分两轮读出的结果与一次读完完全相同', async () => {
    // 这是整件事的核心断言：去重键、项目、模型、token 一个都不能变
    const whole = setup([...HEAD, ...TAIL])
    const oneShot = await whole.adapter.collectEvents(0)

    const split = setup(HEAD)
    const cursors = createMemoryCursorStore()
    await split.adapter.collectEvents(0, cursors) // 第一轮只有头部，没有事件
    fs.appendFileSync(split.file, TAIL.map((l) => `${l}\n`).join(''))
    const second = await split.adapter.collectEvents(0, cursors)

    expect(second).toEqual(oneShot)
  })

  it('行号接着上一轮往下走，不会归零撞键', async () => {
    const { adapter, file } = setup([...HEAD, TAIL[0]])
    const cursors = createMemoryCursorStore()
    const first = await adapter.collectEvents(0, cursors)
    fs.appendFileSync(file, `${TAIL[1]}\n`)
    const second = await adapter.collectEvents(0, cursors)

    expect(first.map((e) => e.dedupeKey)).toEqual(['codex:rollout-x.jsonl:2'])
    expect(second.map((e) => e.dedupeKey)).toEqual(['codex:rollout-x.jsonl:3'])
  })

  it('项目名和模型跟着游标走，续读的分片不会退化成兜底名', async () => {
    const { adapter, file } = setup(HEAD)
    const cursors = createMemoryCursorStore()
    await adapter.collectEvents(0, cursors)
    fs.appendFileSync(file, `${TAIL[0]}\n`)

    const [event] = await adapter.collectEvents(0, cursors)
    expect(event.project).toBe('myproj')
    expect(event.model).toBe('gpt-5-codex')
  })

  it('没长新字节的会话整个跳过', async () => {
    const { adapter } = setup([...HEAD, ...TAIL])
    const cursors = createMemoryCursorStore()
    expect(await adapter.collectEvents(0, cursors)).toHaveLength(2)
    expect(await adapter.collectEvents(0, cursors)).toHaveLength(0)
  })
})
