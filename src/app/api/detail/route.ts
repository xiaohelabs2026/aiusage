import { NextRequest, NextResponse } from 'next/server'
import { eventTokenGroupsByDay, getDb } from '@/lib/db'
import { dateKeyOf, rollupDaily } from '@/lib/detail'
import { claudeTrustedSinceDate } from '@/lib/dataTrust'

export const dynamic = 'force-dynamic'

/**
 * 明细页的时间窗。不提供 24h——按天的清单只有一行，没有意义；
 * 起步就是 7 天，最长看全部。
 */
const RANGE_SECONDS: Record<string, number> = {
  '7d': 7 * 86400,
  '30d': 30 * 86400,
  '90d': 90 * 86400,
  all: 0,
}

export async function GET(req: NextRequest) {
  const rangeParam = req.nextUrl.searchParams.get('range') ?? '30d'
  const range = rangeParam in RANGE_SECONDS ? rangeParam : '30d'
  const now = Math.floor(Date.now() / 1000)
  const sinceTs = range === 'all' ? 0 : now - RANGE_SECONDS[range]

  const rollup = rollupDaily(eventTokenGroupsByDay(getDb(), sinceTs))
  // today 由服务端算：它和分组用的是同一个进程时区，客户端自己 new Date()
  // 可能落在另一个时区，把「今天」对到隔壁那一行去
  return NextResponse.json({
    range,
    updatedAt: now,
    today: dateKeyOf(now),
    claudeTrustedSince: claudeTrustedSinceDate(),
    ...rollup,
  })
}
