import { describe, expect, it } from 'vitest'
import { rollupCosts } from '@/lib/costs'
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

describe('rollupCosts', () => {
  it('按项目汇总成本，明细按模型拆分并各自降序', () => {
    const result = rollupCosts([
      group({ project: 'alpha', model: 'claude-fable-5', outputTokens: 1_000_000 }), // $50
      group({ project: 'alpha', model: 'claude-haiku-4-5', outputTokens: 1_000_000 }), // $5
      group({ project: 'beta', model: 'claude-opus-4-8', outputTokens: 1_000_000 }), // $25
    ])

    expect(result.totalUsd).toBeCloseTo(80, 6)
    expect(result.projects.map((p) => p.project)).toEqual(['alpha', 'beta']) // 项目按成本降序
    const alpha = result.projects[0]
    expect(alpha.costUsd).toBeCloseTo(55, 6)
    expect(alpha.models.map((m) => m.model)).toEqual(['claude-fable-5', 'claude-haiku-4-5'])
    expect(alpha.models[0].costUsd).toBeCloseTo(50, 6)
    expect(alpha.tokens.outputTokens).toBe(2_000_000)
  })

  it('同项目同模型跨 tool 分行也会合并到模型明细', () => {
    const result = rollupCosts([
      group({ project: 'x', model: 'gpt-5.5', tool: 'codex', outputTokens: 1_000_000 }),
      group({ project: 'x', model: 'gpt-5.5', tool: 'codex', outputTokens: 1_000_000 }),
    ])
    expect(result.projects[0].models).toHaveLength(1)
    expect(result.projects[0].models[0].costUsd).toBeCloseTo(60, 6)
  })

  it('空输入返回零', () => {
    const result = rollupCosts([])
    expect(result.totalUsd).toBe(0)
    expect(result.projects).toEqual([])
  })
})
