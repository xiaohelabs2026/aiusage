import { NextRequest, NextResponse } from 'next/server'
import { eventTokenGroups, getDb } from '@/lib/db'
import { rollupCosts } from '@/lib/costs'
import { claudeTrustedSinceDate } from '@/lib/dataTrust'

export const dynamic = 'force-dynamic'

const RANGE_SECONDS: Record<string, number> = {
  '24h': 86400,
  '7d': 7 * 86400,
  '30d': 30 * 86400,
  all: 0,
}

export async function GET(req: NextRequest) {
  const rangeParam = req.nextUrl.searchParams.get('range') ?? '7d'
  const range = rangeParam in RANGE_SECONDS ? rangeParam : '7d'
  const now = Math.floor(Date.now() / 1000)
  const sinceTs = range === 'all' ? 0 : now - RANGE_SECONDS[range]

  const rollup = rollupCosts(eventTokenGroups(getDb(), sinceTs))
  // 可信边界由服务端读环境变量：页面是 client 组件，拿不到 process.env
  return NextResponse.json({
    range,
    updatedAt: now,
    claudeTrustedSince: claudeTrustedSinceDate(),
    ...rollup,
  })
}
