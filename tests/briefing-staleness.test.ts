import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BRIEFING_MAX_AGE_SECONDS, briefingStaleness } from '@/lib/briefing'

// 口径作废这条规则默认关闭（它描述的是某台机器上发生过的成本口径变更），
// 用例各自开启，用完还原。
const ENV = 'AIUSAGE_COST_CALIBRATION_AT'
const original = process.env[ENV]
const CALIBRATED_ISO = '2026-05-30T10:00:00Z'
const CALIBRATED_AT = Math.floor(new Date(CALIBRATED_ISO).getTime() / 1000)

beforeEach(() => {
  delete process.env[ENV]
})
afterEach(() => {
  if (original === undefined) delete process.env[ENV]
  else process.env[ENV] = original
})

// 口径修正之后的时间基准，避免开启该规则的用例被它先拦下
const AFTER = CALIBRATED_AT + 86400

describe('briefingStaleness', () => {
  it('新鲜的简报不算过期', () => {
    expect(briefingStaleness(AFTER, AFTER + 3600)).toEqual({ stale: false })
  })

  it('超过最大岁数按 age 作废', () => {
    const now = AFTER + BRIEFING_MAX_AGE_SECONDS + 60
    expect(briefingStaleness(AFTER, now)).toEqual({ stale: true, reason: 'age' })
  })

  it('恰好卡在阈值上不算过期', () => {
    expect(briefingStaleness(AFTER, AFTER + BRIEFING_MAX_AGE_SECONDS)).toEqual({ stale: false })
  })

  it('未配置口径时刻时，再老的简报也只按岁数判断，不会被误判成口径问题', () => {
    // 回归点：默认值曾经写死成某台机器的修正时刻，别人 clone 下来后
    // 早于那一刻的简报会被无端标成「口径已变」，而他们根本没发生过这回事
    const ancient = CALIBRATED_AT - 10 * 86400
    expect(briefingStaleness(ancient, ancient + 60)).toEqual({ stale: false })
  })

  it('口径修正之前生成的一律作废，哪怕它才几分钟大', () => {
    process.env[ENV] = CALIBRATED_ISO
    // 关键用例：只看新鲜度会放过这种——数字按旧口径算的，
    // 结论（"某项目占用最多"、"建议改用 X"）建立在错数字上。
    const justBefore = CALIBRATED_AT - 60
    expect(briefingStaleness(justBefore, justBefore + 300)).toEqual({
      stale: true,
      reason: 'calibration',
    })
  })

  it('口径原因优先于岁数原因——提示语要说清是哪种问题', () => {
    process.env[ENV] = CALIBRATED_ISO
    const old = CALIBRATED_AT - 10 * 86400
    expect(briefingStaleness(old, AFTER)).toEqual({ stale: true, reason: 'calibration' })
  })

  it('口径时刻填了乱码按未配置处理，不会把所有简报一刀切作废', () => {
    process.env[ENV] = 'not-a-time'
    expect(briefingStaleness(AFTER, AFTER + 60)).toEqual({ stale: false })
  })
})
