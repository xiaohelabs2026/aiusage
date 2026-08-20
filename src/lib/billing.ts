import { z } from 'zod'
import type { MonthlyTokenGroupRow } from '@/lib/db'
import { eventCostUsd } from '@/lib/pricing'
import { TOOL_META } from '@/lib/toolMeta'
import { tokenUsageIsCollectable } from '@/lib/toolCapabilities'
import type { Subscription, ToolId } from '@/lib/types'

/** 等价成本低于这个数视为「没在用」 */
const IDLE_THRESHOLD_USD = 0.01
/** 当前月已过时间不足这个天数就不外推，样本太少数字会飘 */
const MIN_DAYS_FOR_PROJECTION = 0.5
/** 当前月已过时间不足这个天数就不判定闲置，月初零消耗是常态，不代表白花钱 */
const MIN_DAYS_FOR_IDLE = 1

const TOOL_IDS = Object.keys(TOOL_META) as ToolId[]

export interface ToolBilling {
  tool: ToolId
  plan: string
  spendUsd: number // 该月摊销后的月费
  equivalentUsd: number // 该月等价 API 成本
  ratio: number | null // equivalent / spend；无订阅或数据不可用时为 null
  idle: boolean // 付了钱但几乎没消耗
  /** 该月这个工具写入的代码行数。用量不可折算时，它是唯一能说明「有没有在用」的证据。 */
  linesAdded: number
  /**
   * 该月早于这个工具第一条可信数据——我们不知道当时用没用，不是「没用」。
   * 和 idle 必须分开：把「无从得知」显示成「回本 0.0×」等于断言订阅白花了。
   */
  noData: boolean
  /**
   * 这个工具本身不提供 token 用量，等价成本无从折算。
   * 同样必须和 idle 分开：它在用，只是没法给用量标价。
   */
  unmeasurable: boolean
  partial: boolean // 该工具在该月的数据覆盖不完整
}

export interface MonthBilling {
  month: string // 'YYYY-MM'
  partial: boolean
  noData: boolean // 该月所有工具都早于其第一条可信数据
  tools: ToolBilling[] // 按等价成本降序
  spendUsd: number
  equivalentUsd: number
  /** 其中「用量不可折算」的那部分月费。它计入总支出，但不进回本倍数的分母。 */
  unmeasurableSpendUsd: number
  ratio: number | null
  projectedUsd: number | null // 仅当前月
  projectedRatio: number | null
}

export interface BillingRollup {
  months: MonthBilling[] // 按月份升序
  current: MonthBilling | null
  subscriptions: Subscription[]
  warnings: string[]
}

export interface BillingInput {
  groups: MonthlyTokenGroupRow[]
  subscriptions: Subscription[]
  firstEventTs: Partial<Record<ToolId, number>>
  /** 按月 × 工具的代码写入行数。用量不可折算的工具靠它证明「在用」。 */
  codeLines?: { month: string; tool: ToolId; added: number }[]
  now: number // unix 秒
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** unix 秒 → 本地时区的 'YYYY-MM' */
export function monthKeyOf(tsSeconds: number): string {
  const d = new Date(tsSeconds * 1000)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`
}

/** 生成 [from, to] 闭区间内连续的月份序列 */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = []
  const [toYear, toMonth] = to.split('-').map(Number)
  let [year, month] = from.split('-').map(Number)
  while (year < toYear || (year === toYear && month <= toMonth)) {
    out.push(`${year}-${pad2(month)}`)
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }
  return out
}

const monthlyAmount = (s: Subscription): number =>
  s.cycle === 'yearly' ? s.amount / 12 : s.amount

/** 某工具在某月生效的订阅；多条重叠时取生效月最晚的一条 */
function subscriptionFor(
  subscriptions: Subscription[],
  tool: ToolId,
  month: string,
): Subscription | null {
  const matches = subscriptions.filter(
    (s) => s.tool === tool && s.startedOn <= month && (s.endedOn === null || month <= s.endedOn),
  )
  if (matches.length === 0) return null
  return matches.reduce((best, s) => (s.startedOn > best.startedOn ? s : best))
}

/** 结束月早于生效月的订阅永远匹配不到任何月份，得显式提示，否则用户毫无察觉 */
function invalidRangeWarnings(subscriptions: Subscription[]): string[] {
  return subscriptions
    .filter((s) => s.endedOn !== null && s.endedOn < s.startedOn)
    .map((s) => {
      const label = TOOL_META[s.tool]?.label ?? s.tool
      return `${label} 的订阅结束月（${s.endedOn}）早于生效月（${s.startedOn}），这条不会计入任何月份`
    })
}

/** 生效期重叠的订阅会让月费归属含糊，这里挑出来提示用户去修数据 */
function overlapWarnings(subscriptions: Subscription[]): string[] {
  const tools = Array.from(new Set(subscriptions.map((s) => s.tool)))
  return tools.flatMap((tool) => {
    const list = subscriptions
      .filter((s) => s.tool === tool)
      .sort((a, b) => a.startedOn.localeCompare(b.startedOn))
    return list.slice(1).flatMap((s, i) => {
      const prev = list[i]
      if (prev.endedOn !== null && prev.endedOn < s.startedOn) return []
      const label = TOOL_META[tool]?.label ?? tool
      return [
        `${label} 的订阅（${prev.startedOn} 起）与（${s.startedOn} 起）生效期重叠，重叠月份按生效月最晚的一条计费`,
      ]
    })
  })
}

function isToolPartial(
  tool: ToolId,
  month: string,
  currentMonth: string,
  firstEventTs: Partial<Record<ToolId, number>>,
): boolean {
  if (month === currentMonth) return true // 月还没过完
  const first = firstEventTs[tool]
  if (first === undefined) return false
  // 该工具的数据从这个月的月中才开始，整月总量被低估
  return monthKeyOf(first) === month && new Date(first * 1000).getDate() > 1
}

/** now 所在月份已经过去的天数（本地时区，含小数） */
function elapsedDaysInMonth(now: number): number {
  const d = new Date(now * 1000)
  const monthStartMs = new Date(d.getFullYear(), d.getMonth(), 1).getTime()
  return (now * 1000 - monthStartMs) / 86_400_000
}

/** 按当前月已过天数的日均，外推到月末 */
function projectToMonthEnd(equivalentUsd: number, now: number): number | null {
  const d = new Date(now * 1000)
  const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  const elapsedDays = elapsedDaysInMonth(now)
  if (elapsedDays < MIN_DAYS_FOR_PROJECTION) return null
  return (equivalentUsd / elapsedDays) * daysInMonth
}

const ratioOf = (equivalentUsd: number, spendUsd: number): number | null =>
  spendUsd > 0 ? equivalentUsd / spendUsd : null

export function rollupBilling(input: BillingInput): BillingRollup {
  const { groups, subscriptions, firstEventTs, now } = input
  const linesByMonthTool = new Map(
    (input.codeLines ?? []).map((r) => [`${r.month}:${r.tool}`, r.added]),
  )
  const currentMonth = monthKeyOf(now)

  // 月份区间：最早的数据月 / 订阅生效月 → 当前月，中间的空月份也要填满
  const candidates = [
    ...groups.map((g) => g.month),
    ...subscriptions.map((s) => s.startedOn),
  ].filter((m) => m <= currentMonth)
  const startMonth = candidates.reduce((a, b) => (a < b ? a : b), currentMonth)
  const monthKeys = monthsBetween(startMonth, currentMonth)

  // (月份, 工具) → 等价成本
  const equivalent = new Map<string, number>()
  for (const g of groups) {
    const key = `${g.month}:${g.tool}`
    equivalent.set(key, (equivalent.get(key) ?? 0) + eventCostUsd(g))
  }

  const elapsedDays = elapsedDaysInMonth(now)

  const months: MonthBilling[] = monthKeys.map((month) => {
    const tools = TOOL_IDS.map((tool): ToolBilling | null => {
      const sub = subscriptionFor(subscriptions, tool, month)
      const equivalentUsd = equivalent.get(`${month}:${tool}`) ?? 0
      if (sub === null && equivalentUsd === 0) return null // 既没订阅也没消耗，不占位置
      const spendUsd = sub ? monthlyAmount(sub) : 0

      // 该月整个落在这个工具第一条可信数据之前 —— 无从得知当时用没用。
      const first = firstEventTs[tool]
      const noData = equivalentUsd === 0 && first !== undefined && month < monthKeyOf(first)

      // 这个工具本身就不提供 token 用量，等价成本无从折算。
      // 原来这里把「没有 token 事件」直接当成「订阅了没用」，对 Gemini 是错的：
      // 它一直在用（代码改动就是证据），只是用量不可采集。
      // 页面照此写出「$24.00/月在白烧」，是一句关于钱的假话。
      const unmeasurable = !tokenUsageIsCollectable(tool) && spendUsd > 0

      return {
        tool,
        plan: sub?.plan ?? '',
        spendUsd,
        equivalentUsd,
        linesAdded: linesByMonthTool.get(`${month}:${tool}`) ?? 0,
        ratio: noData || unmeasurable ? null : ratioOf(equivalentUsd, spendUsd),
        idle:
          !noData &&
          !unmeasurable &&
          spendUsd > 0 &&
          equivalentUsd < IDLE_THRESHOLD_USD &&
          (month !== currentMonth || elapsedDays >= MIN_DAYS_FOR_IDLE),
        noData,
        unmeasurable,
        partial: isToolPartial(tool, month, currentMonth, firstEventTs),
      }
    })
      .filter((t): t is ToolBilling => t !== null)
      .sort((a, b) => b.equivalentUsd - a.equivalentUsd)

    const spendUsd = tools.reduce((sum, t) => sum + t.spendUsd, 0)
    const equivalentUsd = tools.reduce((sum, t) => sum + t.equivalentUsd, 0)
    const projectedUsd = month === currentMonth ? projectToMonthEnd(equivalentUsd, now) : null
    // 只要有一个「在付费但用量未知」的工具，整月回本率就不成立：
    // 它的月费进了分母，用量却没进分子，算出来的数字必然偏低且偏低多少不可知。
    // 不要求全部工具都 noData——那会让「claude 未知 + codex 已知」的月份
    // 退回一个看似精确的 0.02×。
    const noData = tools.some((t) => t.noData && t.spendUsd > 0)

    // 用量不可折算的工具，其月费必须从回本倍数的分母里剔掉，否则分母含它、
    // 分子不含，倍数被无声压低。Gemini 的 24/月 就一直在压着每个月的数字。
    //
    // 这里和 noData 的处理刻意不同：noData 是「这个月可能漏了用量」，漏多少
    // 不可知，只能整个作废；unmeasurable 是「已知永远测不到」，边界清楚，
    // 可以明确剔出去再算，剩下的倍数对「能测的那部分」仍然成立。
    const unmeasurableSpendUsd = tools
      .filter((t) => t.unmeasurable)
      .reduce((sum, t) => sum + t.spendUsd, 0)
    const measurableSpendUsd = spendUsd - unmeasurableSpendUsd

    return {
      month,
      partial: tools.some((t) => t.partial),
      noData,
      tools,
      spendUsd,
      equivalentUsd,
      unmeasurableSpendUsd,
      ratio: noData ? null : ratioOf(equivalentUsd, measurableSpendUsd),
      projectedUsd,
      projectedRatio: projectedUsd === null ? null : ratioOf(projectedUsd, measurableSpendUsd),
    }
  })

  return {
    months,
    current: months.find((m) => m.month === currentMonth) ?? null,
    subscriptions,
    warnings: [...invalidRangeWarnings(subscriptions), ...overlapWarnings(subscriptions)],
  }
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/

export const subscriptionInputSchema = z.object({
  tool: z.enum(['claude', 'codex', 'gemini']),
  plan: z.string().max(40), // 允许空字符串，但不给默认值——避免 PATCH 时把已有套餐名冲掉
  amount: z.number().positive('月费必须大于 0').max(100_000),
  currency: z.literal('USD'), // v1 只支持美元，不做汇率换算
  cycle: z.enum(['monthly', 'yearly']),
  startedOn: z.string().regex(MONTH_RE, '生效月格式应为 YYYY-MM'),
  endedOn: z.string().regex(MONTH_RE, '结束月格式应为 YYYY-MM').nullable(),
})

export const subscriptionPatchSchema = subscriptionInputSchema.partial()

/** zod 报错 → 一句中文提示 */
export function firstIssueMessage(error: z.ZodError): string {
  const issue = error.issues[0]
  return issue ? `${issue.path.join('.') || '字段'}：${issue.message}` : '参数不合法'
}
