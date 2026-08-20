import { Zap } from 'lucide-react'
import UsageBar from '@/components/UsageBar'
import { formatDuration } from '@/lib/format'
import { severityOf, SEVERITY_COLOR } from '@/lib/severity'
import type { Prediction } from '@/lib/predict'
import type { WindowKind } from '@/lib/types'

const WINDOW_LABELS: Record<WindowKind, string> = {
  '5h': '5 小时窗口',
  '7d': '周限额',
}

/** 把"距刷新还有多少秒"格式化成简短中文。 */
function resetText(resetsAt: number | null, now: number): string {
  if (resetsAt === null) return ''
  const d = resetsAt - now
  if (d <= 0) return '即将刷新'
  return `${formatDuration(d)}后刷新`
}

/**
 * 按当前速度是否会在刷新前耗尽——耗尽前的红字警告。
 *
 * 说的是「还有多久耗尽」而不是原来的「比刷新早多少」：后者要你自己拿刷新时间
 * 做减法才知道紧不紧急，而且原来固定用分钟，出现过「刷新前 4586 分钟就会耗尽」
 * 这种没人读得懂的句子。
 */
export function depletionWarning(
  prediction: Prediction | undefined,
  resetsAt: number | null,
  now: number,
): string | null {
  if (!prediction || prediction.ratePerMinute <= 0 || prediction.depleteAt === null) return null
  if (!prediction.willDepleteBeforeReset || resetsAt === null) return null
  return `按当前速度，约 ${formatDuration(prediction.depleteAt - now)}后耗尽`
}

export interface WindowBarProps {
  kind: WindowKind
  usedPercent: number
  resetsAt: number | null
  prediction?: Prediction
  now: number
  /** 告急卡片里已单独展示预警条，这里就不再重复一遍 */
  hideWarning?: boolean
}

export default function WindowBar({
  kind,
  usedPercent,
  resetsAt,
  prediction,
  now,
  hideWarning,
}: WindowBarProps) {
  const pct = Math.min(100, Math.max(0, usedPercent))
  const warning = hideWarning ? null : depletionWarning(prediction, resetsAt, now)

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between text-xs">
        <span className="text-muted-foreground">{WINDOW_LABELS[kind]}</span>
        <span
          className="font-medium tabular-nums"
          style={{ color: SEVERITY_COLOR[severityOf(pct)] }}
        >
          {Math.round(pct)}%
        </span>
      </div>
      <UsageBar percent={pct} />
      <div className="flex items-baseline justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="tabular-nums">{resetText(resetsAt, now)}</span>
        {warning && (
          <span className="flex items-center gap-1 text-danger">
            <Zap className="size-3" />
            {warning}
          </span>
        )}
      </div>
    </div>
  )
}
