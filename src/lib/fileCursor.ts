/**
 * 「上次读到哪儿了」的记账契约。
 *
 * 单独抽出来是为了让适配器不依赖数据库：解析器只需要一个能读写游标的东西，
 * 测试里给个内存实现就行，生产环境才换成落 SQLite 的那个。
 */

export interface FileCursor {
  /** 下次从这个字节偏移继续读 */
  offset: number
  /**
   * 已经消费掉的完整行数。
   * Codex 的去重键是 `codex:<文件名>:<行号>`——不接上行号，分片续读会把
   * 同一条事件算成另一条，或者更糟：撞上前面某条的键，把它悄悄改掉。
   */
  lineIndex: number
  /**
   * 只在文件开头出现、后续分片再也看不到的上下文，JSON 串；没有就是空串。
   * Codex 的项目名来自第一行的 session_meta，不带着走的话，从中间续读的那些
   * 改动会全部退化成兜底项目名——不报错，只是「按项目看」这一半功能安静失效。
   */
  context: string
}

export interface FileCursorStore {
  read(filePath: string): FileCursor | null
  write(filePath: string, cursor: FileCursor): void
  /** 列表里没有的文件已经被清理掉了，连带删掉它们的游标 */
  prune(keepPaths: string[]): void
}

export const EMPTY_CURSOR: FileCursor = { offset: 0, lineIndex: 0, context: '' }

/** 不落盘的实现。测试用，也用于「这一趟不记游标」的一次性全量解析。 */
export function createMemoryCursorStore(): FileCursorStore {
  const rows = new Map<string, FileCursor>()
  return {
    read: (filePath) => rows.get(filePath) ?? null,
    write: (filePath, cursor) => void rows.set(filePath, cursor),
    prune: (keepPaths) => {
      const keep = new Set(keepPaths)
      for (const filePath of [...rows.keys()]) if (!keep.has(filePath)) rows.delete(filePath)
    },
  }
}
