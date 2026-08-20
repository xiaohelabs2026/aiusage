/**
 * recharts 的图表外框配色。全部走 CSS 变量，这样浅色/深色主题切换时
 * 网格线、坐标轴、tooltip 会自动跟着变——SVG 的 stroke/fill 支持 var()。
 * 两个图表组件（TrendCharts / BillingChart）共用这一份，避免各写一套导致风格漂移。
 */
export const CHART_CHROME = {
  grid: 'var(--border)',
  axis: 'var(--muted-foreground)',
  tooltipBg: 'var(--popover)',
  tooltipFg: 'var(--popover-foreground)',
} as const

/** 与工具无关的中性数据色（token 柱、成本柱这类单系列图） */
export const SERIES_BLUE = '#3987e5'

export const chartTooltipProps = {
  contentStyle: {
    background: CHART_CHROME.tooltipBg,
    border: `1px solid ${CHART_CHROME.grid}`,
    borderRadius: 8,
    color: CHART_CHROME.tooltipFg,
  },
  labelStyle: { color: CHART_CHROME.axis },
} as const

export const chartAxisTick = { fill: CHART_CHROME.axis, fontSize: 12 } as const
