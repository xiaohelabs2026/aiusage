import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { codeEditTotals, createDb, insertCodeEdits } from '@/lib/db'
import { EMPTY_CURSOR } from '@/lib/fileCursor'
import {
  CLAUDE_EDIT_PREFILTER,
  createClaudeEditAccumulator,
  parseClaudeEditLine,
} from '@/lib/adapters/claude-edits'
import { collectClaudeEditsFrom } from '@/lib/adapters/claude-edits'
import { projectOfPath } from '@/lib/adapters/claude-events'

// Claude Code 把每次成功编辑的改动以 structuredPatch 的形式写在「工具结果」那一行上，
// 所以增删行数是现成的、权威的。这里要守住的是三件事：
//   1. 三种形态（新建/编辑/整体覆写）都要认
//   2. 失败的编辑一行都不能算——请求发出去了，文件没动
//   3. 认不出的行安静跳过，绝不能让一行脏数据把整个文件的采集带崩

const TS = '2026-08-09T02:30:00.000Z'
const TS_SEC = Math.floor(Date.parse(TS) / 1000)

const line = (toolUseResult: unknown, opts: { id?: string; isError?: boolean } = {}) =>
  JSON.stringify({
    type: 'user',
    timestamp: TS,
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: opts.id ?? 'toolu_001',
          ...(opts.isError ? { is_error: true } : {}),
        },
      ],
    },
    toolUseResult,
  })

describe('parseClaudeEditLine', () => {
  it('Edit 工具：从 structuredPatch 数出增删', () => {
    const raw = line({
      filePath: '/repo/src/lib/db.ts',
      structuredPatch: [{ lines: [' 上下文', '-旧', '+新甲', '+新乙'] }],
    })
    expect(parseClaudeEditLine(raw, 'repo')).toEqual({
      tool: 'claude',
      ts: TS_SEC,
      project: 'repo',
      filePath: '/repo/src/lib/db.ts',
      category: 'code',
      added: 2,
      removed: 1,
      dedupeKey: 'claude:toolu_001',
    })
  })

  it('新建文件：patch 是空的，按 content 行数全算新增', () => {
    // type: "create" 的结果行 structuredPatch 恒为 []，只看它会把新建文件算成 0 行
    const raw = line({
      type: 'create',
      filePath: '/repo/src/new.ts',
      content: 'a\nb\nc\n',
      structuredPatch: [],
    })
    expect(parseClaudeEditLine(raw, 'repo')).toMatchObject({ added: 3, removed: 0 })
  })

  it('Write 覆写既有文件：走 structuredPatch，删除行照常计入', () => {
    const raw = line({
      type: 'update',
      filePath: '/repo/src/old.ts',
      structuredPatch: [{ lines: ['-a', '-b', '+c'] }],
    })
    expect(parseClaudeEditLine(raw, 'repo')).toMatchObject({ added: 1, removed: 2 })
  })

  it('失败的编辑一律不算', () => {
    // 实测：编辑失败时 toolUseResult 是一条错误字符串，不是对象。
    // 但不能只靠「形状不对」来挡——格式一变就会静默多算，所以 is_error 也要显式检查。
    expect(parseClaudeEditLine(line('String to replace not found', { isError: true }), 'repo')).toBeNull()
    expect(
      parseClaudeEditLine(
        line({ filePath: '/repo/x.ts', structuredPatch: [{ lines: ['+a'] }] }, { isError: true }),
        'repo',
      ),
    ).toBeNull()
  })

  it('非编辑结果与坏行都返回 null', () => {
    expect(parseClaudeEditLine('这不是 json', 'repo')).toBeNull()
    expect(parseClaudeEditLine('', 'repo')).toBeNull()
    // Bash 的结果行：有 toolUseResult，但没有 filePath，不是编辑
    expect(parseClaudeEditLine(line({ stdout: 'ok', stderr: '' }), 'repo')).toBeNull()
    // 助手行本身不带结果
    expect(parseClaudeEditLine(JSON.stringify({ type: 'assistant', timestamp: TS }), 'repo')).toBeNull()
  })

  it('缺时间戳的行跳过，不能落一条 ts=NaN 的记录进库', () => {
    const raw = JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_x' }] },
      toolUseResult: { filePath: '/repo/a.ts', structuredPatch: [{ lines: ['+a'] }] },
    })
    expect(parseClaudeEditLine(raw, 'repo')).toBeNull()
  })

  it('去重键用 tool_use_id：同一次编辑无论被写几遍都只算一次', () => {
    const raw = line({ filePath: '/repo/a.ts', structuredPatch: [{ lines: ['+a'] }] }, { id: 'toolu_abc' })
    expect(parseClaudeEditLine(raw, 'repo')?.dedupeKey).toBe('claude:toolu_abc')
  })

  it('文档类编辑照样入库，只是打上 docs 标签', () => {
    // 页面默认只看 code，但数据得全存下来，否则切到「全部文件」时是空的
    const raw = line({ type: 'create', filePath: '/repo/README.md', content: 'x\n', structuredPatch: [] })
    expect(parseClaudeEditLine(raw, 'repo')?.category).toBe('docs')
  })
})

describe('createClaudeEditAccumulator：没有补丁时的回退路径', () => {
  // 子代理的会话日志只留一句文本结果，不带 structuredPatch。回退到用
  // tool_use 的发起参数求行级 LCS——Edit 本质就是把 old 换成 new、上下文不动。

  const use = (over: Record<string, unknown>, opts: { id?: string; name?: string } = {}) =>
    JSON.stringify({
      type: 'assistant',
      timestamp: TS,
      message: {
        content: [
          { type: 'tool_use', id: opts.id ?? 'toolu_f1', name: opts.name ?? 'Edit', input: over },
        ],
      },
    })

  const result = (text: string, opts: { id?: string; isError?: boolean } = {}) =>
    JSON.stringify({
      type: 'user',
      timestamp: TS,
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: opts.id ?? 'toolu_f1',
            content: text,
            ...(opts.isError ? { is_error: true } : {}),
          },
        ],
      },
    })

  const run = (lines: string[]) => {
    const acc = createClaudeEditAccumulator('repo')
    for (const l of lines) acc.push(l)
    return acc.drain()
  }

  it('Edit：按 LCS 只算真正变了的行', () => {
    const edits = run([
      use({ file_path: '/repo/a.ts', old_string: '一\n二\n三\n', new_string: '一\n改\n三\n' }),
      result('The file /repo/a.ts has been edited'),
    ])
    expect(edits).toEqual([
      {
        tool: 'claude',
        ts: TS_SEC,
        project: 'repo',
        filePath: '/repo/a.ts',
        category: 'code',
        added: 1,
        removed: 1,
        dedupeKey: 'claude:toolu_f1',
      },
    ])
  })

  it('Write 新建：按 content 全算新增', () => {
    const edits = run([
      use({ file_path: '/repo/new.ts', content: 'a\nb\nc\n' }, { name: 'Write' }),
      result('File created successfully at: /repo/new.ts'),
    ])
    expect(edits[0]).toMatchObject({ added: 3, removed: 0 })
  })

  it('Write 覆写：宁可不计，也不给个偏大的假数', () => {
    // 覆写拿不到原文，删除行算不出来；整份内容全算新增的话，
    // 改一行会被记成写了整个文件
    expect(
      run([
        use({ file_path: '/repo/old.ts', content: 'a\nb\n' }, { name: 'Write' }),
        result('The file /repo/old.ts has been updated.'),
      ]),
    ).toEqual([])
  })

  it('失败的编辑不算', () => {
    expect(
      run([
        use({ file_path: '/repo/a.ts', old_string: 'x\n', new_string: 'y\n' }),
        result('String to replace not found', { isError: true }),
      ]),
    ).toEqual([])
  })

  it('只有发起、没有结果（被打断）不算', () => {
    expect(run([use({ file_path: '/repo/a.ts', old_string: 'x\n', new_string: 'y\n' })])).toEqual([])
  })

  it('权威补丁优先，同一次编辑不会被回退路径重复计一遍', () => {
    // 主会话里两种数据都在。若两条路都产出，同一次改动会被数两次；
    // 而入库去重是「先到先得」，发起行在前，结果反而会被丢掉
    const edits = run([
      use({ file_path: '/repo/a.ts', old_string: '一\n二\n', new_string: '一\n二\n三\n四\n五\n' }),
      line({ filePath: '/repo/a.ts', structuredPatch: [{ lines: ['+三'] }] }, { id: 'toolu_f1' }),
    ])
    expect(edits).toHaveLength(1)
    expect(edits[0]).toMatchObject({ added: 1, removed: 0 }) // 权威值，不是 LCS 的 3
  })

  it('结果行里恰好出现 name":"Edit" 也不影响待办的兑现', () => {
    // Read 的结果常常包含源码原文，里面可能带这个片段。若因此提前 return，
    // 同一行上真正的 tool_result 就被跳过了
    const noisy = JSON.stringify({
      type: 'user',
      timestamp: TS,
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_f1', content: '示例：{"name":"Edit"} 已完成' },
        ],
      },
    })
    const edits = run([use({ file_path: '/repo/a.ts', old_string: 'x\n', new_string: 'y\n' }), noisy])
    expect(edits).toHaveLength(1)
  })

  it('缺 file_path 的发起直接丢弃', () => {
    expect(run([use({ old_string: 'x\n', new_string: 'y\n' }), result('ok')])).toEqual([])
  })
})

describe('projectOfPath', () => {
  it('取 projects 后面那一段，而不是文件的父目录', () => {
    // 子代理日志埋在 projects/<项目>/<会话>/subagents/... 里，
    // 用父目录名会得到会话或工作流的 id，项目排行就全乱了
    const base = '/Users/me/.claude/projects/-Users-me-Desktop-demo'
    expect(projectOfPath(`${base}/abc.jsonl`)).toBe('Desktop-demo')
    expect(projectOfPath(`${base}/abc/subagents/agent-x.jsonl`)).toBe('Desktop-demo')
    expect(projectOfPath(`${base}/abc/subagents/workflows/wf_1/agent-y.jsonl`)).toBe('Desktop-demo')
  })

  it('路径里没有 projects 段时退回兜底名', () => {
    expect(projectOfPath('/tmp/random.jsonl')).toBe('claude')
  })
})

describe('CLAUDE_EDIT_PREFILTER', () => {
  it('放行所有三种编辑形态', () => {
    // 预筛是性能优化，跑在 JSON.parse 之前。它可以误放（后面会被拒），
    // 但绝不能误杀——漏掉的行不会有任何报错，只会让统计凭空少一块。
    for (const raw of [
      line({ filePath: '/a.ts', structuredPatch: [{ lines: ['+a'] }] }),
      line({ type: 'create', filePath: '/a.ts', content: 'a\n', structuredPatch: [] }),
      line({ type: 'update', filePath: '/a.ts', structuredPatch: [{ lines: ['-a'] }] }),
    ]) {
      expect(CLAUDE_EDIT_PREFILTER(raw)).toBe(true)
    }
  })

  it('挡掉与编辑无关的行', () => {
    expect(CLAUDE_EDIT_PREFILTER(JSON.stringify({ type: 'assistant', message: { usage: {} } }))).toBe(false)
    expect(CLAUDE_EDIT_PREFILTER(line({ stdout: 'ok' }))).toBe(false)
  })
})

describe('增量续读的回退窗口', () => {
  // 权威路径单行就能定案，不受分片影响。需要回退窗口的是子代理那条回退路径：
  // 一次改动要把 tool_use 和它的 tool_result 凑成一对，而两轮采集的分界线完全
  // 可能正好落在这两行中间——那次改动就此消失，不报错。

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-edits-tail-'))
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  const use = JSON.stringify({
    type: 'assistant',
    timestamp: TS,
    message: {
      content: [
        {
          type: 'tool_use',
          id: 'tu-boundary',
          name: 'Edit',
          input: { file_path: '/p/a.ts', old_string: 'a\nb', new_string: 'a\nb\nc' },
        },
      ],
    },
  })
  const result = JSON.stringify({
    type: 'user',
    timestamp: TS,
    // 没有 structuredPatch：子代理会话就是这样，只能走回退路径
    message: { content: [{ type: 'tool_result', tool_use_id: 'tu-boundary', content: 'ok' }] },
  })

  it('分界线落在 tool_use 和 tool_result 中间时改动不会丢', async () => {
    // 填充到超过回退窗口，确保这条用例考的是「真的往回退了」，
    // 而不是「文件太小，退到头正好是 0」
    const filler = `${JSON.stringify({ type: 'user', text: 'x'.repeat(500) })}\n`.repeat(700)
    const file = path.join(dir, 'boundary.jsonl')
    fs.writeFileSync(file, `${filler}${use}\n`)
    expect(fs.statSync(file).size).toBeGreaterThan(300 * 1024)

    const first = await collectClaudeEditsFrom(file, EMPTY_CURSOR)
    expect(first.edits).toEqual([]) // 只有发起，还没有结果
    expect(first.cursor.offset).toBe(fs.statSync(file).size)

    fs.appendFileSync(file, `${result}\n`)
    const second = await collectClaudeEditsFrom(file, first.cursor)
    expect(second.edits.map((e) => e.dedupeKey)).toEqual(['claude:tu-boundary'])
    expect(second.edits[0].added).toBe(1)
  })

  it('重复解析出来的改动由去重键挡掉，不会重复计数', async () => {
    const file = path.join(dir, 'dup.jsonl')
    fs.writeFileSync(file, `${use}\n${result}\n`)
    const size = fs.statSync(file).size

    const a = await collectClaudeEditsFrom(file, EMPTY_CURSOR)
    // 回退窗口比文件还大，等于整读一遍——同一条改动会被再算出来一次
    const b = await collectClaudeEditsFrom(file, { ...EMPTY_CURSOR, offset: size })
    expect(a.edits.map((e) => e.dedupeKey)).toEqual(b.edits.map((e) => e.dedupeKey))

    const db = createDb(':memory:')
    insertCodeEdits(db, [...a.edits, ...b.edits])
    expect(codeEditTotals(db, 0, null).added).toBe(1)
  })
})
