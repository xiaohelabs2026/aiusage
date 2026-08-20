import { Activity, CalendarDays, DollarSign, TriangleAlert, type LucideIcon } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { formatTokens, formatUsd } from '@/lib/format'
import { severityOf, SEVERITY_COLOR } from '@/lib/severity'

export interface Summary {
  todayUsd: number
  totalUsd: number
  totalTokens: number
  /** 近 7 天里真的有花销的天数，用来算日均——除以 7 会把没开工的日子算进分母 */
  activeDays: number
  topWindow: { percent: number; label: string } | null
}

function Tile({
  label,
  value,
  sub,
  icon: Icon,
  color,
}: {
  label: string
  value: string
  sub: string
  icon: LucideIcon
  color?: string
}) {
  return (
    <div className="px-5 py-4">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5" />
        {label}
      </div>
      <div
        className="mt-2 text-xl font-semibold tracking-tight tabular-nums"
        style={color ? { color } : undefined}
      >
        {value}
      </div>
      <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{sub}</div>
    </div>
  )
}

/** 今日成本相对「有活动的日子」的均值——高于/低于都说清楚，只报数字看不出正常与否 */
function todaySub(summary: Summary): string {
  if (summary.activeDays === 0) return '今天还没有花销'
  const average = summary.totalUsd / summary.activeDays
  if (summary.todayUsd === 0) return `今天还没开工，日均 ${formatUsd(average)}`
  const ratio = average > 0 ? summary.todayUsd / average : 1
  const trend = ratio >= 1.15 ? '高于' : ratio <= 0.85 ? '低于' : '接近'
  return `${trend}日均 ${formatUsd(average)}`
}

/**
 * 顶部四个概览指标。合并进一张卡、用分隔线切栏——四张独立卡片的边框会让页面看起来很碎。
 *
 * 这里不放「活跃工具 2/3」那种计数：下面就摆着工具卡，数得过来；而分数写法会把
 * 「这台机器没装 Gemini」显示得像是三分之一的系统挂了。首屏最该先回答的是「今天花了多少」。
 */
export default function SummaryTiles({ summary }: { summary: Summary }) {
  const top = summary.topWindow
  return (
    <Card className="grid grid-cols-2 gap-0 divide-border py-0 sm:grid-cols-4 sm:divide-x [&>*:nth-child(-n+2)]:border-b sm:[&>*]:border-b-0">
      <Tile
        label="今日成本"
        value={formatUsd(summary.todayUsd)}
        sub={todaySub(summary)}
        icon={DollarSign}
      />
      <Tile
        label="近 7 天成本"
        value={formatUsd(summary.totalUsd)}
        sub="等价 API 成本"
        icon={CalendarDays}
      />
      <Tile
        label="近 7 天 Token"
        value={formatTokens(summary.totalTokens)}
        sub="输入 + 缓存 + 输出"
        icon={Activity}
      />
      <Tile
        label="最紧张窗口"
        value={top ? `${Math.round(top.percent)}%` : '—'}
        sub={top ? top.label : '全部空闲'}
        icon={TriangleAlert}
        color={top ? SEVERITY_COLOR[severityOf(top.percent)] : undefined}
      />
    </Card>
  )
}
