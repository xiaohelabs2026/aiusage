'use client'

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { CHART_CHROME as CHROME, chartTooltipProps as tooltipProps, SERIES_BLUE } from '@/lib/chartTheme'
import { toolMeta } from '@/lib/toolMeta'
import type { ToolId, WindowKind } from '@/lib/types'

export interface SnapshotPoint {
  tool: ToolId
  kind: WindowKind
  usedPercent: number
  capturedAt: number
}

export interface TotalRow {
  key: string
  inputTokens: number
  outputTokens: number
}

export interface HistoryData {
  range: '24h' | '7d'
  snapshots: SnapshotPoint[]
  totalsByBucket: TotalRow[]
  totalsByModel: TotalRow[]
  totalsByProject: TotalRow[]
  totalsByTool: TotalRow[]
}

/** 图表系列色统一取工具品牌色（与总览卡片一致）；5h/周窗口再用实/虚线区分。 */
const TOOL_COLORS: Record<ToolId, string> = {
  claude: toolMeta('claude').accent,
  codex: toolMeta('codex').accent,
  gemini: toolMeta('gemini').accent,
}


export { formatTokens } from '@/lib/format'
import { formatTokens } from '@/lib/format'

const BUCKET_SECONDS = 300

/** 把各工具异步采集的快照对齐到 5 分钟桶，产出 Recharts 行数据 */
export function pivotSnapshots(
  snapshots: SnapshotPoint[],
): { rows: Record<string, number>[]; seriesKeys: string[] } {
  const buckets = new Map<number, Record<string, number>>()
  const seriesKeys = new Set<string>()
  for (const s of snapshots) {
    const bucket = Math.floor(s.capturedAt / BUCKET_SECONDS) * BUCKET_SECONDS
    const key = `${s.tool}_${s.kind}`
    seriesKeys.add(key)
    buckets.set(bucket, { ...(buckets.get(bucket) ?? { t: bucket }), [key]: s.usedPercent })
  }
  const rows = Array.from(buckets.values()).sort((a, b) => a.t - b.t)
  return { rows, seriesKeys: Array.from(seriesKeys).sort() }
}


function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-border bg-card p-5">
      <h3 className="mb-4 text-sm font-semibold text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

const SERIES_LABELS: Record<string, string> = {
  claude_5h: 'Claude 5h',
  claude_7d: 'Claude 周',
  codex_5h: 'Codex 5h',
  codex_7d: 'Codex 周',
  gemini_5h: 'Gemini 5h',
  gemini_7d: 'Gemini 周',
}

function UsageLines({ snapshots, range }: { snapshots: SnapshotPoint[]; range: string }) {
  const { rows, seriesKeys } = pivotSnapshots(snapshots)
  const formatTime = (t: number) =>
    range === '7d'
      ? new Date(t * 1000).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
      : new Date(t * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  return (
    <ResponsiveContainer width="100%" height={280}>
      <LineChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: -16 }}>
        <CartesianGrid stroke={CHROME.grid} strokeDasharray="0" vertical={false} />
        <XAxis
          dataKey="t"
          tickFormatter={formatTime}
          stroke={CHROME.axis}
          tick={{ fill: CHROME.axis, fontSize: 12 }}
          tickLine={false}
        />
        <YAxis
          domain={[0, 100]}
          unit="%"
          stroke={CHROME.axis}
          tick={{ fill: CHROME.axis, fontSize: 12 }}
          tickLine={false}
          axisLine={false}
        />
        <Tooltip {...tooltipProps} labelFormatter={(t) => formatTime(Number(t))} />
        <Legend formatter={(v: string) => SERIES_LABELS[v] ?? v} />
        {seriesKeys.map((key) => {
          const tool = key.split('_')[0] as ToolId
          const isWeekly = key.endsWith('_7d')
          return (
            <Line
              key={key}
              type="monotone"
              dataKey={key}
              stroke={TOOL_COLORS[tool]}
              strokeWidth={2}
              strokeDasharray={isWeekly ? '6 4' : undefined}
              dot={false}
              connectNulls
              isAnimationActive={false}
            />
          )
        })}
      </LineChart>
    </ResponsiveContainer>
  )
}

function TokenBars({ rows, range }: { rows: TotalRow[]; range: string }) {
  const data = rows.map((r) => ({
    label: range === '7d' ? r.key.slice(5) : r.key.slice(11),
    total: r.inputTokens + r.outputTokens,
    input: r.inputTokens,
    output: r.outputTokens,
  }))
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: -8 }}>
        <CartesianGrid stroke={CHROME.grid} vertical={false} />
        <XAxis
          dataKey="label"
          stroke={CHROME.axis}
          tick={{ fill: CHROME.axis, fontSize: 12 }}
          tickLine={false}
        />
        <YAxis
          tickFormatter={formatTokens}
          stroke={CHROME.axis}
          tick={{ fill: CHROME.axis, fontSize: 12 }}
          tickLine={false}
          axisLine={false}
        />
        <Tooltip
          {...tooltipProps}
          formatter={(value, name) => [
            formatTokens(Number(value)),
            name === 'total' ? '总 token（输入含缓存 + 输出）' : name,
          ]}
        />
        <Bar dataKey="total" fill={SERIES_BLUE} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  )
}

function CategoryBars({ rows, color }: { rows: TotalRow[]; color: string }) {
  const data = rows
    .map((r) => ({ name: r.key, total: r.inputTokens + r.outputTokens }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 8)
  return (
    <ResponsiveContainer width="100%" height={Math.max(160, data.length * 36)}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 48, bottom: 0, left: 8 }}>
        <XAxis type="number" hide />
        <YAxis
          type="category"
          dataKey="name"
          width={150}
          stroke={CHROME.axis}
          tick={{ fill: 'var(--foreground)', fontSize: 12 }}
          tickLine={false}
          axisLine={false}
        />
        <Tooltip {...tooltipProps} formatter={(value) => [formatTokens(Number(value)), 'token']} />
        <Bar
          dataKey="total"
          fill={color}
          radius={[0, 4, 4, 0]}
          maxBarSize={16}
          isAnimationActive={false}
          label={{
            position: 'right',
            fill: CHROME.axis,
            fontSize: 11,
            formatter: (v: unknown) => formatTokens(Number(v)),
          }}
        />
      </BarChart>
    </ResponsiveContainer>
  )
}

export default function TrendCharts({ data }: { data: HistoryData }) {
  return (
    <div className="flex flex-col gap-6">
      <Card title="限额窗口用量走势（%）">
        {data.snapshots.length > 0 ? (
          <UsageLines snapshots={data.snapshots} range={data.range} />
        ) : (
          <p className="text-sm text-muted-foreground">暂无快照数据，采集器每分钟记录一次，稍后再来。</p>
        )}
      </Card>
      <Card title={data.range === '7d' ? '每日 token 消耗' : '每小时 token 消耗'}>
        {data.totalsByBucket.length > 0 ? (
          <TokenBars rows={data.totalsByBucket} range={data.range} />
        ) : (
          <p className="text-sm text-muted-foreground">暂无消耗明细。</p>
        )}
      </Card>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title="按模型分布">
          <CategoryBars rows={data.totalsByModel} color={SERIES_BLUE} />
        </Card>
        <Card title="按项目分布">
          <CategoryBars rows={data.totalsByProject} color={SERIES_BLUE} />
        </Card>
      </div>
    </div>
  )
}
