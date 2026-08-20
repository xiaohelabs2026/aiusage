import { beforeEach, describe, expect, it } from 'vitest'
import { countFileCursors, createDb, createFileCursorStore, type Db } from '@/lib/db'
import { createMemoryCursorStore, type FileCursorStore } from '@/lib/fileCursor'

// 游标存储只有三个动作，但每一个错了都是安静地丢数据或重复计数，所以内存实现
// 和 SQLite 实现跑同一组用例——两者行为一旦分叉，测试里换实现就测不出真问题。

let db: Db
beforeEach(() => {
  db = createDb(':memory:')
})

const implementations = (): [string, () => FileCursorStore][] => [
  ['内存', createMemoryCursorStore],
  ['SQLite', () => createFileCursorStore(db, 'events')],
]

describe.each(implementations())('%s 游标存储', (_name, make) => {
  it('没记过的文件读出 null，而不是零游标', () => {
    // 必须能区分「从没见过」和「见过、读到 0 字节」：前者要按 mtime 决定
    // 要不要整读，后者说明上一轮就停在开头
    expect(make().read('/a.jsonl')).toBeNull()
  })

  it('写入后读回同一份游标', () => {
    const store = make()
    store.write('/a.jsonl', { offset: 512, lineIndex: 7, context: '{"project":"demo"}' })
    expect(store.read('/a.jsonl')).toEqual({
      offset: 512,
      lineIndex: 7,
      context: '{"project":"demo"}',
    })
  })

  it('同一文件再写是覆盖而不是追加', () => {
    const store = make()
    store.write('/a.jsonl', { offset: 1, lineIndex: 1, context: '' })
    store.write('/a.jsonl', { offset: 99, lineIndex: 9, context: 'x' })
    expect(store.read('/a.jsonl')).toEqual({ offset: 99, lineIndex: 9, context: 'x' })
  })

  it('prune 删掉不在名单里的，保留名单里的', () => {
    const store = make()
    store.write('/keep.jsonl', { offset: 1, lineIndex: 0, context: '' })
    store.write('/gone.jsonl', { offset: 2, lineIndex: 0, context: '' })
    store.prune(['/keep.jsonl'])
    expect(store.read('/keep.jsonl')?.offset).toBe(1)
    expect(store.read('/gone.jsonl')).toBeNull()
  })

  it('prune 传空名单会清空该 scope', () => {
    const store = make()
    store.write('/a.jsonl', { offset: 1, lineIndex: 0, context: '' })
    store.prune([])
    expect(store.read('/a.jsonl')).toBeNull()
  })
})

describe('scope 隔离', () => {
  it('同一个文件在两条流水线里各走各的进度', () => {
    // 一份会话日志既要采 token 又要采代码改动，两者读到的位置本来就不一样。
    // 共用一行的话，跑得快的那条会把另一条的进度推过去——被跳过的字节不再回来。
    const events = createFileCursorStore(db, 'events')
    const edits = createFileCursorStore(db, 'edits')
    events.write('/a.jsonl', { offset: 900, lineIndex: 3, context: '' })
    edits.write('/a.jsonl', { offset: 100, lineIndex: 1, context: '' })

    expect(events.read('/a.jsonl')?.offset).toBe(900)
    expect(edits.read('/a.jsonl')?.offset).toBe(100)
  })

  it('prune 不会误伤别的 scope', () => {
    const events = createFileCursorStore(db, 'events')
    const edits = createFileCursorStore(db, 'edits')
    events.write('/a.jsonl', { offset: 1, lineIndex: 0, context: '' })
    edits.write('/a.jsonl', { offset: 1, lineIndex: 0, context: '' })

    events.prune([])
    expect(countFileCursors(db, 'events')).toBe(0)
    expect(countFileCursors(db, 'edits')).toBe(1)
  })
})
