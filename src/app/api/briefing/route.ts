import { NextResponse } from 'next/server'
import { briefingStaleness, generateBriefing } from '@/lib/briefing'
import { getDb, latestBriefing } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET() {
  const briefing = latestBriefing(getDb())
  if (!briefing) return NextResponse.json(null)
  const now = Math.floor(Date.now() / 1000)
  return NextResponse.json({
    generatedAt: briefing.generatedAt,
    content: briefing.content,
    fromAi: briefing.fromAi,
    // 过期判断放服务端：口径变更时刻这类规则不该散落到组件里
    staleness: briefingStaleness(briefing.generatedAt, now),
    now,
  })
}

export async function POST() {
  const now = Math.floor(Date.now() / 1000)
  const result = await generateBriefing(getDb(), now)
  return NextResponse.json({
    generatedAt: now,
    content: result.content,
    fromAi: result.fromAi,
    staleness: { stale: false },
    now,
  })
}
