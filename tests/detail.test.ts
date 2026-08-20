import { describe, expect, it } from 'vitest'
import { dailyCostSeries, dateKeyOf, recentTotals, rollupDaily, SYNTHETIC_MODEL } from '@/lib/detail'
import { costBreakdown } from '@/lib/pricing'
import type { DailyTokenGroupRow } from '@/lib/db'

const row = (over: Partial<DailyTokenGroupRow>): DailyTokenGroupRow => ({
  date: '2026-04-24',
  tool: 'claude',
  model: 'claude-opus-4-8',
  project: 'demo',
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  ...over,
})

describe('costBreakdown', () => {
  it('四类 token 分别计价，合计等于总成本', () => {
    const b = costBreakdown(
      row({ inputTokens: 1_000_000, cacheWriteTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000 }),
    )
    // claude-opus: 输入 $5、缓存写 ×1.25 = $6.25、缓存读 ×0.1 = $0.5、输出 $25
    expect(b.inputUsd).toBeCloseTo(5, 6)
    expect(b.cacheWriteUsd).toBeCloseTo(6.25, 6)
    expect(b.cacheReadUsd).toBeCloseTo(0.5, 6)
    expect(b.outputUsd).toBeCloseTo(25, 6)
    expect(b.totalUsd).toBeCloseTo(36.75, 6)
  })
})

describe('rollupDaily', () => {
  it('四类 token 各按各的费率算，合计对得上', () => {
    // 锁死 opus 费率（每百万：输入 5 / 输出 25 / 缓存写 6.25 / 缓存读 0.5）：
    //   0.20 + 1.50 + 1.875 + 4.00 = 7.575
    // 任何一档被改动，这条都会先失败。口径与 ccusage 对齐。
    const result = rollupDaily([
      row({ inputTokens: 40_000, outputTokens: 60_000, cacheWriteTokens: 300_000, cacheReadTokens: 8_000_000 }),
    ])
    const day = result.days[0]
    expect(day.costUsd).toBeCloseTo(7.575, 3)
    expect(day.totalTokens).toBe(8_400_000)
    // 近 78% 的钱花在缓存上——四类分开算的意义所在
    expect(day.cacheShare).toBeCloseTo(0.776, 3)
  })

  it('按日期降序，最近的一天在最前', () => {
    const result = rollupDaily([
      row({ date: '2026-04-22', outputTokens: 1_000_000 }),
      row({ date: '2026-04-24', outputTokens: 1_000_000 }),
      row({ date: '2026-04-23', outputTokens: 1_000_000 }),
    ])
    expect(result.days.map((d) => d.date)).toEqual(['2026-04-24', '2026-04-23', '2026-04-22'])
  })

  it('同一天同模型跨项目合并成一行，模型按成本降序', () => {
    const result = rollupDaily([
      row({ project: 'a', model: 'claude-opus-4-8', outputTokens: 1_000_000 }), // $25
      row({ project: 'b', model: 'claude-opus-4-8', outputTokens: 1_000_000 }), // $25
      row({ project: 'a', model: 'claude-haiku-4-5', outputTokens: 1_000_000 }), // $5
    ])
    const day = result.days[0]
    expect(day.models).toHaveLength(2)
    expect(day.models.map((m) => m.model)).toEqual(['claude-opus-4-8', 'claude-haiku-4-5'])
    expect(day.models[0].costUsd).toBeCloseTo(50, 6)
    expect(day.costUsd).toBeCloseTo(55, 6)
  })

  it('过滤掉 <synthetic> —— Claude Code 的占位消息，0 token 却会污染模型列表', () => {
    const result = rollupDaily([
      row({ model: SYNTHETIC_MODEL }),
      row({ model: 'claude-opus-4-8', outputTokens: 1_000_000 }),
    ])
    expect(result.days[0].models.map((m) => m.model)).toEqual(['claude-opus-4-8'])
  })

  it('某天只剩 synthetic 时整天都不出现，而不是留一个空行', () => {
    const result = rollupDaily([
      row({ date: '2026-04-23', model: SYNTHETIC_MODEL }),
      row({ date: '2026-04-24', model: 'claude-opus-4-8', outputTokens: 1_000_000 }),
    ])
    expect(result.days.map((d) => d.date)).toEqual(['2026-04-24'])
  })

  it('总计等于各天之和', () => {
    const result = rollupDaily([
      row({ date: '2026-04-23', outputTokens: 1_000_000 }), // $25
      row({ date: '2026-04-24', inputTokens: 1_000_000 }), // $5
    ])
    expect(result.totalUsd).toBeCloseTo(30, 6)
    expect(result.totalTokens).toBe(2_000_000)
  })

  it('空输入不炸，且 cacheShare 不出现除零', () => {
    expect(rollupDaily([])).toEqual({ days: [], totalUsd: 0, totalTokens: 0 })
    const zero = rollupDaily([row({ model: 'claude-opus-4-8' })])
    expect(zero.days[0].cacheShare).toBe(0)
  })

  it('未知模型标记 estimated，方便界面上打问号', () => {
    const result = rollupDaily([row({ model: 'some-unknown-model', outputTokens: 1_000_000 })])
    expect(result.days[0].models[0].estimated).toBe(true)
  })
})

describe('dateKeyOf', () => {
  it('按本地时区切天，和 SQL 的 localtime 一致', () => {
    // 本地时间 2026-05-29 00:30，若误按 UTC 算会掉到 07-27
    const local = new Date(2026, 4, 29, 0, 30, 0)
    expect(dateKeyOf(Math.floor(local.getTime() / 1000))).toBe('2026-05-29')
  })

  it('月份和日期补零', () => {
    const local = new Date(2026, 0, 5, 12, 0, 0)
    expect(dateKeyOf(Math.floor(local.getTime() / 1000))).toBe('2026-01-05')
  })
})

describe('dailyCostSeries', () => {
  const day = (date: string, costUsd: number) =>
    ({ date, costUsd, tokens: { inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, totalTokens: 0, cacheShare: 0, models: [] })

  it('日期升序，最后一项是 today', () => {
    const s = dailyCostSeries([day('2026-05-29', 3)], '2026-05-29', 3)
    expect(s.map((d) => d.date)).toEqual(['2026-05-27', '2026-05-28', '2026-05-29'])
  })

  it('没花销的那天补 0 而不是跳过', () => {
    // 关键用例：跳过空白天会把「周末两天没干活」压没，剩下的柱子连成一条假的高位平线
    const s = dailyCostSeries([day('2026-05-29', 3), day('2026-05-27', 1)], '2026-05-29', 3)
    expect(s).toEqual([
      { date: '2026-05-27', costUsd: 1 },
      { date: '2026-05-28', costUsd: 0 },
      { date: '2026-05-29', costUsd: 3 },
    ])
  })

  it('跨月回看不越界', () => {
    const s = dailyCostSeries([day('2026-03-01', 2)], '2026-03-01', 3)
    expect(s.map((d) => d.date)).toEqual(['2026-02-27', '2026-02-28', '2026-03-01'])
  })

  it('多出来的天不会被算进来', () => {
    const s = dailyCostSeries([day('2026-05-21', 99), day('2026-05-29', 3)], '2026-05-29', 2)
    expect(s.reduce((sum, d) => sum + d.costUsd, 0)).toBe(3)
  })
})

describe('recentTotals', () => {
  const day = (date: string, costUsd: number, totalTokens = 0) => ({
    date,
    costUsd,
    tokens: { inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    totalTokens,
    cacheShare: 0,
    models: [],
  })

  it('只统计窗口内的自然日，滚动窗口多带的那半天不算', () => {
    // 关键用例：接口按 now-7*86400 取数会多返回最早那个半天（这里的 07-22）。
    // 顶部指标若直接用它的合计，就会比下面 7 根柱子的和多出一截，同屏对不上。
    const days = [day('2026-05-23', 140), day('2026-05-29', 114), day('2026-05-30', 108)]
    expect(recentTotals(days, '2026-05-30', 7).totalUsd).toBe(222)
  })

  it('合计与同参数的每日成本条逐日对得上', () => {
    const days = [day('2026-05-23', 140), day('2026-05-29', 114), day('2026-05-30', 108)]
    const series = dailyCostSeries(days, '2026-05-30', 7)
    expect(recentTotals(days, '2026-05-30', 7).totalUsd).toBe(
      series.reduce((s, d) => s + d.costUsd, 0),
    )
  })

  it('activeDays 只数真的有花销的天', () => {
    const days = [day('2026-05-29', 114), day('2026-05-30', 0)]
    expect(recentTotals(days, '2026-05-30', 7).activeDays).toBe(1)
  })

  it('token 合计同样按自然日窗口裁', () => {
    const days = [day('2026-05-23', 1, 999), day('2026-05-30', 1, 42)]
    expect(recentTotals(days, '2026-05-30', 7).totalTokens).toBe(42)
  })
})
