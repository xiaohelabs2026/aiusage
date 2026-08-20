import type { Db } from '@/lib/db/connection'
import type { FileCursor, FileCursorStore } from '@/lib/fileCursor'

/**
 * 落 SQLite 的游标存储。scope 把同一个文件的不同用途分开——同一份会话日志
 * 既要采 token 也要采代码改动，两条流水线各读各的，进度互不相干。
 */
export function createFileCursorStore(db: Db, scope: string): FileCursorStore {
  // 语句在这里编译一次。read 每轮要对几百个文件各调一次，放在闭包里就是
  // 每轮七百次重新编译同一条 SQL。
  const selectOne = db.prepare(
    'SELECT byte_offset, line_index, context FROM file_cursors WHERE scope = ? AND file_path = ?',
  )
  const upsert = db.prepare(
    `INSERT INTO file_cursors (scope, file_path, byte_offset, line_index, context, updated_at)
     VALUES (?, ?, ?, ?, ?, unixepoch())
     ON CONFLICT(scope, file_path) DO UPDATE SET
       byte_offset = excluded.byte_offset,
       line_index  = excluded.line_index,
       context     = excluded.context,
       updated_at  = excluded.updated_at`,
  )
  const selectPaths = db.prepare('SELECT file_path FROM file_cursors WHERE scope = ?')
  const deleteOne = db.prepare('DELETE FROM file_cursors WHERE scope = ? AND file_path = ?')
  const deleteMany = db.transaction((paths: string[]) => {
    for (const p of paths) deleteOne.run(scope, p)
  })

  return {
    read(filePath: string): FileCursor | null {
      const row = selectOne.get(scope, filePath) as
        | { byte_offset: number; line_index: number; context: string }
        | undefined
      return row
        ? { offset: row.byte_offset, lineIndex: row.line_index, context: row.context }
        : null
    },

    write(filePath: string, cursor: FileCursor): void {
      upsert.run(scope, filePath, cursor.offset, cursor.lineIndex, cursor.context)
    },

    /**
     * Claude Code 有 30 天保留期，会话文件会被清掉。留着死行不影响正确性，
     * 但一年下来是几千行无人认领的路径，也让「还在追哪些文件」看不清楚。
     */
    prune(keepPaths: string[]): void {
      const keep = new Set(keepPaths)
      const stale = (selectPaths.all(scope) as { file_path: string }[])
        .map((r) => r.file_path)
        .filter((p) => !keep.has(p))
      if (stale.length > 0) deleteMany(stale)
    },
  }
}

export function countFileCursors(db: Db, scope: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM file_cursors WHERE scope = ?')
    .get(scope) as { n: number }
  return row.n
}
