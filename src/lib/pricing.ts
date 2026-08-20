import type { TokenGroupRow } from '@/lib/db'

/**
 * 各模型「等价 API 成本」费率（美元 / 100 万 token）。
 * 由于 Claude Code / Codex 是订阅制，真实边际成本为 0；此处按官方按量付费费率
 * 折算，用于衡量各项目「价值/额度消耗」。
 *
 * - Claude：缓存写入 = 输入价 × 1.25，缓存读取 = 输入价 × 0.1（官方 prompt caching 倍率）
 * - OpenAI/GPT：无缓存写入计费，缓存读取有独立单价（cachedInputPerM）
 * 数据来源见 README。费率随官方调整需在此更新。
 */
export interface ModelRate {
  inputPerM: number
  outputPerM: number
  cacheWritePerM: number
  cacheReadPerM: number
  estimated?: boolean // 未匹配到已知模型时的兜底费率
}

const claudeRate = (inputPerM: number, outputPerM: number): ModelRate => ({
  inputPerM,
  outputPerM,
  cacheWritePerM: inputPerM * 1.25,
  cacheReadPerM: inputPerM * 0.1,
})

const openaiRate = (
  inputPerM: number,
  cachedInputPerM: number,
  outputPerM: number,
): ModelRate => ({
  inputPerM,
  outputPerM,
  cacheWritePerM: 0,
  cacheReadPerM: cachedInputPerM,
})

/** 前缀匹配规则，顺序从具体到通用 */
const RATE_RULES: { match: (model: string) => boolean; rate: ModelRate }[] = [
  { match: (m) => m.startsWith('claude-fable') || m.startsWith('claude-mythos'), rate: claudeRate(10, 50) },
  { match: (m) => m.startsWith('claude-opus'), rate: claudeRate(5, 25) },
  { match: (m) => m.startsWith('claude-sonnet'), rate: claudeRate(3, 15) },
  { match: (m) => m.startsWith('claude-haiku'), rate: claudeRate(1, 5) },
  { match: (m) => m.startsWith('gpt-5') || m.startsWith('gpt-4') || m.startsWith('o'), rate: openaiRate(5, 0.5, 30) },
]

const DEFAULT_RATE: ModelRate = { ...claudeRate(5, 25), estimated: true }

export function rateForModel(model: string): ModelRate {
  const rule = RATE_RULES.find((r) => r.match(model))
  return rule ? rule.rate : DEFAULT_RATE
}

export interface CostBreakdown {
  inputUsd: number
  cacheWriteUsd: number
  cacheReadUsd: number
  outputUsd: number
  totalUsd: number
  estimated: boolean
}

/**
 * 按四类 token 分别计价。
 * 拆开是有意义的：缓存读单价只有输入的 1/10，但量常常大两三个数量级——
 * 只看 token 总数会严重误判钱到底花在哪一类上。
 */
export function costBreakdown(group: TokenGroupRow): CostBreakdown {
  const rate = rateForModel(group.model)
  const inputUsd = (group.inputTokens * rate.inputPerM) / 1_000_000
  const cacheWriteUsd = (group.cacheWriteTokens * rate.cacheWritePerM) / 1_000_000
  const cacheReadUsd = (group.cacheReadTokens * rate.cacheReadPerM) / 1_000_000
  const outputUsd = (group.outputTokens * rate.outputPerM) / 1_000_000
  return {
    inputUsd,
    cacheWriteUsd,
    cacheReadUsd,
    outputUsd,
    totalUsd: inputUsd + cacheWriteUsd + cacheReadUsd + outputUsd,
    estimated: rate.estimated === true,
  }
}

export function eventCostUsd(group: TokenGroupRow): number {
  return costBreakdown(group).totalUsd
}
