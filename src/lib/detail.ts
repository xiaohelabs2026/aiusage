import type { TokenTotals } from '@/lib/costs'
import type { DailyTokenGroupRow } from '@/lib/db'
import { costBreakdown } from '@/lib/pricing'
import type { ToolId } from '@/lib/types'

/**
 * Claude Code 给没有真实模型调用的占位消息打的标记，token 恒为 0。
 * 留着会在模型列表里多出一行永远是 0 的噪音，ccusage 同样把它滤掉。
 */
export const SYNTHETIC_MODEL = '<synthetic>'

export interface DayModelCost {
  tool: ToolId
  model: string
  costUsd: number
  estimated: boolean
  tokens: TokenTotals
  totalTokens: number
}

export interface DayCost {
  date: string // 'YYYY-MM-DD'
  costUsd: number
  tokens: TokenTotals
  totalTokens: number
  /** 缓存（写+读）占当天成本的比例，0..1；当天没花钱时为 0 */
  cacheShare: number
  models: DayModelCost[]
}

export interface DailyRollup {
  days: DayCost[] // 日期降序，最近的一天在最前
  totalUsd: number
  totalTokens: number
}

export interface DailySpend {
  date: string // 'YYYY-MM-DD'
  costUsd: number
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/**
 * unix 秒 → 本地时区的 'YYYY-MM-DD'。
 * 必须和 SQL 里的 date(ts,'unixepoch','localtime') 同口径，否则「今天」会和
 * 当天那一行对不上——UTC 早八点之前整个东八区都会错开一天。
 */
export function dateKeyOf(tsSeconds: number): string {
  const d = new Date(tsSeconds * 1000)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** 从 today 往前数 count 天的日期，升序，today 在最后。 */
export function dateKeysBack(today: string, count: number): string[] {
  const [year, month, day] = today.split('-').map(Number)
  const out: string[] = []
  for (let back = count - 1; back >= 0; back--) {
    // 用本地 Date 做日期减法，跨月与夏令时都由它处理
    const at = new Date(year, month - 1, day - back)
    out.push(`${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`)
  }
  return out
}

/**
 * 从 today 往前数 count 天的成本序列，日期升序。
 *
 * 没有花销的那天补 0，不能跳过：只画有数据的天会把「周末两天没干活」
 * 压缩掉，剩下的柱子连成一条假的高位平线。
 */
export function dailyCostSeries(days: DayCost[], today: string, count: number): DailySpend[] {
  const byDate = new Map(days.map((d) => [d.date, d.costUsd]))
  return dateKeysBack(today, count).map((date) => ({ date, costUsd: byDate.get(date) ?? 0 }))
}

export interface WindowTotals {
  totalUsd: number
  totalTokens: number
  /** 窗口内真的有花销的天数——算日均时用它当分母，除以 count 会把没开工的日子摊进去 */
  activeDays: number
}

/**
 * 最近 count 个自然日的合计。
 *
 * 必须和每日成本条走同一批日期：接口给的是滚动 168 小时（会多含最早那半天），
 * 直接用它的 totalUsd，顶部会显示 $878 而下面 7 根柱子只加得出 $739，
 * 同屏两个都叫「7 天」却对不上。
 */
export function recentTotals(days: DayCost[], today: string, count: number): WindowTotals {
  const wanted = new Set(dateKeysBack(today, count))
  const inWindow = days.filter((d) => wanted.has(d.date))
  return {
    totalUsd: inWindow.reduce((s, d) => s + d.costUsd, 0),
    totalTokens: inWindow.reduce((s, d) => s + d.totalTokens, 0),
    activeDays: inWindow.filter((d) => d.costUsd > 0).length,
  }
}

const zeroTokens = (): TokenTotals => ({
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
})

const addTokens = (into: TokenTotals, g: DailyTokenGroupRow): TokenTotals => ({
  inputTokens: into.inputTokens + g.inputTokens,
  cacheWriteTokens: into.cacheWriteTokens + g.cacheWriteTokens,
  cacheReadTokens: into.cacheReadTokens + g.cacheReadTokens,
  outputTokens: into.outputTokens + g.outputTokens,
})

const sumTokens = (t: TokenTotals): number =>
  t.inputTokens + t.cacheWriteTokens + t.cacheReadTokens + t.outputTokens

interface DayAcc {
  costUsd: number
  cacheUsd: number
  tokens: TokenTotals
  models: Map<string, DayModelCost>
}

const emptyDay = (): DayAcc => ({
  costUsd: 0,
  cacheUsd: 0,
  tokens: zeroTokens(),
  models: new Map(),
})

/** 同一天里同名模型跨项目合并成一行——明细页看的是「哪天花了多少」，不下钻项目 */
function mergeModel(acc: DayAcc, g: DailyTokenGroupRow): void {
  const cost = costBreakdown(g)
  const key = `${g.tool}:${g.model}`
  const prev = acc.models.get(key)
  const tokens = addTokens(prev?.tokens ?? zeroTokens(), g)

  acc.models.set(key, {
    tool: g.tool,
    model: g.model,
    costUsd: (prev?.costUsd ?? 0) + cost.totalUsd,
    estimated: (prev?.estimated ?? false) || cost.estimated,
    tokens,
    totalTokens: sumTokens(tokens),
  })

  acc.costUsd += cost.totalUsd
  acc.cacheUsd += cost.cacheWriteUsd + cost.cacheReadUsd
  acc.tokens = addTokens(acc.tokens, g)
}

/** 把「日期 × 工具 × 模型 × 项目」的分组行汇总成按天的消费清单 */
export function rollupDaily(rows: DailyTokenGroupRow[]): DailyRollup {
  const byDate = new Map<string, DayAcc>()

  for (const g of rows) {
    if (g.model === SYNTHETIC_MODEL) continue
    const acc = byDate.get(g.date) ?? emptyDay()
    byDate.set(g.date, acc)
    mergeModel(acc, g)
  }

  const days: DayCost[] = [...byDate.entries()]
    // 只剩 synthetic 的那天会是空壳，整天丢掉而不是留个空行
    .filter(([, acc]) => acc.models.size > 0)
    .map(([date, acc]) => ({
      date,
      costUsd: acc.costUsd,
      tokens: acc.tokens,
      totalTokens: sumTokens(acc.tokens),
      cacheShare: acc.costUsd > 0 ? acc.cacheUsd / acc.costUsd : 0,
      models: [...acc.models.values()].sort((a, b) => b.costUsd - a.costUsd),
    }))
    .sort((a, b) => b.date.localeCompare(a.date))

  return {
    days,
    totalUsd: days.reduce((s, d) => s + d.costUsd, 0),
    totalTokens: days.reduce((s, d) => s + d.totalTokens, 0),
  }
}
