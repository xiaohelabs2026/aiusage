import { NextRequest, NextResponse } from 'next/server'
import {
  buildDailySeries,
  categoriesFor,
  CODE_TOOL_NOTES,
  groupProjects,
  startOfDayTs,
  type CodeCategoryFilter,
} from '@/lib/codeOutput'
import {
  codeEditFilesByProject,
  codeEditTotals,
  codeEditsByDay,
  codeEditsByProject,
  firstCodeEditDate,
  getDb,
} from '@/lib/db'
import { dateKeyOf, dateKeysBack } from '@/lib/detail'

export const dynamic = 'force-dynamic'

/** 与明细页同一套区间。按天看代码量，24h 只有一根柱子，没有意义。 */
const RANGE_DAYS: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90, all: 0 }

export async function GET(req: NextRequest) {
  const rangeParam = req.nextUrl.searchParams.get('range') ?? '30d'
  const range = rangeParam in RANGE_DAYS ? rangeParam : '30d'
  const categoryParam = req.nextUrl.searchParams.get('category')
  const category: CodeCategoryFilter = categoryParam === 'all' ? 'all' : 'code'
  const categories = categoriesFor(category)

  const now = Math.floor(Date.now() / 1000)
  const today = dateKeyOf(now)
  const db = getDb()

  // 起点先定在自然日上，再由它反推 sinceTs——这样顶部合计和柱状图
  // 覆盖的是同一批天，两个数字能对上账
  const from =
    range === 'all'
      ? (firstCodeEditDate(db, categories) ?? today)
      : dateKeysBack(today, RANGE_DAYS[range])[0]
  const sinceTs = startOfDayTs(from) - 1

  return NextResponse.json({
    range,
    category,
    today,
    updatedAt: now,
    days: buildDailySeries(codeEditsByDay(db, sinceTs, categories), today, from),
    projects: groupProjects(
      codeEditsByProject(db, sinceTs, categories),
      codeEditFilesByProject(db, sinceTs, categories),
    ),
    totals: codeEditTotals(db, sinceTs, categories),
    notes: CODE_TOOL_NOTES,
  })
}
