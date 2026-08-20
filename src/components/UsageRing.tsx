import { severityOf, SEVERITY_COLOR } from '@/lib/severity'

interface UsageRingProps {
  /** 已用百分比；null 表示没有数据（画成空环 + 破折号） */
  percent: number | null
  size: number
  /** 环下方的小字说明，比如「5 小时窗口」 */
  caption?: string
}

/**
 * 额度环形仪表——这个页面的主视觉。颜色沿用全站的健康度分级（绿/橙/红），
 * 和菜单栏状态灯是同一套语言：扫一眼颜色就知道要不要管。
 */
export default function UsageRing({ percent, size, caption }: UsageRingProps) {
  const stroke = Math.max(5, Math.round(size * 0.085))
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius
  const clamped = percent === null ? 0 : Math.min(100, Math.max(0, percent))
  const color = percent === null ? 'var(--muted-foreground)' : SEVERITY_COLOR[severityOf(clamped)]

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="shrink-0"
      role="img"
      aria-label={percent === null ? '暂无额度数据' : `已用 ${Math.round(clamped)}%`}
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="var(--muted)"
        strokeWidth={stroke}
      />
      {percent !== null && (
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - clamped / 100)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ transition: 'stroke-dashoffset 700ms ease-out' }}
        />
      )}
      <text
        x="50%"
        y="50%"
        textAnchor="middle"
        dominantBaseline="central"
        dy={caption ? -size * 0.05 : 0}
        className="fill-foreground font-semibold tabular-nums"
        style={{ fontSize: size * 0.24 }}
      >
        {percent === null ? '—' : `${Math.round(clamped)}%`}
      </text>
      {caption && (
        <text
          x="50%"
          y="50%"
          textAnchor="middle"
          dominantBaseline="central"
          dy={size * 0.17}
          className="fill-muted-foreground"
          style={{ fontSize: size * 0.1 }}
        >
          {caption}
        </text>
      )}
    </svg>
  )
}
