import type { Db } from '@/lib/db/connection'
import type { ToolId, ToolStatus, WindowKind } from '@/lib/types'

export interface SnapshotRow {
  tool: ToolId
  windowKind: WindowKind
  usedPercent: number
  resetsAt: number | null
  capturedAt: number
}

interface RawSnapshot {
  tool: ToolId
  window_kind: WindowKind
  used_percent: number
  resets_at: number | null
  captured_at: number
}

const toSnapshotRow = (r: RawSnapshot): SnapshotRow => ({
  tool: r.tool,
  windowKind: r.window_kind,
  usedPercent: r.used_percent,
  resetsAt: r.resets_at,
  capturedAt: r.captured_at,
})

export function insertSnapshots(db: Db, statuses: ToolStatus[]): void {
  const stmt = db.prepare(
    `INSERT INTO snapshots (tool, window_kind, used_percent, resets_at, captured_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
  const run = db.transaction((items: ToolStatus[]) => {
    for (const s of items) {
      for (const w of s.windows) {
        stmt.run(s.tool, w.kind, w.usedPercent, w.resetsAt, s.capturedAt)
      }
    }
  })
  run(statuses)
}

export function latestSnapshots(db: Db): SnapshotRow[] {
  const rows = db
    .prepare(
      `SELECT s.tool, s.window_kind, s.used_percent, s.resets_at, s.captured_at
       FROM snapshots s
       JOIN (
         SELECT tool, window_kind, MAX(captured_at) AS max_at
         FROM snapshots GROUP BY tool, window_kind
       ) m ON s.tool = m.tool AND s.window_kind = m.window_kind AND s.captured_at = m.max_at
       GROUP BY s.tool, s.window_kind`,
    )
    .all() as RawSnapshot[]
  return rows.map(toSnapshotRow)
}

export function snapshotHistory(
  db: Db,
  tool: ToolId,
  kind: WindowKind,
  sinceTs: number,
): SnapshotRow[] {
  const rows = db
    .prepare(
      `SELECT tool, window_kind, used_percent, resets_at, captured_at
       FROM snapshots
       WHERE tool = ? AND window_kind = ? AND captured_at > ?
       ORDER BY captured_at ASC`,
    )
    .all(tool, kind, sinceTs) as RawSnapshot[]
  return rows.map(toSnapshotRow)
}
