'use client'

import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import type { DayCost } from '@/lib/detail'
import { formatTokens, formatUsdPrecise } from '@/lib/format'
import { toolMeta } from '@/lib/toolMeta'
import { cn } from '@/lib/utils'

const TOOL_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini',
}

/** 日期左侧的一列小圆点，一眼看出这天用了哪几家工具 */
function ToolDots({ day }: { day: DayCost }) {
  const tools = [...new Set(day.models.map((m) => m.tool))]
  return (
    <span className="inline-flex gap-1">
      {tools.map((t) => (
        <span
          key={t}
          className="inline-block size-2 rounded-full"
          style={{ backgroundColor: toolMeta(t).accent }}
          title={TOOL_LABELS[t] ?? t}
        />
      ))}
    </span>
  )
}

function DayRows({ day }: { day: DayCost }) {
  const [open, setOpen] = useState(false)
  const multi = day.models.length > 1

  return (
    <>
      <tr
        onClick={() => setOpen((v) => !v)}
        className="cursor-pointer border-t border-border hover:bg-muted/40"
      >
        <td className="py-2.5 pr-3 pl-3 whitespace-nowrap">
          <span className="inline-flex items-center gap-2">
            <ChevronRight
              className={cn(
                'size-3.5 shrink-0 text-muted-foreground transition-transform',
                open && 'rotate-90',
              )}
            />
            <span className="font-sans tabular-nums">{day.date}</span>
            <ToolDots day={day} />
          </span>
        </td>
        <td className="py-2.5 pr-3 font-sans text-xs text-muted-foreground">
          {day.models.length === 1
            ? day.models[0].model
            : `${day.models[0].model} 等 ${day.models.length} 个`}
        </td>
        <td className="py-2.5 pr-3 text-right">{formatTokens(day.tokens.inputTokens)}</td>
        <td className="py-2.5 pr-3 text-right">{formatTokens(day.tokens.outputTokens)}</td>
        <td className="py-2.5 pr-3 text-right">{formatTokens(day.tokens.cacheWriteTokens)}</td>
        <td className="py-2.5 pr-3 text-right">{formatTokens(day.tokens.cacheReadTokens)}</td>
        <td className="py-2.5 pr-3 text-right">{formatTokens(day.totalTokens)}</td>
        <td className="py-2.5 pr-3 text-right font-medium">{formatUsdPrecise(day.costUsd)}</td>
        <td className="py-2.5 pr-3 text-right text-xs text-muted-foreground">
          {Math.round(day.cacheShare * 100)}%
        </td>
      </tr>

      {open &&
        multi &&
        day.models.map((m) => (
          <tr key={`${m.tool}:${m.model}`} className="border-t border-border/40 bg-muted/20">
            <td className="py-2 pr-3 pl-3" />
            <td className="py-2 pr-3 font-sans text-xs">
              <span
                className="mr-2 inline-block size-2 rounded-full align-middle"
                style={{ backgroundColor: toolMeta(m.tool).accent }}
              />
              {m.model}
              {m.estimated && (
                <span className="ml-1 text-warn" title="未匹配到已知费率，按默认价估算">
                  ≈
                </span>
              )}
            </td>
            <td className="py-2 pr-3 text-right text-muted-foreground">
              {formatTokens(m.tokens.inputTokens)}
            </td>
            <td className="py-2 pr-3 text-right text-muted-foreground">
              {formatTokens(m.tokens.outputTokens)}
            </td>
            <td className="py-2 pr-3 text-right text-muted-foreground">
              {formatTokens(m.tokens.cacheWriteTokens)}
            </td>
            <td className="py-2 pr-3 text-right text-muted-foreground">
              {formatTokens(m.tokens.cacheReadTokens)}
            </td>
            <td className="py-2 pr-3 text-right text-muted-foreground">
              {formatTokens(m.totalTokens)}
            </td>
            <td className="py-2 pr-3 text-right text-muted-foreground">
              {formatUsdPrecise(m.costUsd)}
            </td>
            <td className="py-2 pr-3" />
          </tr>
        ))}
    </>
  )
}

export default function DetailTable({ days }: { days: DayCost[] }) {
  return (
    // 9 列在窄屏放不下，让表格自己横向滚动，页面主体不出横向滚动条
    <div className="overflow-x-auto rounded-2xl border border-border bg-card">
      <table className="w-full min-w-[820px] font-mono text-sm tabular-nums">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th className="py-3 pr-3 pl-3 text-left font-normal font-sans">日期</th>
            <th className="py-3 pr-3 text-left font-normal font-sans">模型</th>
            <th className="py-3 pr-3 text-right font-normal font-sans">输入</th>
            <th className="py-3 pr-3 text-right font-normal font-sans">输出</th>
            <th className="py-3 pr-3 text-right font-normal font-sans">缓存写</th>
            <th className="py-3 pr-3 text-right font-normal font-sans">缓存读</th>
            <th className="py-3 pr-3 text-right font-normal font-sans">合计 token</th>
            <th className="py-3 pr-3 text-right font-normal font-sans">成本</th>
            <th className="py-3 pr-3 text-right font-normal font-sans" title="缓存读写占当天成本的比例">
              缓存占比
            </th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <DayRows key={d.date} day={d} />
          ))}
        </tbody>
      </table>
    </div>
  )
}
