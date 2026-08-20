import { beforeEach, describe, expect, it } from 'vitest'
import {
  codeEditTotals,
  createDb,
  createFileCursorStore,
  readMeta,
  writeMeta,
  type Db,
} from '@/lib/db'
import { EMPTY_CURSOR, type FileCursor } from '@/lib/fileCursor'
import {
  collectEditsOnce,
  EDITS_CURSOR_KEY,
  EDITS_CURSOR_SCOPE,
  type EditSource,
} from '@/lib/editsCollector'
import type { CodeEdit } from '@/lib/types'

// 回填与增量共用一个 mtime 游标：首次从 0 起爬，每轮吃掉一批，追平后每轮只剩
// 当天动过的那几个文件。这里守的是三件事——游标只进不退、预算真的限流、
// 任何一个文件出问题都不能卡死整条流水线。

const MB = 1024 * 1024

interface FakeFile {
  filePath: string
  mtimeSec: number
  sizeBytes: number
  edits?: CodeEdit[]
  throws?: boolean
}

const edit = (key: string, added = 1): CodeEdit => ({
  tool: 'claude',
  ts: 1_700_000_000,
  project: 'p',
  filePath: `/x/${key}.ts`,
  category: 'code',
  added,
  removed: 0,
  dedupeKey: key,
})

const source = (files: FakeFile[], tool: CodeEdit['tool'] = 'claude'): EditSource => ({
  tool,
  listFiles: () => files.map(({ filePath, mtimeSec, sizeBytes }) => ({ filePath, mtimeSec, sizeBytes })),
  parseFile: async (filePath, cursor) => {
    const f = files.find((x) => x.filePath === filePath)!
    if (f.throws) throw new Error('读不了')
    // 假来源一次读完整个文件，字节游标直接推到末尾
    return { edits: f.edits ?? [], cursor: { ...cursor, offset: f.sizeBytes } }
  },
})

let db: Db
beforeEach(() => {
  db = createDb(':memory:')
})

const file = (name: string, mtimeSec: number, sizeBytes: number, edits?: CodeEdit[]): FakeFile => ({
  filePath: `/log/${name}`,
  mtimeSec,
  sizeBytes,
  edits,
})

describe('collectEditsOnce', () => {
  it('首轮从 0 起爬，处理完把游标推到已处理的最大 mtime', async () => {
    const src = source([file('a', 100, 1, [edit('a')]), file('b', 200, 1, [edit('b')])])
    const r = await collectEditsOnce(db, [src], { budgetBytes: 10 * MB })
    expect(r).toMatchObject({ files: 2, edits: 2, caughtUp: true })
    expect(readMeta(db, EDITS_CURSOR_KEY)).toBe('200')
    expect(codeEditTotals(db, 0, null).added).toBe(2)
  })

  it('游标之前的文件不再重扫', async () => {
    writeMeta(db, EDITS_CURSOR_KEY, '150')
    const src = source([file('a', 100, 1, [edit('a')]), file('b', 200, 1, [edit('b')])])
    const r = await collectEditsOnce(db, [src], { budgetBytes: 10 * MB })
    expect(r.files).toBe(1)
    expect(codeEditTotals(db, 0, null).added).toBe(1)
  })

  it('预算用完就停，剩下的留给下一轮，caughtUp 为 false', async () => {
    const src = source([
      file('a', 100, 60 * MB, [edit('a')]),
      file('b', 200, 60 * MB, [edit('b')]),
      file('c', 300, 60 * MB, [edit('c')]),
    ])
    const first = await collectEditsOnce(db, [src], { budgetBytes: 80 * MB })
    expect(first).toMatchObject({ files: 1, caughtUp: false })
    expect(readMeta(db, EDITS_CURSOR_KEY)).toBe('100')

    const second = await collectEditsOnce(db, [src], { budgetBytes: 80 * MB })
    expect(second).toMatchObject({ files: 1, caughtUp: false })
    expect(readMeta(db, EDITS_CURSOR_KEY)).toBe('200')
  })

  it('批次必须是队列的前缀：不能跳过放不下的大文件去捡后面的小文件', async () => {
    // 这个 bug 真发生过，而且是静默丢数据：预算筛选若在超预算时只是「跳过本项、
    // 继续看下一项」，就会挑出 [小1, 小2]，游标推到 300，夹在中间的大文件
    // 从此再也不满足 mtime > 游标——永远采不到，且不报任何错。
    // 线上表现：Codex 有一批改动缺失，全来自同一个几十 MB 的会话文件。
    const src = source([
      file('小1', 100, 1 * MB, [edit('小1')]),
      file('大', 200, 100 * MB, [edit('大')]),
      file('小2', 300, 1 * MB, [edit('小2')]),
    ])
    const first = await collectEditsOnce(db, [src], { budgetBytes: 80 * MB })
    expect(first.files).toBe(1)
    expect(readMeta(db, EDITS_CURSOR_KEY)).toBe('100')

    // 大文件必须在下一轮被处理，不能被跳过
    await collectEditsOnce(db, [src], { budgetBytes: 80 * MB })
    expect(readMeta(db, EDITS_CURSOR_KEY)).toBe('200')

    await collectEditsOnce(db, [src], { budgetBytes: 80 * MB })
    expect(codeEditTotals(db, 0, null).added).toBe(3) // 三个文件一条不少
  })

  it('单个文件就超预算时照样处理，否则游标永远卡在它前面', async () => {
    // 单个 jsonl 能大到几百 MB。若严格守预算，这种文件永远进不了批次，
    // 游标停在它之前，它后面的所有文件也跟着永远采不到——回填直接死锁
    const src = source([file('巨型', 100, 317 * MB, [edit('big')])])
    const r = await collectEditsOnce(db, [src], { budgetBytes: 80 * MB })
    expect(r.files).toBe(1)
    expect(readMeta(db, EDITS_CURSOR_KEY)).toBe('100')
  })

  it('mtime 相同的文件必须同批处理，不能被游标切掉', async () => {
    // 游标推到 100 之后，下一轮过滤条件是 mtime > 100，另一个同为 100 的文件
    // 就再也不会被扫到——安静丢数据
    const src = source([
      file('a', 100, 100 * MB, [edit('a')]),
      file('b', 100, 100 * MB, [edit('b')]),
      file('c', 200, 1, [edit('c')]),
    ])
    const r = await collectEditsOnce(db, [src], { budgetBytes: 1 })
    expect(r.files).toBe(2)
    expect(codeEditTotals(db, 0, null).added).toBe(2)
  })

  it('重复跑同一批数据不会重复计数', async () => {
    const src = source([file('a', 100, 1, [edit('a', 10)])])
    await collectEditsOnce(db, [src], { budgetBytes: 10 * MB })
    writeMeta(db, EDITS_CURSOR_KEY, '0') // 模拟「删掉游标重跑回填」
    await collectEditsOnce(db, [src], { budgetBytes: 10 * MB })
    expect(codeEditTotals(db, 0, null).added).toBe(10)
  })

  it('单个文件读失败不影响同批其他文件，游标照常推进', async () => {
    // 会话文件随时可能被并发写入或删除。一个坏文件让整轮抛错的话，
    // 游标永远推不过去，采集从此停摆
    const src: EditSource = {
      tool: 'claude',
      listFiles: () => [
        { filePath: '/log/坏', mtimeSec: 100, sizeBytes: 1 },
        { filePath: '/log/好', mtimeSec: 200, sizeBytes: 1 },
      ],
      parseFile: async (p, cursor) => {
        if (p === '/log/坏') throw new Error('并发删除')
        return { edits: [edit('good')], cursor }
      },
    }
    const r = await collectEditsOnce(db, [src], { budgetBytes: 10 * MB })
    expect(r).toMatchObject({ files: 2, edits: 1, failed: 1 })
    expect(readMeta(db, EDITS_CURSOR_KEY)).toBe('200')
  })

  it('多个来源按 mtime 归并排序，共用一个游标', async () => {
    const claude = source([file('c1', 100, 1, [edit('c1')]), file('c2', 300, 1, [edit('c2')])])
    const codex = source([file('x1', 200, 1, [edit('x1')])], 'codex')
    const r = await collectEditsOnce(db, [claude, codex], { budgetBytes: 10 * MB })
    expect(r.files).toBe(3)
    expect(readMeta(db, EDITS_CURSOR_KEY)).toBe('300')
  })

  it('没有新文件时什么都不做，游标不动', async () => {
    writeMeta(db, EDITS_CURSOR_KEY, '500')
    const src = source([file('a', 100, 1, [edit('a')])])
    const r = await collectEditsOnce(db, [src], { budgetBytes: 10 * MB })
    expect(r).toMatchObject({ files: 0, edits: 0, caughtUp: true })
    expect(readMeta(db, EDITS_CURSOR_KEY)).toBe('500')
  })

  it('列文件本身失败时安静跳过该来源，不拖垮另一个', async () => {
    const broken: EditSource = {
      tool: 'codex',
      listFiles: () => {
        throw new Error('目录不存在')
      },
      parseFile: async (_p, cursor) => ({ edits: [], cursor }),
    }
    const ok = source([file('a', 100, 1, [edit('a')])])
    const r = await collectEditsOnce(db, [broken, ok], { budgetBytes: 10 * MB })
    expect(r.files).toBe(1)
    expect(codeEditTotals(db, 0, null).added).toBe(1)
  })
})

describe('每个文件的字节游标', () => {
  // mtime 游标决定「扫哪些文件」，字节游标决定「每个文件从哪读起」。
  // 活跃会话的 mtime 每轮都在变，没有第二层游标就是每轮把整个文件重啃一遍。

  const tracking = (files: FakeFile[], seen: FileCursor[]): EditSource => ({
    tool: 'claude',
    listFiles: () => files.map(({ filePath, mtimeSec, sizeBytes }) => ({ filePath, mtimeSec, sizeBytes })),
    parseFile: async (filePath, cursor) => {
      seen.push(cursor)
      const f = files.find((x) => x.filePath === filePath)!
      return { edits: f.edits ?? [], cursor: { ...cursor, offset: f.sizeBytes } }
    },
  })

  it('上一轮记下的偏移在下一轮交回给解析器', async () => {
    const seen: FileCursor[] = []
    const files = [file('a', 100, 1000, [edit('a')])]
    await collectEditsOnce(db, [tracking(files, seen)], { budgetBytes: 10 * MB })

    files[0].mtimeSec = 200 // 文件又长了，重新进队列
    files[0].sizeBytes = 1500
    await collectEditsOnce(db, [tracking(files, seen)], { budgetBytes: 10 * MB })

    expect(seen[0]).toEqual(EMPTY_CURSOR)
    expect(seen[1].offset).toBe(1000)
  })

  it('预算按还没读的字节算，不是文件总长', async () => {
    // 一个 60MB 的会话已经读掉 50MB，这一轮真正要读的只有 10MB。
    // 按总长记账的话它会独占 80MB 预算，后面的文件白等一轮。
    createFileCursorStore(db, EDITS_CURSOR_SCOPE).write('/log/a', {
      ...EMPTY_CURSOR,
      offset: 50 * MB,
    })
    const src = source([
      file('a', 100, 60 * MB, [edit('a')]),
      file('b', 200, 60 * MB, [edit('b')]),
    ])
    const r = await collectEditsOnce(db, [src], { budgetBytes: 80 * MB })
    expect(r).toMatchObject({ files: 2, caughtUp: true })
  })

  it('游标比文件还长说明被截断，作废重来', async () => {
    createFileCursorStore(db, EDITS_CURSOR_SCOPE).write('/log/a', { ...EMPTY_CURSOR, offset: 9999 })
    const seen: FileCursor[] = []
    await collectEditsOnce(db, [tracking([file('a', 100, 50, [edit('a')])], seen)], {
      budgetBytes: 10 * MB,
    })
    expect(seen[0]).toEqual(EMPTY_CURSOR)
  })

  it('文件消失后连带清掉它的游标', async () => {
    const store = createFileCursorStore(db, EDITS_CURSOR_SCOPE)
    store.write('/log/没了', { ...EMPTY_CURSOR, offset: 1 })
    await collectEditsOnce(db, [source([file('a', 100, 1, [edit('a')])])], { budgetBytes: 10 * MB })
    expect(store.read('/log/没了')).toBeNull()
  })

  it('解析失败时字节游标不动，下一轮从同一处再试', async () => {
    const broken = [{ ...file('坏', 100, 500), throws: true }]
    await collectEditsOnce(db, [source(broken)], { budgetBytes: 10 * MB })
    expect(createFileCursorStore(db, EDITS_CURSOR_SCOPE).read('/log/坏')).toBeNull()
  })
})
