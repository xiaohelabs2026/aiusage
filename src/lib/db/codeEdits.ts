import type { Db } from '@/lib/db/connection'
import type { FileCategory } from '@/lib/fileCategory'
import type { CodeEdit, ToolId } from '@/lib/types'

export interface DailyCodeEditRow {
  date: string // 'YYYY-MM-DD'，本地时区
  tool: ToolId
  added: number
  removed: number
}

export interface ProjectCodeEditRow {
  project: string
  tool: ToolId
  added: number
  removed: number
  files: number
}

export interface CodeEditTotals {
  added: number
  removed: number
  files: number
  /** 真的动过文件的天数——算日均时当分母，除以区间长度会把没开工的日子摊进去 */
  activeDays: number
}

const EDIT_DAY_EXPR = "date(ts, 'unixepoch', 'localtime')"

/**
 * 分类过滤。null = 不过滤；空数组 = 空结果。
 *
 * 空数组必须明确返回空，不能拼出 `IN ()`（SQLite 语法错误），
 * 更不能悄悄退化成全量——那会让「筛了个空集合」表现成「什么都没筛」。
 */
function categoryClause(categories: FileCategory[] | null): { sql: string; params: string[] } {
  if (categories === null) return { sql: '', params: [] }
  if (categories.length === 0) return { sql: ' AND 0', params: [] }
  return { sql: ` AND category IN (${categories.map(() => '?').join(',')})`, params: categories }
}

/** 一次改动只入一行。patch 内容不会再变，冲突时保留先到的即可。 */
export function insertCodeEdits(db: Db, edits: CodeEdit[]): void {
  const stmt = db.prepare(
    `INSERT INTO code_edits
       (dedupe_key, tool, ts, project, file_path, category, added, removed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(dedupe_key) DO NOTHING`,
  )
  const run = db.transaction((items: CodeEdit[]) => {
    for (const e of items) {
      stmt.run(e.dedupeKey, e.tool, e.ts, e.project, e.filePath, e.category, e.added, e.removed)
    }
  })
  run(edits)
}

export function codeEditsByDay(
  db: Db,
  sinceTs: number,
  categories: FileCategory[] | null,
): DailyCodeEditRow[] {
  const cat = categoryClause(categories)
  const rows = db
    .prepare(
      `SELECT ${EDIT_DAY_EXPR} AS day, tool,
              SUM(added) AS added, SUM(removed) AS removed
       FROM code_edits WHERE ts > ?${cat.sql}
       GROUP BY day, tool ORDER BY day ASC`,
    )
    .all(sinceTs, ...cat.params) as { day: string; tool: ToolId; added: number; removed: number }[]
  return rows.map((r) => ({ date: r.day, tool: r.tool, added: r.added, removed: r.removed }))
}

export function codeEditsByProject(
  db: Db,
  sinceTs: number,
  categories: FileCategory[] | null,
): ProjectCodeEditRow[] {
  const cat = categoryClause(categories)
  const rows = db
    .prepare(
      `SELECT project, tool,
              SUM(added) AS added, SUM(removed) AS removed,
              COUNT(DISTINCT file_path) AS files
       FROM code_edits WHERE ts > ?${cat.sql}
       GROUP BY project, tool ORDER BY added DESC`,
    )
    .all(sinceTs, ...cat.params) as ProjectCodeEditRow[]
  return rows.map((r) => ({
    project: r.project,
    tool: r.tool,
    added: r.added,
    removed: r.removed,
    files: r.files,
  }))
}

/**
 * 每个项目动过的文件数。
 *
 * 必须单独查，不能把 codeEditsByProject 的 files 按工具相加：同一个文件既被
 * Claude 改过又被 Codex 改过时，那样会数两次。这种偏差不会报错，只会让
 * 「改了几个文件」悄悄虚高。
 */
export function codeEditFilesByProject(
  db: Db,
  sinceTs: number,
  categories: FileCategory[] | null,
): { project: string; files: number }[] {
  const cat = categoryClause(categories)
  return db
    .prepare(
      `SELECT project, COUNT(DISTINCT file_path) AS files
       FROM code_edits WHERE ts > ?${cat.sql}
       GROUP BY project`,
    )
    .all(sinceTs, ...cat.params) as { project: string; files: number }[]
}

export function codeEditTotals(
  db: Db,
  sinceTs: number,
  categories: FileCategory[] | null,
): CodeEditTotals {
  const cat = categoryClause(categories)
  // COALESCE 不能省：空表上 SUM 返回 NULL，直接透到页面就是「null 行」
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(added), 0) AS added,
              COALESCE(SUM(removed), 0) AS removed,
              COUNT(DISTINCT file_path) AS files,
              COUNT(DISTINCT ${EDIT_DAY_EXPR}) AS active_days
       FROM code_edits WHERE ts > ?${cat.sql}`,
    )
    .get(sinceTs, ...cat.params) as {
    added: number
    removed: number
    files: number
    active_days: number
  }
  return { added: row.added, removed: row.removed, files: row.files, activeDays: row.active_days }
}

/** 最早一条改动的日期，供 all 区间定起点；空库返回 null */
export function firstCodeEditDate(db: Db, categories: FileCategory[] | null): string | null {
  const cat = categoryClause(categories)
  const row = db
    .prepare(
      `SELECT date(MIN(ts), 'unixepoch', 'localtime') AS d FROM code_edits WHERE 1=1${cat.sql}`,
    )
    .get(...cat.params) as { d: string | null }
  return row.d
}

/** 按月 × 工具的代码写入行数，供账单页佐证「用量不可折算的工具到底有没有在用」 */
export function codeEditsByMonth(db: Db): { month: string; tool: ToolId; added: number }[] {
  return db
    .prepare(
      `SELECT strftime('%Y-%m', ts, 'unixepoch', 'localtime') AS month, tool, SUM(added) AS added
       FROM code_edits GROUP BY month, tool ORDER BY month ASC`,
    )
    .all() as { month: string; tool: ToolId; added: number }[]
}
