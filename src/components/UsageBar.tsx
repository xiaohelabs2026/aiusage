import { Progress } from '@/components/ui/progress'
import { severityOf, SEVERITY_COLOR } from '@/lib/severity'

/**
 * 按健康度着色的额度进度条。
 * shadcn 的 Progress 指示条固定用 bg-primary，这里在根节点就地覆盖 --primary，
 * 让它跟着绿/橙/红走，而不用去改 ui/progress.tsx 的源码。
 */
export default function UsageBar({ percent }: { percent: number }) {
  const pct = Math.min(100, Math.max(0, percent))
  return (
    <Progress
      value={pct}
      aria-label={`已用 ${Math.round(pct)}%`}
      style={{ '--primary': SEVERITY_COLOR[severityOf(pct)] } as React.CSSProperties}
      className="[&_[data-slot=progress-track]]:h-1.5"
    />
  )
}
