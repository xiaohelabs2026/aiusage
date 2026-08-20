import type { DailyCodeEditRow, ProjectCodeEditRow } from '@/lib/db'
import { dateKeysBack } from '@/lib/detail'
import type { FileCategory } from '@/lib/fileCategory'
import type { ToolId } from '@/lib/types'

/**
 * 代码产出页的数据整形。
 * 查询留在 db.ts，这里只负责补齐空日、拼成图表要的形状。
 */

export type CodeCategoryFilter = 'code' | 'all'

/**
 * 各工具的口径说明。采不到就如实说采不到——不能拿 0 顶替，
 * 0 会被读成「今天没写代码」，和「压根没有数据源」是两回事。
 */
export const CODE_TOOL_NOTES: { tool: ToolId; note: string }[] = [
  {
    tool: 'gemini',
    note:
      'Antigravity 的会话库里没有逐条改动的时间戳，只能按会话最后活动的时间归日。' +
      '行数是准的，跨天的长会话会被压到最后一天。',
  },
]

/**
 * 某个自然日的本地零点。
 *
 * 区间的起点必须落在整天上：直接用 now - 7*86400 是滚动 168 小时，会多含
 * 最早那天的半天，于是顶部合计比下面 7 根柱子之和大一截——同屏两个都叫
 * 「7 天」却对不上。这个坑在成本页上已经踩过一次。
 */
export function startOfDayTs(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number)
  return Math.floor(new Date(y, m - 1, d).getTime() / 1000)
}

/** 页面上的「仅代码 / 全部文件」。null 表示不过滤。 */
export function categoriesFor(filter: CodeCategoryFilter): FileCategory[] | null {
  return filter === 'code' ? ['code'] : null
}

export interface CodeDayPoint {
  date: string
  byTool: Partial<Record<ToolId, { added: number; removed: number }>>
}

/**
 * 两个 'YYYY-MM-DD' 相差几天。
 *
 * 走 Date.UTC 而不是本地 Date 相减：跨夏令时的那一天本地时间只有 23 小时
 * （或 25 小时），除以 86400000 再取整就会差一天，页面上表现为柱状图
 * 凭空少一根或多一根空柱。日历天数的算术与时区无关，用 UTC 才是对的。
 */
export function dayDiff(from: string, to: string): number {
  const [y1, m1, d1] = from.split('-').map(Number)
  const [y2, m2, d2] = to.split('-').map(Number)
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000)
}

export interface ProjectGroup {
  project: string
  added: number
  removed: number
  files: number
  /** 按新增降序的工具拆分，用于表格里的迷你分布条 */
  byTool: { tool: ToolId; added: number }[]
}

/**
 * 把「项目 × 工具」的行并成按项目的排行。
 *
 * files 不从入参的行里相加，而是另外查一次按项目去重的数——同一个文件被两个
 * 工具都改过时，相加会数两次。
 */
export function groupProjects(
  rows: ProjectCodeEditRow[],
  filesByProject: { project: string; files: number }[],
): ProjectGroup[] {
  const files = new Map(filesByProject.map((f) => [f.project, f.files]))
  const grouped = rows.reduce<Map<string, ProjectGroup>>((acc, r) => {
    const at = acc.get(r.project) ?? {
      project: r.project,
      added: 0,
      removed: 0,
      files: files.get(r.project) ?? 0,
      byTool: [],
    }
    return acc.set(r.project, {
      ...at,
      added: at.added + r.added,
      removed: at.removed + r.removed,
      byTool: [...at.byTool, { tool: r.tool, added: r.added }],
    })
  }, new Map())

  return [...grouped.values()]
    .map((g) => ({ ...g, byTool: [...g.byTool].sort((a, b) => b.added - a.added) }))
    .sort((a, b) => b.added - a.added)
}

/**
 * 补齐区间内每一天，没有改动的那天留空对象。
 *
 * 不能只画有数据的天：那样「周末两天没写代码」会被直接压缩掉，
 * 剩下的柱子连成一条假的高位平线。
 */
export function buildDailySeries(
  rows: DailyCodeEditRow[],
  today: string,
  from: string,
): CodeDayPoint[] {
  const byDate = rows.reduce<Map<string, CodeDayPoint['byTool']>>((acc, r) => {
    const at = acc.get(r.date) ?? {}
    return acc.set(r.date, { ...at, [r.tool]: { added: r.added, removed: r.removed } })
  }, new Map())

  const count = Math.max(1, dayDiff(from, today) + 1)
  return dateKeysBack(today, count).map((date) => ({ date, byTool: byDate.get(date) ?? {} }))
}
