import type { Db } from '@/lib/db/connection'

export interface BriefingRow {
  generatedAt: number
  factsJson: string
  content: string
  fromAi: boolean
}

export function saveBriefing(
  db: Db,
  factsJson: string,
  content: string,
  generatedAt: number,
  fromAi: boolean,
): void {
  db.prepare(
    'INSERT INTO briefings (generated_at, facts_json, content, from_ai) VALUES (?, ?, ?, ?)',
  ).run(generatedAt, factsJson, content, fromAi ? 1 : 0)
}

export function latestBriefing(db: Db): BriefingRow | null {
  const row = db
    .prepare(
      'SELECT generated_at, facts_json, content, from_ai FROM briefings ORDER BY id DESC LIMIT 1',
    )
    .get() as
    | { generated_at: number; facts_json: string; content: string; from_ai: number }
    | undefined
  return row
    ? {
        generatedAt: row.generated_at,
        factsJson: row.facts_json,
        content: row.content,
        fromAi: row.from_ai === 1,
      }
    : null
}
