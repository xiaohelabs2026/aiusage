'use client'

import { useEffect, useMemo, useState } from 'react'
import type { CostRollup, ProjectCost } from '@/lib/costs'
import { toolMeta } from '@/lib/toolMeta'

type Range = '24h' | '7d' | '30d' | 'all'

interface CostResponse extends CostRollup {
  range: Range
  updatedAt: number
  /** 可信起始日；未配置时为空串，此时不显示相关脚注 */
  claudeTrustedSince: string
}

const RANGE_LABELS: Record<Range, string> = {
  '24h': '近 24 小时',
  '7d': '近 7 天',
  '30d': '近 30 天',
  all: '全部',
}

const TOOL_LABELS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' }

function usd(n: number): string {
  if (n >= 1) return `$${n.toFixed(2)}`
  if (n >= 0.01) return `$${n.toFixed(3)}`
  return `$${n.toFixed(4)}`
}

function tokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return String(n)
}

function ProjectRow({ project, maxCost }: { project: ProjectCost; maxCost: number }) {
  const [open, setOpen] = useState(false)
  const pct = maxCost > 0 ? (project.costUsd / maxCost) * 100 : 0
  return (
    <div className="rounded-2xl border border-border bg-card">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-4 px-5 py-4 text-left"
      >
        <span className="w-4 text-muted-foreground transition-transform" style={{ rotate: open ? '90deg' : '0deg' }}>
          ›
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-3">
            <span className="truncate font-medium">{project.project}</span>
            <span className="shrink-0 font-mono tabular-nums text-foreground">{usd(project.costUsd)}</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-chart-series" style={{ width: `${pct}%` }} />
          </div>
        </div>
      </button>
      {open && (
        <div className="border-t border-border px-5 py-3">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="pb-2 font-normal">模型</th>
                <th className="pb-2 text-right font-normal">输入</th>
                <th className="pb-2 text-right font-normal">缓存写/读</th>
                <th className="pb-2 text-right font-normal">输出</th>
                <th className="pb-2 text-right font-normal">成本</th>
              </tr>
            </thead>
            <tbody className="font-mono tabular-nums">
              {project.models.map((m) => (
                <tr key={`${m.tool}:${m.model}`} className="border-t border-border/50">
                  <td className="py-2 pr-3 font-sans">
                    <span
                      className="mr-2 inline-block h-2 w-2 rounded-full align-middle"
                      style={{ backgroundColor: toolMeta(m.tool).accent }}
                    />
                    {m.model}
                    <span className="ml-2 text-xs text-muted-foreground">{TOOL_LABELS[m.tool] ?? m.tool}</span>
                    {m.estimated && <span className="ml-1 text-xs text-warn">≈</span>}
                  </td>
                  <td className="py-2 text-right text-muted-foreground">{tokens(m.tokens.inputTokens)}</td>
                  <td className="py-2 text-right text-muted-foreground">
                    {tokens(m.tokens.cacheWriteTokens)}/{tokens(m.tokens.cacheReadTokens)}
                  </td>
                  <td className="py-2 text-right text-muted-foreground">{tokens(m.tokens.outputTokens)}</td>
                  <td className="py-2 text-right text-foreground">{usd(m.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export default function CostsPage() {
  const [range, setRange] = useState<Range>('7d')
  const [data, setData] = useState<CostResponse | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const res = await fetch(`/api/costs?range=${range}`)
        const json: CostResponse = await res.json()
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
  }, [range])

  const maxCost = useMemo(
    () => (data?.projects.length ? data.projects[0].costUsd : 0),
    [data],
  )

  return (
    <main className="mx-auto w-full max-w-[1800px] px-6 py-10">
      <header className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold">项目成本</h1>
        <div className="flex overflow-hidden rounded-lg border border-border text-sm">
          {(Object.keys(RANGE_LABELS) as Range[]).map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`px-3 py-1.5 ${
                range === r ? 'bg-border text-foreground' : 'bg-card text-muted-foreground hover:text-foreground'
              }`}
            >
              {RANGE_LABELS[r]}
            </button>
          ))}
        </div>
      </header>

      <div className="mb-6 rounded-2xl border border-border bg-card p-5">
        <div className="text-sm text-muted-foreground">{RANGE_LABELS[range]}等价 API 成本合计</div>
        <div className="mt-1 font-mono text-3xl font-bold tabular-nums">
          {data ? usd(data.totalUsd) : '—'}
        </div>
        <p className="mt-2 max-w-4xl text-xs leading-relaxed text-muted-foreground">
          你的 Claude Code / Codex 为订阅制，实际按月固定付费；此处为「若按官方 API 计费会花多少钱」的折算，
          用于衡量各项目的额度消耗与价值。缓存读取按输入价 0.1× 计、缓存写入 1.25× 计；≈ 表示模型未匹配到已知费率、为估算值。
          {data?.claudeTrustedSince
            ? `Claude 数据自 ${data.claudeTrustedSince} 起可信，此前记录不参与统计。`
            : ''}
        </p>
      </div>

      {failed && <p className="mb-4 text-sm text-warn">数据获取失败，稍后自动重试</p>}
      {!data ? (
        <p className="text-sm text-muted-foreground">加载中…</p>
      ) : data.projects.length === 0 ? (
        <p className="text-sm text-muted-foreground">该时间范围内暂无消耗记录。</p>
      ) : (
        <div className="flex flex-col gap-3">
          {data.projects.map((p) => (
            <ProjectRow key={p.project} project={p} maxCost={maxCost} />
          ))}
        </div>
      )}
    </main>
  )
}
