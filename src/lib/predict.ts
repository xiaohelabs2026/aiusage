import type { WindowKind } from '@/lib/types'

export interface Prediction {
  ratePerMinute: number
  depleteAt: number | null
  willDepleteBeforeReset: boolean
}

export interface UsageSample {
  usedPercent: number
  capturedAt: number
}

/** 各配额窗口的实际长度 */
export const WINDOW_SECONDS: Record<WindowKind, number> = {
  '5h': 5 * 3600,
  '7d': 7 * 86400,
}

/**
 * 外推所看的历史长度 = 被预测窗口的 1/10。
 * 5 小时窗口看最近 30 分钟，7 天窗口看最近 16.8 小时。
 *
 * 原来固定看 60 分钟，对 5 小时窗口尚可，对 7 天窗口结构上就不成立——
 * 相当于假设接下来 6 天都保持这一小时的强度、中间不睡觉。实测后果是：
 * 一个已用 4%、6 天后才刷新的周限额上挂着红色的「就会耗尽」警告。
 * 一忙起来就报、一停就撤的警报很快会被无视，真该看的时候也不看了。
 */
const LOOKBACK_FRACTION = 0.1

/**
 * 样本必须真的覆盖 lookback 的这个比例，否则不给预测。
 * 服务刚重启只攒了几分钟数据时，宁可不说，也不要拿一小段去外推整个窗口。
 */
const MIN_COVERAGE = 0.5

const NO_PREDICTION: Prediction = { ratePerMinute: 0, depleteAt: null, willDepleteBeforeReset: false }

/** 预测某个窗口该回看多久的历史 */
export function lookbackSecondsFor(kind: WindowKind): number {
  return WINDOW_SECONDS[kind] * LOOKBACK_FRACTION
}

/**
 * 调用方取快照时该用的起点。
 *
 * 比回看窗口多留一分钟余量：snapshotHistory 的时间过滤是「严格大于」，
 * 正好落在边界上的那条样本会被丢掉，只剩一条就完全预测不出来了。
 * 精确裁剪由 predictDepletion 自己做（它用的是 >=）。
 */
export function historyStartFor(kind: WindowKind, now: number): number {
  return now - lookbackSecondsFor(kind) - 60
}

/** 用一段与窗口长度成比例的历史做线性外推，估算窗口何时耗尽 */
export function predictDepletion(
  history: UsageSample[],
  resetsAt: number | null,
  now: number,
  kind: WindowKind,
): Prediction {
  const lookback = lookbackSecondsFor(kind)
  const recent = history.filter((s) => s.capturedAt >= now - lookback)
  if (recent.length < 2) return NO_PREDICTION

  const first = recent[0]
  const last = recent[recent.length - 1]
  const spanSeconds = last.capturedAt - first.capturedAt
  if (spanSeconds < lookback * MIN_COVERAGE) return NO_PREDICTION

  const ratePerMinute = (last.usedPercent - first.usedPercent) / (spanSeconds / 60)
  if (ratePerMinute <= 0) return { ratePerMinute, depleteAt: null, willDepleteBeforeReset: false }

  const minutesToFull = (100 - last.usedPercent) / ratePerMinute
  const depleteAt = Math.round(now + minutesToFull * 60)
  return {
    ratePerMinute,
    depleteAt,
    willDepleteBeforeReset: resetsAt !== null && depleteAt < resetsAt,
  }
}
