import { describe, expect, it } from 'vitest'
import { eventCostUsd, rateForModel } from '@/lib/pricing'
import type { TokenGroupRow } from '@/lib/db'

const group = (over: Partial<TokenGroupRow>): TokenGroupRow => ({
  tool: 'claude',
  model: 'claude-fable-5',
  project: 'demo',
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  ...over,
})

describe('rateForModel', () => {
  it('按模型名前缀匹配费率', () => {
    expect(rateForModel('claude-fable-5').inputPerM).toBe(10)
    expect(rateForModel('claude-opus-4-8').inputPerM).toBe(5)
    expect(rateForModel('claude-haiku-4-5').outputPerM).toBe(5)
    expect(rateForModel('gpt-5.5').outputPerM).toBe(30)
  })

  it('未知模型回退到默认费率并标记', () => {
    const r = rateForModel('some-unknown-model')
    expect(r.estimated).toBe(true)
    expect(r.inputPerM).toBeGreaterThan(0)
  })
})

describe('eventCostUsd', () => {
  it('Claude：缓存读取按 0.1x、缓存写入按 1.25x 输入价计费', () => {
    // fable-5 输入 $10/M：1M 常规输入=$10，1M 缓存写入=$12.5，1M 缓存读取=$1，1M 输出=$50
    const cost = eventCostUsd(
      group({
        model: 'claude-fable-5',
        inputTokens: 1_000_000,
        cacheWriteTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    )
    expect(cost).toBeCloseTo(10 + 12.5 + 1 + 50, 6)
  })

  it('缓存读取远比常规输入便宜——避免把缓存当常规输入高估', () => {
    const cheap = eventCostUsd(group({ model: 'claude-fable-5', cacheReadTokens: 10_000_000 }))
    const expensive = eventCostUsd(group({ model: 'claude-fable-5', inputTokens: 10_000_000 }))
    expect(cheap).toBeCloseTo(10, 6) // 10M * $10 * 0.1 / 1M
    expect(expensive).toBeCloseTo(100, 6)
  })

  it('Codex/GPT：缓存读取按 $0.5/M，无缓存写入', () => {
    const cost = eventCostUsd(
      group({
        tool: 'codex',
        model: 'gpt-5.5',
        inputTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    )
    expect(cost).toBeCloseTo(5 + 0.5 + 30, 6)
  })
})
