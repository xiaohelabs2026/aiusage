import { createFileCursorStore, insertCodeEdits, readMeta, writeMeta, type Db } from '@/lib/db'
import { EMPTY_CURSOR, type FileCursor } from '@/lib/fileCursor'
import type { CodeEdit, ToolId } from '@/lib/types'

/**
 * 代码改动的采集调度。
 *
 * 两层游标，各管一件事：
 *   mtime 游标（全局一个）决定这一轮扫哪些文件。首次启动为 0，每轮按 mtime 升序
 *     吃掉一批（受字节预算约束），十几轮之后追平全部历史。想重跑回填，把 meta
 *     里的它删掉即可——dedupe_key 保证不会重复计数。
 *   字节游标（每个文件一个）决定每个文件从哪儿读起。活跃会话每轮只长几 KB，
 *     没有它就要把整个文件重啃一遍，代价随文件长度线性增长。
 *
 * 预算的意义是别让某一轮把主循环卡死几十秒，不是省钱。
 */

export interface EditFile {
  filePath: string
  mtimeSec: number
  sizeBytes: number
}

export interface ParsedEdits {
  edits: CodeEdit[]
  /** 读到哪儿了。不做增量的来源（比如 Antigravity 的 SQLite 库）原样退回传入值。 */
  cursor: FileCursor
}

export interface EditSource {
  tool: ToolId
  listFiles(): EditFile[]
  parseFile(filePath: string, cursor: FileCursor): Promise<ParsedEdits>
}

export const EDITS_CURSOR_KEY = 'edits_cursor_ts'

/** 字节游标的 scope。用量采集另有自己的 scope，两条流水线进度互不相干。 */
export const EDITS_CURSOR_SCOPE = 'edits'

/** 单轮最多读多少字节。80MB 下全量回填约十几轮跑完。 */
export const DEFAULT_BUDGET_BYTES = 80 * 1024 * 1024

export interface CollectEditsResult {
  files: number
  edits: number
  failed: number
  cursorTs: number
  /** 本轮把积压全部吃完了；false 表示还在回填途中 */
  caughtUp: boolean
}

interface Pending extends EditFile {
  source: EditSource
  at: FileCursor
  /** 本轮真正要读的字节数——预算该按这个算，不是文件总长 */
  remainingBytes: number
}

/**
 * 按预算挑出本轮要处理的文件。
 *
 * 两条约束比预算本身更重要：
 *   1. 至少取一个。单个 jsonl 能大到几百 MB，远超一轮的预算；严格守预算的话
 *      它永远进不了批次，游标停在它之前，后面的文件也跟着永远采不到——回填死锁。
 *   2. mtime 相同的必须同批。游标推到 100 之后，下一轮的过滤条件是 mtime > 100，
 *      另一个同为 100 的文件就再也扫不到了，安静丢数据。
 */
function selectBatch(queue: Pending[], budgetBytes: number): Pending[] {
  // 必须在第一个放不下的文件处「停住」，而不是「跳过它继续往后挑」。
  // 跳过的写法会挑出 [小文件, 更后面的小文件]，游标推到后者的 mtime，
  // 夹在中间的大文件从此不再满足 mtime > 游标——永远采不到，且不报错。
  // 这个 bug 真出现过：一个几十 MB 的 Codex 会话被整个跳过，那批改动全缺了。
  const { count } = queue.reduce<{ count: number; spent: number; full: boolean }>(
    (acc, f) => {
      if (acc.full) return acc
      // 至少取一个：单个 jsonl 能大到几百 MB，严格守预算的话它永远进不了
      // 批次，游标卡死在它前面，后面的文件也全部采不到
      if (acc.count > 0 && acc.spent + f.remainingBytes > budgetBytes) return { ...acc, full: true }
      return { count: acc.count + 1, spent: acc.spent + f.remainingBytes, full: false }
    },
    { count: 0, spent: 0, full: false },
  )

  const picked = queue.slice(0, count)
  if (picked.length === 0 || picked.length === queue.length) return picked

  // mtime 相同的必须同批：游标推到 100 之后过滤条件是 mtime > 100，
  // 另一个同为 100 的文件再也扫不到
  const lastMtime = picked[picked.length - 1].mtimeSec
  return [...picked, ...queue.slice(count).filter((f) => f.mtimeSec === lastMtime)]
}

export async function collectEditsOnce(
  db: Db,
  sources: EditSource[],
  opts: { budgetBytes?: number } = {},
): Promise<CollectEditsResult> {
  const budgetBytes = opts.budgetBytes ?? DEFAULT_BUDGET_BYTES
  const cursor = Number(readMeta(db, EDITS_CURSOR_KEY) ?? 0)
  const cursors = createFileCursorStore(db, EDITS_CURSOR_SCOPE)

  const listed = sources.flatMap((source) => {
    try {
      return source.listFiles().map((f) => ({ ...f, source }))
    } catch {
      return [] // 目录不存在或没权限：跳过这个来源，别拖垮另一个
    }
  })
  // 全部来源列完再一起 prune：分开调用的话，每个来源都会把别人的游标当成
  // 「文件已消失」删掉
  cursors.prune(listed.map((f) => f.filePath))

  const queue: Pending[] = listed
    .filter((f) => f.mtimeSec > cursor)
    .sort((a, b) => a.mtimeSec - b.mtimeSec)
    .map((f) => {
      const stored = cursors.read(f.filePath)
      // 游标比文件还长 = 被截断或换了个同名文件，作废重来
      const at = stored !== null && stored.offset <= f.sizeBytes ? stored : EMPTY_CURSOR
      return { ...f, at, remainingBytes: Math.max(0, f.sizeBytes - at.offset) }
    })

  const batch = selectBatch(queue, budgetBytes)
  if (batch.length === 0) {
    return { files: 0, edits: 0, failed: 0, cursorTs: cursor, caughtUp: true }
  }

  // 逐个处理而不是并发：并发解析几个上百 MB 的文件会把内存重新顶起来，
  // 流式读取的意义就没了
  let edits = 0
  let failed = 0
  for (const f of batch) {
    try {
      const parsed = await f.source.parseFile(f.filePath, f.at)
      if (parsed.edits.length > 0) insertCodeEdits(db, parsed.edits)
      cursors.write(f.filePath, parsed.cursor)
      edits += parsed.edits.length
    } catch (error) {
      // 会话文件随时可能被并发写入或删除。一个坏文件不能让游标停在这儿，
      // 否则采集从此停摆
      failed += 1
      console.error(`解析改动失败 ${f.filePath}:`, error)
    }
  }

  const cursorTs = batch.reduce((max, f) => Math.max(max, f.mtimeSec), cursor)
  writeMeta(db, EDITS_CURSOR_KEY, String(cursorTs))

  return { files: batch.length, edits, failed, cursorTs, caughtUp: batch.length === queue.length }
}
