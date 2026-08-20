import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { SERIES_BLUE } from '@/lib/chartTheme'
import type { DailySpend } from '@/lib/detail'
import { formatUsd } from '@/lib/format'

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

/** 'YYYY-MM-DD' → 周几。用本地 Date 构造，避免 new Date('2026-07-28') 被按 UTC 解析。 */
function weekdayOf(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return WEEKDAYS[new Date(year, month - 1, day).getDay()]
}

/**
 * 柱高。零花销的那天留 2% 的底座——完全画没了就分不清「那天没干活」和
 * 「那天的数据没采到」，一条基线能说明这天确实被统计过。
 */
function barPercent(costUsd: number, max: number): number {
  if (costUsd <= 0) return 2
  if (max <= 0) return 2
  return Math.max((costUsd / max) * 100, 6)
}

/**
 * 近几日的每日成本条。首屏原本在工具卡下面空着一大块，而「最近几天花钱的形状」
 * 恰好是配额卡片答不了的问题——单看百分比不知道昨天是不是烧得特别猛。
 */
export default function DailyCostStrip({
  series,
  today,
}: {
  series: DailySpend[]
  /** 服务端算出的本地日期，用来高亮今天这根柱子 */
  today: string
}) {
  const max = series.reduce((m, d) => Math.max(m, d.costUsd), 0)

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">每日成本</CardTitle>
        {/* 合计已经在顶部「近 7 天成本」里（同一批日期，对得上），这里给峰值不重复 */}
        <CardAction className="text-xs text-muted-foreground">
          最近 {series.length} 天，峰值 {formatUsd(max)}
        </CardAction>
      </CardHeader>
      <CardContent>
        <div className="flex h-24 gap-2">
          {series.map((d) => {
            const isToday = d.date === today
            return (
              <div
                key={d.date}
                className="flex min-w-0 flex-1 flex-col gap-1.5"
                title={`${d.date} ${formatUsd(d.costUsd)}`}
              >
                <div className="flex flex-1 flex-col justify-end gap-1">
                  <span className="text-center text-[10px] leading-none tabular-nums text-muted-foreground">
                    {d.costUsd > 0 ? formatUsd(d.costUsd) : ''}
                  </span>
                  <div
                    className="w-full rounded-t-sm"
                    style={{
                      height: `${barPercent(d.costUsd, max)}%`,
                      backgroundColor: isToday
                        ? SERIES_BLUE
                        : `color-mix(in srgb, ${SERIES_BLUE} 38%, transparent)`,
                    }}
                  />
                </div>
                <span
                  className={
                    isToday
                      ? 'text-center text-[10px] leading-none font-medium text-foreground'
                      : 'text-center text-[10px] leading-none text-muted-foreground'
                  }
                >
                  {isToday ? '今天' : weekdayOf(d.date)}
                </span>
              </div>
            )
          })}
        </div>
      </CardContent>
    </Card>
  )
}
