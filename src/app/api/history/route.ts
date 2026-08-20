import { NextRequest, NextResponse } from 'next/server'
import { getDb, eventTotals, snapshotHistory } from '@/lib/db'
import type { ToolId, WindowKind } from '@/lib/types'

export const dynamic = 'force-dynamic'

const TOOLS: ToolId[] = ['claude', 'codex', 'gemini']
const KINDS: WindowKind[] = ['5h', '7d']

export async function GET(req: NextRequest) {
  const range = req.nextUrl.searchParams.get('range') === '7d' ? '7d' : '24h'
  const now = Math.floor(Date.now() / 1000)
  const sinceTs = now - (range === '7d' ? 7 * 86400 : 86400)
  const db = getDb()

  const snapshots = TOOLS.flatMap((tool) =>
    KINDS.flatMap((kind) =>
      snapshotHistory(db, tool, kind, sinceTs).map((r) => ({
        tool,
        kind,
        usedPercent: r.usedPercent,
        capturedAt: r.capturedAt,
      })),
    ),
  )

  return NextResponse.json({
    range,
    snapshots,
    totalsByBucket: eventTotals(db, sinceTs, range === '7d' ? 'day' : 'hour'),
    totalsByModel: eventTotals(db, sinceTs, 'model'),
    totalsByProject: eventTotals(db, sinceTs, 'project'),
    totalsByTool: eventTotals(db, sinceTs, 'tool'),
  })
}
