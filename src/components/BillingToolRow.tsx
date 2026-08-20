import type { ToolBilling } from '@/lib/billing'
import { formatLines, formatUsd } from '@/lib/format'
import { ratioColor } from '@/lib/severity'
import { toolMeta } from '@/lib/toolMeta'

// 每个工具一行：月费 / 等价成本 / 回本倍数 + 一条按等价成本占比的品牌色进度条。
export default function BillingToolRow({
  tool,
  maxEquivalent,
}: {
  tool: ToolBilling
  maxEquivalent: number
}) {
  const meta = toolMeta(tool.tool)
  const pct = maxEquivalent > 0 ? (tool.equivalentUsd / maxEquivalent) * 100 : 0
  const color = ratioColor(tool.ratio)
  return (
    <div className="rounded-2xl border border-border bg-card px-5 py-4">
      <div className="flex items-center gap-3">
        <span
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-lg"
          style={{
            color: meta.accent,
            backgroundColor: `color-mix(in srgb, ${meta.accent} 14%, transparent)`,
          }}
        >
          {meta.glyph}
        </span>
        <div className="min-w-0 flex-1">
          <span className="font-medium">{meta.label}</span>
          {tool.plan && <span className="ml-2 text-xs text-muted-foreground">{tool.plan}</span>}
        </div>
        <span className="shrink-0 font-mono text-sm tabular-nums text-muted-foreground">
          {formatUsd(tool.spendUsd)}/月
        </span>
        <span className="w-24 shrink-0 text-right font-mono text-sm tabular-nums">
          {formatUsd(tool.equivalentUsd)}
        </span>
        <span
          className="w-16 shrink-0 text-right font-mono text-sm font-semibold tabular-nums"
          style={{ color }}
        >
          {tool.ratio === null ? '—' : `${tool.ratio.toFixed(1)}×`}
        </span>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full"
          style={{ width: `${pct}%`, backgroundColor: meta.accent }}
        />
      </div>
      {tool.idle && (
        <p className="mt-2 text-xs text-danger">
          闲置：{formatUsd(tool.spendUsd)}/月在白烧，本月几乎没有消耗
        </p>
      )}
      {tool.unmeasurable && (
        <p className="mt-2 text-xs text-muted-foreground">
          用量不可折算：这个工具不提供 token 数据，等价成本无从计算，也不计入回本倍数。
          {tool.linesAdded > 0
            ? `本月写入 ${formatLines(tool.linesAdded)} 行代码——在用，只是没法给用量标价。`
            : '本月没有采集到代码改动。'}
        </p>
      )}
      {tool.noData && (
        <p className="mt-2 text-xs text-muted-foreground">
          数据不可用：这个月早于可采集范围，用量无从得知——不代表没用
        </p>
      )}
    </div>
  )
}
