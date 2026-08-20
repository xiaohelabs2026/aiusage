import { describe, expect, it } from 'vitest'
import { CODEX_EDIT_PREFILTER, createCodexEditAccumulator } from '@/lib/adapters/codex-edits'

// Codex 把改动记在 patch_apply_end 事件里，一次事件可以同时动多个文件，
// 三种形态各走各的算法：add 数全文、update 解析 unified_diff、delete 数被删原文。
// 项目名来自 session_meta（首行），所以解析必须能跨行攒状态。

const TS = '2026-08-09T02:30:00.000Z'
const TS_SEC = Math.floor(Date.parse(TS) / 1000)

const meta = (cwd: string) => JSON.stringify({ type: 'session_meta', payload: { cwd } })

const patch = (changes: Record<string, unknown>, opts: { id?: string; success?: boolean } = {}) =>
  JSON.stringify({
    timestamp: TS,
    type: 'event_msg',
    payload: {
      type: 'patch_apply_end',
      call_id: opts.id ?? 'exec-001',
      success: opts.success ?? true,
      changes,
    },
  })

const run = (lines: string[]): ReturnType<ReturnType<typeof createCodexEditAccumulator>['drain']> => {
  const acc = createCodexEditAccumulator('codex')
  for (const l of lines) acc.push(l)
  return acc.drain()
}

describe('createCodexEditAccumulator', () => {
  it('add 按全文行数算新增', () => {
    const edits = run([meta('/Users/me/proj'), patch({ '/proj/new.ts': { type: 'add', content: 'a\nb\n' } })])
    expect(edits).toEqual([
      {
        tool: 'codex',
        ts: TS_SEC,
        project: 'proj',
        filePath: '/proj/new.ts',
        category: 'code',
        added: 2,
        removed: 0,
        dedupeKey: 'codex:exec-001:/proj/new.ts',
      },
    ])
  })

  it('update 解析 unified_diff', () => {
    const edits = run([
      meta('/Users/me/proj'),
      patch({
        '/proj/a.go': { type: 'update', unified_diff: '@@ -1,2 +1,2 @@\n-旧\n+新\n 上下文\n', move_path: null },
      }),
    ])
    expect(edits[0]).toMatchObject({ added: 1, removed: 1 })
  })

  it('delete 把被删原文的行数计入删除', () => {
    const edits = run([meta('/Users/me/proj'), patch({ '/proj/gone.js': { type: 'delete', content: 'x\ny\nz\n' } })])
    expect(edits[0]).toMatchObject({ added: 0, removed: 3 })
  })

  it('一次事件动多个文件时拆成多行，去重键各自带上文件名', () => {
    // 只用 call_id 做键的话，同一次 patch 里除第一个文件外全会被后续入库去重吃掉
    const edits = run([
      meta('/Users/me/proj'),
      patch({
        '/proj/a.ts': { type: 'add', content: 'a\n' },
        '/proj/b.ts': { type: 'add', content: 'b\n' },
      }),
    ])
    expect(edits).toHaveLength(2)
    expect(edits.map((e) => e.dedupeKey).sort()).toEqual([
      'codex:exec-001:/proj/a.ts',
      'codex:exec-001:/proj/b.ts',
    ])
  })

  it('success 为 false 的一律不算', () => {
    expect(run([meta('/Users/me/proj'), patch({ '/proj/a.ts': { type: 'add', content: 'a\n' } }, { success: false })]))
      .toEqual([])
  })

  it('session_meta 在 patch 之后出现时也能正确归属项目', () => {
    // 现实里它是首行，但顺序是别人的实现细节，不该赌它
    const edits = run([patch({ '/proj/a.ts': { type: 'add', content: 'a\n' } }), meta('/Users/me/proj')])
    expect(edits[0].project).toBe('proj')
  })

  it('没有 session_meta 时退回兜底名，不能留空', () => {
    const edits = run([patch({ '/proj/a.ts': { type: 'add', content: 'a\n' } })])
    expect(edits[0].project).toBe('codex')
  })

  it('坏行与缺时间戳的行安静跳过', () => {
    expect(run(['不是 json'])).toEqual([])
    const noTs = JSON.stringify({
      type: 'event_msg',
      payload: { type: 'patch_apply_end', call_id: 'x', success: true, changes: { '/a.ts': { type: 'add', content: 'a\n' } } },
    })
    expect(run([noTs])).toEqual([])
  })
})

describe('CODEX_EDIT_PREFILTER', () => {
  it('同时放行 patch 事件与 session_meta', () => {
    // 漏掉 session_meta 不会报错，只会让所有项目名都退化成兜底值——
    // 「按项目看」这一半功能会安静地失效
    expect(CODEX_EDIT_PREFILTER(patch({}))).toBe(true)
    expect(CODEX_EDIT_PREFILTER(meta('/x'))).toBe(true)
  })

  it('挡掉 token_count 这类高频噪声行', () => {
    expect(CODEX_EDIT_PREFILTER(JSON.stringify({ payload: { type: 'token_count' } }))).toBe(false)
  })
})
