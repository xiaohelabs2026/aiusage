import type { MonthBilling } from '@/lib/billing'
import { formatUsd } from '@/lib/format'
import { ratioColor } from '@/lib/severity'

// 招牌大卡：支出 → 等价成本 → 回本倍数，一行讲完「这个月值不值」。
export default function BillingSummary({ month }: { month: MonthBilling }) {
  const color = ratioColor(month.ratio)
  return (
    <section className="rounded-2xl border border-border bg-card p-6">
      <div className="flex flex-wrap items-end gap-x-8 gap-y-4">
        <div>
          <div className="text-sm text-muted-foreground">本月订阅支出</div>
          <div className="mt-1 font-mono text-3xl font-bold tabular-nums">
            {formatUsd(month.spendUsd)}
          </div>
        </div>
        <span className="pb-2 text-2xl text-muted-foreground">→</span>
        <div>
          <div className="text-sm text-muted-foreground">等价 API 成本</div>
          <div className="mt-1 font-mono text-3xl font-bold tabular-nums">
            {formatUsd(month.equivalentUsd)}
          </div>
        </div>
        <div className="ml-auto text-right">
          <div className="text-sm text-muted-foreground">回本倍数</div>
          <span
            className="mt-1 inline-flex items-baseline gap-0.5 rounded-lg px-3 py-1.5 font-mono text-3xl font-semibold tabular-nums"
            style={{ color, backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)` }}
          >
            {month.ratio === null ? '—' : month.ratio.toFixed(1)}
            <span className="text-lg font-normal opacity-70">×</span>
          </span>
        </div>
      </div>
      {month.projectedUsd !== null && (
        <p className="mt-4 text-xs text-muted-foreground">
          按当前日均外推到月末约 {formatUsd(month.projectedUsd)}
          {month.projectedRatio !== null && `，回本 ${month.projectedRatio.toFixed(1)}×`}
        </p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        等价 API 成本 = 若按官方按量付费费率计算的花费（口径与成本页一致：缓存读取按输入价
        0.1×、缓存写入 1.25×）。订阅制实际按月固定付费，两者相除即「这笔月费翻了多少倍价值」。
      </p>
    </section>
  )
}
