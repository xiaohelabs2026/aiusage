import { describe, expect, it } from 'vitest'
import { lookbackSecondsFor, predictDepletion } from '@/lib/predict'

const NOW = 1_784_000_000

describe('lookbackSecondsFor', () => {
  it('回看窗口取被预测窗口的 1/10', () => {
    expect(lookbackSecondsFor('5h')).toBe(1800) // 30 分钟
    expect(lookbackSecondsFor('7d')).toBe(60480) // 16.8 小时
  })
})

describe('predictDepletion · 5 小时窗口', () => {
  it('匀速消耗时算出正确的耗尽时间', () => {
    // 30 分钟内从 40% 涨到 55%：0.5%/分钟 → 剩 45% 需 90 分钟
    const history = [
      { usedPercent: 40, capturedAt: NOW - 1800 },
      { usedPercent: 47.5, capturedAt: NOW - 900 },
      { usedPercent: 55, capturedAt: NOW },
    ]
    const p = predictDepletion(history, NOW + 7200, NOW, '5h')
    expect(p.ratePerMinute).toBeCloseTo(0.5)
    expect(p.depleteAt).toBe(NOW + 90 * 60)
    expect(p.willDepleteBeforeReset).toBe(true)
  })

  it('刷新早于耗尽 → 不报会耗尽', () => {
    // 30 分钟涨 3% = 0.1%/分钟 → 还需 840 分钟，但 10 分钟后就刷新
    const history = [
      { usedPercent: 13, capturedAt: NOW - 1800 },
      { usedPercent: 16, capturedAt: NOW },
    ]
    const p = predictDepletion(history, NOW + 600, NOW, '5h')
    expect(p.willDepleteBeforeReset).toBe(false)
    expect(p.depleteAt).toBeGreaterThan(NOW + 600)
  })

  it('无消耗（rate ≤ 0）不给耗尽时间', () => {
    const history = [
      { usedPercent: 50, capturedAt: NOW - 1800 },
      { usedPercent: 50, capturedAt: NOW },
    ]
    const p = predictDepletion(history, NOW + 3600, NOW, '5h')
    expect(p.ratePerMinute).toBe(0)
    expect(p.depleteAt).toBeNull()
  })

  it('样本不足两个时不预测', () => {
    const p = predictDepletion([{ usedPercent: 50, capturedAt: NOW }], NOW + 3600, NOW, '5h')
    expect(p.depleteAt).toBeNull()
  })

  it('超出回看范围的旧样本被忽略', () => {
    // 3 小时前那条在 30 分钟的回看范围外，剩 1 条 → 无法预测
    const history = [
      { usedPercent: 5, capturedAt: NOW - 10800 },
      { usedPercent: 50, capturedAt: NOW },
    ]
    expect(predictDepletion(history, NOW + 3600, NOW, '5h').depleteAt).toBeNull()
  })

  it('resetsAt 为 null 时不判断耗尽先后', () => {
    const history = [
      { usedPercent: 40, capturedAt: NOW - 1800 },
      { usedPercent: 55, capturedAt: NOW },
    ]
    const p = predictDepletion(history, null, NOW, '5h')
    expect(p.depleteAt).not.toBeNull()
    expect(p.willDepleteBeforeReset).toBe(false)
  })
})

describe('predictDepletion · 7 天窗口', () => {
  it('一小时的高强度不再外推成「6 天后耗尽」——线上误报的那个场景', () => {
    // 真实数据：周限额已用 4%、160 小时后刷新，其间只有最近一小时在干活。
    // 旧实现固定看 60 分钟，算出 0.019%/分钟，报「刷新前 4586 分钟就会耗尽」。
    // 现在回看 16.8 小时，样本覆盖不足 8.4 小时 → 直接不给预测。
    const history = [
      { usedPercent: 3, capturedAt: NOW - 3600 },
      { usedPercent: 4, capturedAt: NOW },
    ]
    const p = predictDepletion(history, NOW + 160 * 3600, NOW, '7d')
    expect(p.depleteAt).toBeNull()
    expect(p.willDepleteBeforeReset).toBe(false)
  })

  it('样本覆盖够长时，同样的低速率也算不出会耗尽', () => {
    // 16.8 小时涨 1% → 剩 96% 要 1613 小时，远超 160 小时后的刷新
    const history = [
      { usedPercent: 3, capturedAt: NOW - 60480 },
      { usedPercent: 4, capturedAt: NOW },
    ]
    const p = predictDepletion(history, NOW + 160 * 3600, NOW, '7d')
    expect(p.depleteAt).not.toBeNull()
    expect(p.willDepleteBeforeReset).toBe(false)
  })

  it('持续高强度且覆盖够长时，该报警还是要报', () => {
    // 16.8 小时从 20% 涨到 80%：3.57%/小时 → 剩 20% 约 5.6 小时，24 小时后才刷新
    const history = [
      { usedPercent: 20, capturedAt: NOW - 60480 },
      { usedPercent: 80, capturedAt: NOW },
    ]
    const p = predictDepletion(history, NOW + 24 * 3600, NOW, '7d')
    expect(p.willDepleteBeforeReset).toBe(true)
  })

  it('刚重启只有几分钟数据时不预测', () => {
    const history = [
      { usedPercent: 10, capturedAt: NOW - 300 },
      { usedPercent: 40, capturedAt: NOW },
    ]
    expect(predictDepletion(history, NOW + 24 * 3600, NOW, '7d').depleteAt).toBeNull()
  })
})
