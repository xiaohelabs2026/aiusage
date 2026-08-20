'use client'

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { CHART_CHROME as CHROME, chartAxisTick, chartTooltipProps } from '@/lib/chartTheme'
import type { CodeDayPoint } from '@/lib/codeOutput'
import { formatLines } from '@/lib/format'
import { toolMeta } from '@/lib/toolMeta'
import type { ToolId } from '@/lib/types'

/**
 * 每天写了多少行，按工具堆叠。
 *
 * 删除行数不画成柱子，只进 tooltip：主图回答的是「写了多少」，
 * 再叠一组反向柱会让两个问题抢同一块视觉带宽。
 */
export default function CodeOutputChart({ days, tools }: { days: CodeDayPoint[]; tools: ToolId[] }) {
  const data = days.map((d) => ({
    date: d.date.slice(5), // '2026-08-09' → '08-09'
    removed: Object.values(d.byTool).reduce((s, v) => s + v.removed, 0),
    ...Object.fromEntries(tools.map((t) => [t, d.byTool[t]?.added ?? 0])),
  }))

  return (
    <ResponsiveContainer width="100%" height={280}>
      <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: -8 }}>
        <CartesianGrid stroke={CHROME.grid} vertical={false} />
        <XAxis
          dataKey="date"
          stroke={CHROME.axis}
          tick={chartAxisTick}
          tickLine={false}
          // 90 天/全部区间下标签会挤成一团，只保留首尾并让 recharts 自行抽稀
          interval="preserveStartEnd"
          minTickGap={24}
        />
        <YAxis
          tickFormatter={formatLines}
          stroke={CHROME.axis}
          tick={chartAxisTick}
          tickLine={false}
          axisLine={false}
          width={56}
        />
        <Tooltip
          {...chartTooltipProps}
          cursor={{ fill: CHROME.grid, fillOpacity: 0.3 }}
          labelFormatter={(label) => {
            const row = data.find((d) => d.date === label)
            return row && row.removed > 0
              ? `${label}　删除 ${formatLines(row.removed)} 行`
              : String(label)
          }}
          formatter={(value, name) => [
            `${formatLines(Number(value))} 行`,
            toolMeta(String(name) as ToolId).label,
          ]}
        />
        <Legend formatter={(v: string) => toolMeta(v as ToolId).label} />
        {tools.map((tool) => (
          <Bar
            key={tool}
            dataKey={tool}
            stackId="added"
            fill={toolMeta(tool).accent}
            maxBarSize={28}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </ResponsiveContainer>
  )
}
