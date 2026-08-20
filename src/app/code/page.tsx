'use client'

import { useEffect, useMemo, useState } from 'react'
import CodeOutputChart from '@/components/CodeOutputChart'
import CodeProjectTable from '@/components/CodeProjectTable'
import type { CodeCategoryFilter, CodeDayPoint, ProjectGroup } from '@/lib/codeOutput'
import { formatLines } from '@/lib/format'
import { toolMeta } from '@/lib/toolMeta'
import type { ToolId } from '@/lib/types'

type Range = '7d' | '30d' | '90d' | 'all'

const RANGE_LABELS: Record<Range, string> = {
  '7d': '近 7 天',
  '30d': '近 30 天',
  '90d': '近 90 天',
  all: '全部',
}

const CATEGORY_LABELS: Record<CodeCategoryFilter, string> = {
  code: '仅代码',
  all: '全部文件',
}

/** 图例与堆叠顺序固定，不随当天谁先出现而变——顺序一跳，颜色就像换了含义 */
const TOOL_ORDER: ToolId[] = ['claude', 'codex', 'gemini']

interface CodeResponse {
  range: Range
  category: CodeCategoryFilter
  today: string
  updatedAt: number
  days: CodeDayPoint[]
  projects: ProjectGroup[]
  totals: { added: number; removed: number; files: number; activeDays: number }
  notes: { tool: ToolId; note: string }[]
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex-1 px-5 py-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 font-mono text-2xl font-bold tabular-nums">{value}</div>
      {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
    </div>
  )
}

function Switcher<T extends string>({
  value,
  labels,
  onChange,
}: {
  value: T
  labels: Record<T, string>
  onChange: (next: T) => void
}) {
  return (
    <div className="flex overflow-hidden rounded-lg border border-border text-sm">
      {(Object.keys(labels) as T[]).map((k) => (
        <button
          key={k}
          onClick={() => onChange(k)}
          className={`px-3 py-1.5 ${
            value === k
              ? 'bg-border text-foreground'
              : 'bg-card text-muted-foreground hover:text-foreground'
          }`}
        >
          {labels[k]}
        </button>
      ))}
    </div>
  )
}

export default function CodePage() {
  const [range, setRange] = useState<Range>('30d')
  const [category, setCategory] = useState<CodeCategoryFilter>('code')
  const [data, setData] = useState<CodeResponse | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const res = await fetch(`/api/code?range=${range}&category=${category}`)
        const json: CodeResponse = await res.json()
        if (!cancelled) {
          setData(json)
          setFailed(false)
        }
      } catch {
        if (!cancelled) setFailed(true)
      }
    }
    void load()
    const timer = setInterval(() => void load(), 60_000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [range, category])

  // 只画真的有数据的工具：没有数据源的 Gemini 若也占一个图例，
  // 会被读成「它今天没写代码」，而事实是压根采不到
  const tools = useMemo(() => {
    const seen = new Set(data?.days.flatMap((d) => Object.keys(d.byTool)) ?? [])
    return TOOL_ORDER.filter((t) => seen.has(t))
  }, [data])

  const totals = data?.totals
  // 日均的分母用「有产出的天数」，不是区间长度——否则没开工的日子会把它摊平
  const perDay = totals && totals.activeDays > 0 ? totals.added / totals.activeDays : 0

  return (
    <main className="mx-auto w-full max-w-[1800px] px-6 py-10">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">代码产出</h1>
        <div className="flex gap-2">
          <Switcher value={category} labels={CATEGORY_LABELS} onChange={setCategory} />
          <Switcher value={range} labels={RANGE_LABELS} onChange={setRange} />
        </div>
      </header>

      <div className="mb-4 flex divide-x divide-border rounded-2xl border border-border bg-card">
        <Stat
          label={`${RANGE_LABELS[range]}新增行数`}
          value={totals ? formatLines(totals.added) : '—'}
          hint={totals ? `${totals.activeDays} 天有产出` : undefined}
        />
        <Stat label="删除行数" value={totals ? formatLines(totals.removed) : '—'} />
        <Stat label="涉及文件" value={totals ? String(totals.files) : '—'} />
        <Stat
          label="日均新增"
          value={perDay > 0 ? formatLines(Math.round(perDay)) : '—'}
          hint="按有产出的天数摊，不含没开工的日子"
        />
      </div>

      {failed && <p className="mb-4 text-sm text-warn">数据获取失败，稍后自动重试</p>}

      {!data ? (
        <p className="text-sm text-muted-foreground">加载中…</p>
      ) : totals && totals.added === 0 && totals.removed === 0 ? (
        <p className="text-sm text-muted-foreground">
          该时间范围内没有采集到代码改动
          {category === 'code' && '（当前只看代码文件，可切到「全部文件」）'}。
        </p>
      ) : (
        <>
          <div className="mb-4 rounded-2xl border border-border bg-card p-5">
            <CodeOutputChart days={data.days} tools={tools} />
          </div>
          <CodeProjectTable projects={data.projects} />
        </>
      )}

      <div className="mt-6 max-w-4xl space-y-2 text-xs leading-relaxed text-muted-foreground">
        <p>
          这里统计的是 <strong>AI 往文件里敲进去了多少行</strong>，不是最终留在仓库里多少行。
          同一段反复改写、写完又删、生成后被人工 revert，都会完整计入。
          数据来自两个工具自己记录的改动补丁，失败的编辑不计。
          用 <code>bash</code> heredoc、<code>sed -i</code> 或重定向写的文件没有补丁记录，抓不到。
        </p>
        <p>
          子代理（Agent）内部的改动也算在内。那部分日志不带补丁，改用发起时的
          原文与新文求行级差分。只有「子代理整体覆写一个已存在的文件」这一种算不出来
          （拿不到原文），宁可不计也不给偏大的假数。
        </p>
        {data?.notes.map((n) => (
          <p key={n.tool}>
            {toolMeta(n.tool).label}：{n.note}
          </p>
        ))}
      </div>
    </main>
  )
}
