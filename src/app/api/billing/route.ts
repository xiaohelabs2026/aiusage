import { NextResponse } from 'next/server'
import { rollupBilling } from '@/lib/billing'
import {
  eventTokenGroupsByMonth,
  codeEditsByMonth,
  firstEventTsByTool,
  getDb,
  listSubscriptions,
} from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET() {
  const db = getDb()
  const now = Math.floor(Date.now() / 1000)
  const rollup = rollupBilling({
    groups: eventTokenGroupsByMonth(db),
    subscriptions: listSubscriptions(db),
    firstEventTs: firstEventTsByTool(db),
    codeLines: codeEditsByMonth(db),
    now,
  })
  return NextResponse.json({ updatedAt: now, ...rollup })
}
