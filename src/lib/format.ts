/**
 * 时长的人话表达："24 分钟" / "1 小时 59 分" / "6 天 16 小时"。
 *
 * 全站共用一个：以前刷新时间走一套格式（"6 天后刷新"）、耗尽预警走另一套
 * （裸分钟数），结果同一张卡片里并排出现「6 天后刷新」和「4586 分钟」，
 * 没人能一眼把 4586 分钟读成 3 天。
 */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return '不到 1 分钟'
  if (s < 3600) return `${Math.floor(s / 60)} 分钟`
  if (s < 86400) {
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`
  }
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  return h === 0 ? `${d} 天` : `${d} 天 ${h} 小时`
}

/**
 * 相对时间："刚刚" / "3 小时前" / "5 天前"。
 * 用于时间戳类展示——只显示 "14:15:33" 会让 5 天前生成的内容看着像刚生成的。
 */
export function formatRelativeTime(tsSeconds: number, nowSeconds: number): string {
  const diff = nowSeconds - tsSeconds
  if (diff < 60) return '刚刚'
  return `${formatDuration(diff)}前`
}

/** 大数字缩写：1_230_000_000 → "1.2B"。 */
export function formatTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return String(Math.round(n))
}

/**
 * 代码行数：一万以下给准确值（带千分位），再大才缩写。
 *
 * 不复用 formatTokens：token 是天文数字，缩写成 "1.2M" 没人在意零头；
 * 行数是能对着 git diff 数出来的东西，把 6999 显示成 "7.0K" 会让人以为对不上。
 */
export function formatLines(n: number): string {
  if (n < 10_000) return n.toLocaleString('en-US')
  if (n < 1e6) return `${(n / 1000).toFixed(1)}K`
  return `${(n / 1e6).toFixed(1)}M`
}

/** 美元金额：小额保留 2 位，大额缩写。 */
export function formatUsd(n: number): string {
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}K`
  return `$${n.toFixed(2)}`
}

/**
 * 不缩写的美元金额，小额自动加精度：$12.34 / $0.123 / $0.0045。
 * 明细表要能看出「这一行到底是几分钱还是零」，缩写成 $0.00 会丢信息。
 */
export function formatUsdPrecise(n: number): string {
  if (n >= 1) return `$${n.toFixed(2)}`
  if (n >= 0.01) return `$${n.toFixed(3)}`
  return `$${n.toFixed(4)}`
}
