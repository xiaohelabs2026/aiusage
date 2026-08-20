import { describe, expect, it } from 'vitest'
import { monthKeyOf, monthsBetween, rollupBilling } from '@/lib/billing'
import type { MonthlyTokenGroupRow } from '@/lib/db'
import type { Subscription } from '@/lib/types'

// 1M 输出 token 的 opus = $25，用它做等价成本的锚点
const group = (over: Partial<MonthlyTokenGroupRow>): MonthlyTokenGroupRow => ({
  month: '2026-07',
  tool: 'claude',
  model: 'claude-opus-4-8',
  project: 'demo',
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  ...over,
})

const sub = (over: Partial<Subscription>): Subscription => ({
  id: 1,
  tool: 'claude',
  plan: 'Max 5x',
  amount: 100,
  currency: 'USD',
  cycle: 'monthly',
  startedOn: '2026-06',
  endedOn: null,
  ...over,
})

// 本地时间的月中某天，避免时区把月份甩偏
const at = (y: number, m: number, d: number, h = 12): number =>
  Math.floor(new Date(y, m - 1, d, h, 0, 0).getTime() / 1000)

describe('monthsBetween', () => {
  it('跨年连续填充', () => {
    expect(monthsBetween('2025-11', '2026-02')).toEqual([
      '2025-11',
      '2025-12',
      '2026-01',
      '2026-02',
    ])
  })

  it('同月只返回一个', () => {
    expect(monthsBetween('2026-07', '2026-07')).toEqual(['2026-07'])
  })
})

describe('monthKeyOf', () => {
  it('按本地时区取月份', () => {
    expect(monthKeyOf(at(2026, 7, 15))).toBe('2026-07')
  })
})

describe('rollupBilling', () => {
  it('回本倍数 = 等价成本 / 月费，并按工具拆分', () => {
    const r = rollupBilling({
      groups: [
        group({ month: '2026-07', outputTokens: 8_000_000 }), // claude $200
        group({ month: '2026-07', tool: 'codex', model: 'gpt-5.5', outputTokens: 1_000_000 }), // $30
      ],
      subscriptions: [
        sub({ id: 1, tool: 'claude', amount: 100 }),
        sub({ id: 2, tool: 'codex', amount: 20, startedOn: '2026-03' }),
      ],
      firstEventTs: { claude: at(2026, 6, 1), codex: at(2026, 3, 1) },
      now: at(2026, 7, 20),
    })
    const july = r.months.find((m) => m.month === '2026-07')!
    expect(july.spendUsd).toBeCloseTo(120, 6)
    expect(july.equivalentUsd).toBeCloseTo(230, 6)
    expect(july.ratio).toBeCloseTo(230 / 120, 6)
    expect(july.tools.map((t) => t.tool)).toEqual(['claude', 'codex']) // 等价成本降序
    expect(july.tools[0].ratio).toBeCloseTo(2, 6)
    expect(r.current?.month).toBe('2026-07')
  })

  it('改价用生效月区分：旧月取旧价、新月取新价', () => {
    const r = rollupBilling({
      groups: [],
      subscriptions: [
        sub({ id: 1, amount: 100, startedOn: '2026-05', endedOn: '2026-06' }),
        sub({ id: 2, amount: 200, startedOn: '2026-07', endedOn: null }),
      ],
      firstEventTs: {},
      now: at(2026, 7, 20),
    })
    expect(r.months.find((m) => m.month === '2026-06')?.spendUsd).toBe(100)
    expect(r.months.find((m) => m.month === '2026-07')?.spendUsd).toBe(200)
  })

  it('endedOn 之后的月份不再计月费', () => {
    const r = rollupBilling({
      groups: [],
      subscriptions: [sub({ startedOn: '2026-05', endedOn: '2026-05' })],
      firstEventTs: {},
      now: at(2026, 7, 20),
    })
    expect(r.months.find((m) => m.month === '2026-05')?.spendUsd).toBe(100)
    expect(r.months.find((m) => m.month === '2026-06')?.spendUsd).toBe(0)
  })

  it('年付按 /12 摊到每月', () => {
    const r = rollupBilling({
      groups: [],
      subscriptions: [sub({ amount: 1200, cycle: 'yearly', startedOn: '2026-07' })],
      firstEventTs: {},
      now: at(2026, 7, 20),
    })
    expect(r.months.find((m) => m.month === '2026-07')?.spendUsd).toBeCloseTo(100, 6)
  })

  it('同工具同月重叠订阅：取生效月最晚的一条并给出 warning', () => {
    const r = rollupBilling({
      groups: [],
      subscriptions: [
        sub({ id: 1, amount: 100, startedOn: '2026-06', endedOn: null }),
        sub({ id: 2, amount: 200, startedOn: '2026-07', endedOn: null }),
      ],
      firstEventTs: {},
      now: at(2026, 7, 20),
    })
    expect(r.months.find((m) => m.month === '2026-07')?.spendUsd).toBe(200)
    expect(r.warnings).toHaveLength(1)
    expect(r.warnings[0]).toContain('重叠')
  })

  it('partial：当前月为 true，首条事件在月中的那个月为 true，完整历史月为 false', () => {
    const r = rollupBilling({
      groups: [
        group({ month: '2026-06', outputTokens: 1_000_000 }),
        group({ month: '2026-07', outputTokens: 1_000_000 }),
      ],
      subscriptions: [sub({ startedOn: '2026-05' })],
      firstEventTs: { claude: at(2026, 6, 16) }, // 6 月 16 号才开始有数据
      now: at(2026, 7, 20),
    })
    expect(r.months.find((m) => m.month === '2026-05')?.partial).toBe(false)
    expect(r.months.find((m) => m.month === '2026-06')?.partial).toBe(true)
    expect(r.months.find((m) => m.month === '2026-07')?.partial).toBe(true)
  })

  // 这几条考的是 idle 机制本身，例子必须用「用量可测」的工具。
  // 拿 Gemini 举例已经不成立了：它压根不提供 token，走的是 unmeasurable 分支。
  it('付费但零消耗的工具被标记为闲置', () => {
    const r = rollupBilling({
      groups: [],
      subscriptions: [sub({ tool: 'codex', amount: 20, startedOn: '2026-07' })],
      firstEventTs: {},
      now: at(2026, 7, 20),
    })
    const codex = r.months.find((m) => m.month === '2026-07')?.tools[0]
    expect(codex?.idle).toBe(true)
    expect(codex?.ratio).toBe(0)
  })

  it('当前月已过不足 1 天时，零消耗不判定为闲置', () => {
    const r = rollupBilling({
      groups: [],
      subscriptions: [sub({ tool: 'codex', amount: 20, startedOn: '2026-07' })],
      firstEventTs: {},
      now: at(2026, 7, 1, 6), // 只过了 0.25 天
    })
    const codex = r.months.find((m) => m.month === '2026-07')?.tools[0]
    expect(codex?.idle).toBe(false)
  })

  it('当前月已过 20 天，零消耗判定为闲置', () => {
    const r = rollupBilling({
      groups: [],
      subscriptions: [sub({ tool: 'codex', amount: 20, startedOn: '2026-07' })],
      firstEventTs: {},
      now: at(2026, 7, 20),
    })
    const codex = r.months.find((m) => m.month === '2026-07')?.tools[0]
    expect(codex?.idle).toBe(true)
  })

  it('历史月零消耗且有订阅，仍判定为闲置（不受当前月新规则影响）', () => {
    const r = rollupBilling({
      groups: [],
      subscriptions: [sub({ tool: 'codex', amount: 20, startedOn: '2026-06', endedOn: '2026-06' })],
      firstEventTs: {},
      now: at(2026, 7, 20),
    })
    const codex = r.months.find((m) => m.month === '2026-06')?.tools[0]
    expect(codex?.idle).toBe(true)
  })

  it('没有订阅的月份 ratio 为 null', () => {
    const r = rollupBilling({
      groups: [group({ month: '2026-07', outputTokens: 1_000_000 })],
      subscriptions: [],
      firstEventTs: { claude: at(2026, 7, 1) },
      now: at(2026, 7, 20),
    })
    const july = r.months.find((m) => m.month === '2026-07')!
    expect(july.spendUsd).toBe(0)
    expect(july.ratio).toBeNull()
    expect(july.tools[0].ratio).toBeNull()
    expect(july.tools[0].idle).toBe(false)
  })

  it('当前月按日均外推到月末；月初不足半天不给预估', () => {
    const half = rollupBilling({
      groups: [group({ month: '2026-07', outputTokens: 1_000_000 })], // $25
      subscriptions: [sub({ amount: 100, startedOn: '2026-07' })],
      firstEventTs: { claude: at(2026, 7, 1) },
      now: at(2026, 7, 16, 0), // 已过 15 天，7 月共 31 天
    })
    const july = half.months.find((m) => m.month === '2026-07')!
    expect(july.projectedUsd).toBeCloseTo((25 / 15) * 31, 4)
    expect(july.projectedRatio).toBeCloseTo(((25 / 15) * 31) / 100, 4)

    const dayOne = rollupBilling({
      groups: [group({ month: '2026-07', outputTokens: 1_000_000 })],
      subscriptions: [sub({ amount: 100, startedOn: '2026-07' })],
      firstEventTs: { claude: at(2026, 7, 1) },
      now: at(2026, 7, 1, 6), // 只过了 0.25 天
    })
    expect(dayOne.months.find((m) => m.month === '2026-07')?.projectedUsd).toBeNull()
    expect(dayOne.months.find((m) => m.month === '2026-07')?.projectedRatio).toBeNull()
  })

  it('历史月不给预估', () => {
    const r = rollupBilling({
      groups: [group({ month: '2026-06', outputTokens: 1_000_000 })],
      subscriptions: [sub({ startedOn: '2026-06' })],
      firstEventTs: { claude: at(2026, 6, 1) },
      now: at(2026, 7, 20),
    })
    expect(r.months.find((m) => m.month === '2026-06')?.projectedUsd).toBeNull()
  })

  it('中间没消耗的月份仍出现在序列里，且月份连续升序', () => {
    const r = rollupBilling({
      groups: [group({ month: '2026-05', outputTokens: 1_000_000 })],
      subscriptions: [sub({ startedOn: '2026-05' })],
      firstEventTs: { claude: at(2026, 5, 1) },
      now: at(2026, 7, 20),
    })
    expect(r.months.map((m) => m.month)).toEqual(['2026-05', '2026-06', '2026-07'])
  })

  it('既无订阅也无消耗的工具不出现在该月明细里', () => {
    const r = rollupBilling({
      groups: [group({ month: '2026-07', outputTokens: 1_000_000 })],
      subscriptions: [sub({ tool: 'claude', startedOn: '2026-07' })],
      firstEventTs: { claude: at(2026, 7, 1) },
      now: at(2026, 7, 20),
    })
    expect(r.months.find((m) => m.month === '2026-07')?.tools.map((t) => t.tool)).toEqual(['claude'])
  })

  it('结束月早于生效月的订阅产生告警，且该工具在所有月份的支出为 0', () => {
    const r = rollupBilling({
      groups: [],
      subscriptions: [sub({ tool: 'claude', amount: 100, startedOn: '2026-07', endedOn: '2026-05' })],
      firstEventTs: {},
      now: at(2026, 7, 20),
    })
    expect(r.warnings.some((w) => w.includes('早于'))).toBe(true)
    for (const m of r.months) {
      const claude = m.tools.find((t) => t.tool === 'claude')
      expect(claude?.spendUsd ?? 0).toBe(0)
    }
  })

  it('正常订阅（结束月不早于生效月）不产生「早于」告警', () => {
    const r = rollupBilling({
      groups: [],
      subscriptions: [sub({ tool: 'claude', amount: 100, startedOn: '2026-05', endedOn: '2026-06' })],
      firstEventTs: {},
      now: at(2026, 7, 20),
    })
    expect(r.warnings.some((w) => w.includes('早于'))).toBe(false)
  })

  it('全空输入只返回当前月且不崩', () => {
    const r = rollupBilling({ groups: [], subscriptions: [], firstEventTs: {}, now: at(2026, 7, 20) })
    expect(r.months).toHaveLength(1)
    expect(r.months[0].month).toBe('2026-07')
    expect(r.months[0].tools).toEqual([])
    expect(r.months[0].ratio).toBeNull()
    expect(r.warnings).toEqual([])
  })
})

describe('数据不可用 vs 闲置', () => {
  // 「付了钱没用」和「那段时间的数据不可信/没采集」是两件事，
  // 都渲染成「回本 0.0x + 闲置」会让人以为订阅白花了。
  // 判据是该工具第一条可信数据所在的月份（firstEventTs 在 db 层已按可信起始日过滤）。
  const noUsageSince626 = {
    groups: [] as MonthlyTokenGroupRow[],
    subscriptions: [sub({ startedOn: '2026-03', endedOn: null })],
    firstEventTs: { claude: at(2026, 6, 26) },
    now: at(2026, 7, 29),
  }

  it('早于首条可信数据的月份标记 noData，且不报闲置、回本显示为空', () => {
    const r = rollupBilling(noUsageSince626)
    const april = r.months.find((m) => m.month === '2026-04')!
    const claude = april.tools.find((t) => t.tool === 'claude')!
    expect(claude.noData).toBe(true)
    expect(claude.idle).toBe(false) // 不能说人家闲置——我们根本不知道
    expect(claude.ratio).toBeNull() // 不是 0.0x
    expect(april.noData).toBe(true)
    expect(april.ratio).toBeNull()
  })

  it('有可信数据的月份里，付了钱确实没用才算闲置', () => {
    const r = rollupBilling({
      groups: [],
      subscriptions: [sub({ startedOn: '2026-03', endedOn: null })],
      firstEventTs: { claude: at(2026, 6, 26) },
      now: at(2026, 7, 29),
    })
    const july = r.months.find((m) => m.month === '2026-07')!
    const claude = july.tools.find((t) => t.tool === 'claude')!
    expect(claude.noData).toBe(false)
    expect(claude.idle).toBe(true)
  })

  it('有消耗的月份不会被误标 noData', () => {
    const r = rollupBilling({
      groups: [group({ month: '2026-07', outputTokens: 1_000_000 })],
      subscriptions: [sub({ startedOn: '2026-03', endedOn: null })],
      firstEventTs: { claude: at(2026, 6, 26) },
      now: at(2026, 7, 29),
    })
    const july = r.months.find((m) => m.month === '2026-07')!
    expect(july.tools.find((t) => t.tool === 'claude')!.noData).toBe(false)
    expect(july.ratio).toBeCloseTo(0.25, 6) // $25 / $100
  })

  it('用量不可折算的工具绝不能被判成「闲置白烧」', () => {
    // Gemini 不提供 token，等价成本恒为 0。原来这里直接推出「订阅白花了」，
    // 页面写成「$24.00/月在白烧」——而它一直在用，代码改动就是证据。
    // 这是一句关于钱的假话，必须和真正的闲置分开。
    const r = rollupBilling({
      groups: [],
      subscriptions: [sub({ tool: 'gemini', amount: 24, startedOn: '2026-06', endedOn: null })],
      firstEventTs: {},
      codeLines: [{ month: '2026-06', tool: 'gemini', added: 1654 }],
      now: at(2026, 7, 29),
    })
    const gemini = r.months.find((m) => m.month === '2026-06')!.tools.find((t) => t.tool === 'gemini')!
    expect(gemini.idle).toBe(false)
    expect(gemini.unmeasurable).toBe(true)
    // 0.0× 同样是断言，不能显示——无从得知不等于没回本
    expect(gemini.ratio).toBeNull()
    expect(gemini.linesAdded).toBe(1654)
  })

  it('不可折算的月费不进回本倍数的分母', () => {
    // 分母含它、分子不含，倍数会被无声压低。实测 Gemini 的 24/月
    // 一直在压着每个月的数字。
    const r = rollupBilling({
      groups: [
        { month: '2026-06', tool: 'codex', model: 'gpt-5.5', project: 'p',
          inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
      ],
      subscriptions: [
        sub({ tool: 'codex', amount: 20, startedOn: '2026-06' }),
        sub({ tool: 'gemini', amount: 24, startedOn: '2026-06' }),
      ],
      firstEventTs: {},
      now: at(2026, 7, 29),
    })
    const june = r.months.find((m) => m.month === '2026-06')!
    // 总支出仍然含 Gemini——钱是真花了
    expect(june.spendUsd).toBeCloseTo(44, 6)
    expect(june.unmeasurableSpendUsd).toBeCloseTo(24, 6)
    // 但分母只有可测的那 20
    expect(june.ratio).toBeCloseTo(june.equivalentUsd / 20, 6)
  })

  it('用量可测的工具零事件时算闲置，不算 noData', () => {
    // firstEventTs 缺项 = 采集器一直在跑但这个工具零事件，
    // 对「用量可测」的工具，「订阅白花了」是成立的结论。
    const r = rollupBilling({
      groups: [],
      subscriptions: [sub({ tool: 'codex', startedOn: '2026-06', endedOn: null })],
      firstEventTs: {},
      now: at(2026, 7, 29),
    })
    const june = r.months.find((m) => m.month === '2026-06')!
    const codex = june.tools.find((t) => t.tool === 'codex')!
    expect(codex.noData).toBe(false)
    expect(codex.idle).toBe(true)
  })
})

describe('月级 noData：混合已知与未知时不给回本率', () => {
  it('claude 用量未知 + codex 已知，月级回本率必须为空而不是一个偏低的数', () => {
    // 真实场景：2026-04 claude 月费 $96 进了分母、用量未知，codex $24 已知且为 0。
    // 若按「全部工具都未知才算未知」，这个月会显示 0.0×，读起来像「$120 全白花」。
    const r = rollupBilling({
      groups: [group({ month: '2026-04', tool: 'codex', model: 'gpt-5.5', outputTokens: 0 })],
      subscriptions: [
        sub({ id: 1, tool: 'claude', amount: 96, startedOn: '2026-03', endedOn: null }),
        sub({ id: 2, tool: 'codex', amount: 24, startedOn: '2026-03', endedOn: null }),
      ],
      firstEventTs: { claude: at(2026, 6, 26), codex: at(2026, 3, 1) },
      now: at(2026, 7, 29),
    })
    const april = r.months.find((m) => m.month === '2026-04')!
    expect(april.tools.find((t) => t.tool === 'claude')!.noData).toBe(true)
    expect(april.tools.find((t) => t.tool === 'codex')!.noData).toBe(false)
    expect(april.noData).toBe(true)
    expect(april.ratio).toBeNull()
  })

  it('所有付费工具都有可信数据时，月级回本率照常给数字', () => {
    const r = rollupBilling({
      groups: [group({ month: '2026-07', tool: 'claude', outputTokens: 1_000_000 })], // $25
      subscriptions: [sub({ tool: 'claude', amount: 100, startedOn: '2026-06', endedOn: null })],
      firstEventTs: { claude: at(2026, 6, 26) },
      now: at(2026, 7, 29),
    })
    const july = r.months.find((m) => m.month === '2026-07')!
    expect(july.noData).toBe(false)
    expect(july.ratio).toBeCloseTo(0.25, 6)
  })
})
