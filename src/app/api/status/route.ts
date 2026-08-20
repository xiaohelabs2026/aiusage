import { NextResponse } from 'next/server'
import { getCollector, startCollector } from '@/lib/collector'
import { getDb, latestSnapshots, snapshotHistory } from '@/lib/db'
import { historyStartFor, predictDepletion } from '@/lib/predict'
import type { ToolId, ToolStatus } from '@/lib/types'

export const dynamic = 'force-dynamic'

const TOOLS: ToolId[] = ['claude', 'codex', 'gemini']
const STALE_MAX_SECONDS = 30 * 60 // 30 分钟内的历史快照可作为兜底展示

/** 从 DB 最新快照为某工具构造回退状态（接口暂时不可用时用） */
function snapshotFallback(tool: ToolId, now: number, hint?: string): ToolStatus | null {
  const rows = latestSnapshots(getDb()).filter((r) => r.tool === tool)
  if (rows.length === 0) return null
  const capturedAt = rows.reduce((max, r) => Math.max(max, r.capturedAt), 0)
  if (now - capturedAt >= STALE_MAX_SECONDS) return null
  return {
    tool,
    connected: true,
    stale: true,
    windows: rows.map((r) => ({ kind: r.windowKind, usedPercent: r.usedPercent, resetsAt: r.resetsAt })),
    capturedAt,
    error: hint ?? '接口暂时不可用，显示最近数据',
  }
}

export async function GET() {
  startCollector()
  const now = Math.floor(Date.now() / 1000)
  const liveByTool = new Map(getCollector().getLiveStatuses().map((s) => [s.tool, s]))

  const ordered: ToolStatus[] = TOOLS.map((tool) => {
    const live = liveByTool.get(tool)
    // 实时数据可用 → 直接用
    if (live && live.connected && !live.stale && live.windows.length > 0) return live
    // 实时不可用（如 429）→ 用近期 DB 快照兜底，标记 stale
    const fallback = snapshotFallback(tool, now, live?.error)
    if (fallback) return fallback
    // 确实没有可用数据
    return (
      live ?? { tool, connected: false, windows: [], error: '暂无数据', capturedAt: 0 }
    )
  })
  const db = getDb()
  const withPredictions = ordered.map((s) => ({
    ...s,
    windows: s.windows.map((w) => ({
      ...w,
      prediction: predictDepletion(
        snapshotHistory(db, s.tool, w.kind, historyStartFor(w.kind, now)),
        w.resetsAt,
        now,
        w.kind,
      ),
    })),
  }))
  return NextResponse.json({ statuses: withPredictions, updatedAt: now })
}
