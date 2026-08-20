import { CLAUDE_TRUST_SQL, claudeTrustedSinceTs } from '@/lib/dataTrust'
import type { Db } from '@/lib/db/connection'
import type { ToolId, UsageEvent } from '@/lib/types'

export interface TotalRow {
  key: string
  inputTokens: number
  outputTokens: number
}

export interface TokenGroupRow {
  tool: ToolId
  model: string
  project: string
  inputTokens: number
  cacheWriteTokens: number
  cacheReadTokens: number
  outputTokens: number
}

export interface DailyTokenGroupRow extends TokenGroupRow {
  date: string // 'YYYY-MM-DD'，本地时区
}

export interface MonthlyTokenGroupRow extends TokenGroupRow {
  month: string // 'YYYY-MM'，本地时区
}

interface RawTokenGroup {
  tool: ToolId
  model: string
  project: string
  input_tokens: number
  cache_write_tokens: number
  cache_read_tokens: number
  output_tokens: number
}

const toTokenGroup = (r: RawTokenGroup): TokenGroupRow => ({
  tool: r.tool,
  model: r.model,
  project: r.project,
  inputTokens: r.input_tokens,
  cacheWriteTokens: r.cache_write_tokens,
  cacheReadTokens: r.cache_read_tokens,
  outputTokens: r.output_tokens,
})

const TOKEN_SUMS = `SUM(input_tokens) AS input_tokens,
                    SUM(cache_write_tokens) AS cache_write_tokens,
                    SUM(cache_read_tokens) AS cache_read_tokens,
                    SUM(output_tokens) AS output_tokens`

export function insertEvents(db: Db, events: UsageEvent[]): void {
  // 同一 dedupe_key 再次写入时取各项最大值，而不是忽略。
  // 流式生成期间同一条消息会被反复落盘，usage 逐次累加，最后一次才是最终值；
  // 用 INSERT OR IGNORE 会永远留住第一行那个残缺的 output（常常只有个位数）。
  // ts 不更新，保留首次出现的时间。
  const stmt = db.prepare(
    `INSERT INTO events
       (dedupe_key, tool, ts, model, project, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(dedupe_key) DO UPDATE SET
       input_tokens       = MAX(input_tokens, excluded.input_tokens),
       cache_write_tokens = MAX(cache_write_tokens, excluded.cache_write_tokens),
       cache_read_tokens  = MAX(cache_read_tokens, excluded.cache_read_tokens),
       output_tokens      = MAX(output_tokens, excluded.output_tokens)`,
  )
  const run = db.transaction((items: UsageEvent[]) => {
    for (const e of items) {
      stmt.run(
        e.dedupeKey,
        e.tool,
        e.ts,
        e.model,
        e.project,
        e.inputTokens,
        e.cacheWriteTokens,
        e.cacheReadTokens,
        e.outputTokens,
      )
    }
  })
  run(events)
}

const GROUP_EXPR: Record<'hour' | 'day' | 'model' | 'project' | 'tool', string> = {
  hour: "strftime('%Y-%m-%d %H:00', ts, 'unixepoch', 'localtime')",
  day: "strftime('%Y-%m-%d', ts, 'unixepoch', 'localtime')",
  model: 'model',
  project: 'project',
  tool: 'tool',
}

export function eventTotals(
  db: Db,
  sinceTs: number,
  groupBy: 'hour' | 'day' | 'model' | 'project' | 'tool',
): TotalRow[] {
  const expr = GROUP_EXPR[groupBy]
  const rows = db
    .prepare(
      `SELECT ${expr} AS key,
              SUM(input_tokens + cache_write_tokens + cache_read_tokens) AS input_tokens,
              SUM(output_tokens) AS output_tokens
       FROM events WHERE ts > ? AND ${CLAUDE_TRUST_SQL}
       GROUP BY key ORDER BY key ASC`,
    )
    .all(sinceTs, claudeTrustedSinceTs()) as {
    key: string
    input_tokens: number
    output_tokens: number
  }[]
  return rows.map((r) => ({
    key: r.key,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
  }))
}

/** 按 (tool, model, project) 汇总各类 token，供成本计算使用 */
export function eventTokenGroups(db: Db, sinceTs: number): TokenGroupRow[] {
  const rows = db
    .prepare(
      `SELECT tool, model, project, ${TOKEN_SUMS}
       FROM events WHERE ts > ? AND ${CLAUDE_TRUST_SQL}
       GROUP BY tool, model, project`,
    )
    .all(sinceTs, claudeTrustedSinceTs()) as RawTokenGroup[]
  return rows.map(toTokenGroup)
}

/** 在 eventTokenGroups 的基础上多一个日期维度，供明细页按天列消费清单 */
export function eventTokenGroupsByDay(db: Db, sinceTs: number): DailyTokenGroupRow[] {
  const rows = db
    .prepare(
      `SELECT date(ts, 'unixepoch', 'localtime') AS day,
              tool, model, project, ${TOKEN_SUMS}
       FROM events WHERE ts > ? AND ${CLAUDE_TRUST_SQL}
       GROUP BY day, tool, model, project
       ORDER BY day DESC`,
    )
    .all(sinceTs, claudeTrustedSinceTs()) as (RawTokenGroup & { day: string })[]
  return rows.map((r) => ({ ...toTokenGroup(r), date: r.day }))
}

/** 在 eventTokenGroups 的基础上多一个月份维度，供账单页按月折算成本 */
export function eventTokenGroupsByMonth(db: Db): MonthlyTokenGroupRow[] {
  const rows = db
    .prepare(
      `SELECT strftime('%Y-%m', ts, 'unixepoch', 'localtime') AS month,
              tool, model, project, ${TOKEN_SUMS}
       FROM events WHERE ${CLAUDE_TRUST_SQL}
       GROUP BY month, tool, model, project
       ORDER BY month ASC`,
    )
    .all(claudeTrustedSinceTs()) as (RawTokenGroup & { month: string })[]
  return rows.map((r) => ({ ...toTokenGroup(r), month: r.month }))
}

/** 每个工具第一条事件的时间戳；没有任何事件的工具不出现在结果里 */
export function firstEventTsByTool(db: Db): Partial<Record<ToolId, number>> {
  const rows = db
    .prepare(`SELECT tool, MIN(ts) AS first_ts FROM events WHERE ${CLAUDE_TRUST_SQL} GROUP BY tool`)
    .all(claudeTrustedSinceTs()) as { tool: ToolId; first_ts: number }[]
  return Object.fromEntries(rows.map((r) => [r.tool, r.first_ts]))
}

export function maxEventTs(db: Db, tool: ToolId): number {
  const row = db.prepare('SELECT MAX(ts) AS m FROM events WHERE tool = ?').get(tool) as {
    m: number | null
  }
  return row.m ?? 0
}
