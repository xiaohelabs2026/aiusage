'use client'

import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { MonthBilling } from '@/lib/billing'
import { CHART_CHROME as CHROME, SERIES_BLUE } from '@/lib/chartTheme'
import { formatUsd } from '@/lib/format'

const EQUIVALENT_COLOR = SERIES_BLUE

const SERIES_LABELS: Record<string, string> = {
  spend: '订阅支出',
  equivalent: '等价 API 成本',
  ratio: '回本倍数',
}

export default function BillingChart({ months }: { months: MonthBilling[] }) {
  const data = months.map((m) => ({
    month: m.month.slice(2), // '2026-07' → '26-07'
    spend: m.spendUsd,
    equivalent: m.equivalentUsd,
    ratio: m.ratio,
    partial: m.partial,
  }))

  const axisTick = { fill: CHROME.axis, fontSize: 12 }

  return (
    <ResponsiveContainer width="100%" height={300}>
      <ComposedChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: -8 }}>
        <CartesianGrid stroke={CHROME.grid} vertical={false} />
        <XAxis dataKey="month" stroke={CHROME.axis} tick={axisTick} tickLine={false} />
        <YAxis
          yAxisId="usd"
          tickFormatter={(v: number) => formatUsd(v)}
          stroke={CHROME.axis}
          tick={axisTick}
          tickLine={false}
          axisLine={false}
          // recharts 默认 60px 装不下 "$600.00"，美元符号会被切掉半个
          width={72}
        />
        <YAxis
          yAxisId="ratio"
          orientation="right"
          tickFormatter={(v: number) => `${v}×`}
          stroke={CHROME.axis}
          tick={axisTick}
          tickLine={false}
          axisLine={false}
        />
        <Tooltip
          contentStyle={{
            background: CHROME.tooltipBg,
            border: `1px solid ${CHROME.grid}`,
            borderRadius: 8,
            color: 'var(--popover-foreground)',
          }}
          labelStyle={{ color: CHROME.axis }}
          labelFormatter={(label) => {
            const row = data.find((d) => d.month === label)
            return row?.partial ? `${label}（数据不完整）` : String(label)
          }}
          formatter={(value, name) => [
            name === 'ratio'
              ? value == null
                ? '—'
                : `${Number(value).toFixed(1)}×`
              : formatUsd(Number(value)),
            SERIES_LABELS[String(name)] ?? String(name),
          ]}
        />
        <Legend formatter={(v: string) => SERIES_LABELS[v] ?? v} />
        <Bar
          yAxisId="usd"
          dataKey="spend"
          fill={CHROME.axis}
          radius={[4, 4, 0, 0]}
          maxBarSize={22}
          isAnimationActive={false}
        />
        <Bar
          yAxisId="usd"
          dataKey="equivalent"
          fill={EQUIVALENT_COLOR}
          radius={[4, 4, 0, 0]}
          maxBarSize={22}
          isAnimationActive={false}
        >
          {/* 数据不完整的月份用半透明柱，避免被当成真实下跌 */}
          {data.map((d) => (
            <Cell key={d.month} fill={EQUIVALENT_COLOR} fillOpacity={d.partial ? 0.45 : 1} />
          ))}
        </Bar>
        <Line
          yAxisId="ratio"
          type="monotone"
          dataKey="ratio"
          stroke="var(--ok)"
          strokeWidth={2}
          dot={{ r: 3 }}
          connectNulls
          isAnimationActive={false}
        />
      </ComposedChart>
    </ResponsiveContainer>
  )
}
