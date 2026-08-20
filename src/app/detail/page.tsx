'use client'

import { useEffect, useState } from 'react'
import DetailTable from '@/components/DetailTable'
import type { DailyRollup } from '@/lib/detail'
import { formatTokens, formatUsdPrecise } from '@/lib/format'

type Range = '7d' | '30d' | '90d' | 'all'

const RANGE_LABELS: Record<Range, string> = {
  '7d': '近 7 天',
  '30d': '近 30 天',
  '90d': '近 90 天',
  all: '全部',
}

interface DetailResponse extends DailyRollup {
  range: Range
  updatedAt: number
  /** 可信起始日；未配置时为空串，此时不显示相关脚注 */
  claudeTrustedSince: string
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

export default function DetailPage() {
  const [range, setRange] = useState<Range>('30d')
  const [data, setData] = useState<DetailResponse | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const res = await fetch(`/api/detail?range=${range}`)
        const json: DetailResponse = await res.json()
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

  // 缓存成本占比按总额加权，不是各天百分比的平均——后者会让消费极少的一天
  // 和消费上千刀的一天等权，得出没有意义的数字
  const cacheUsd = data?.days.reduce((s, d) => s + d.costUsd * d.cacheShare, 0) ?? 0
  const cacheShare = data && data.totalUsd > 0 ? cacheUsd / data.totalUsd : 0
  const dayCount = data?.days.length ?? 0

  return (
    <main className="mx-auto w-full max-w-[1800px] px-6 py-10">
      <header className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold">消费明细</h1>
        <div className="flex overflow-hidden rounded-lg border border-border text-sm">
          {(Object.keys(RANGE_LABELS) as Range[]).map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`px-3 py-1.5 ${
                range === r
                  ? 'bg-border text-foreground'
                  : 'bg-card text-muted-foreground hover:text-foreground'
              }`}
            >
              {RANGE_LABELS[r]}
            </button>
          ))}
        </div>
      </header>

      <div className="mb-4 flex divide-x divide-border rounded-2xl border border-border bg-card">
        <Stat
          label={`${RANGE_LABELS[range]}等价 API 成本`}
          value={data ? formatUsdPrecise(data.totalUsd) : '—'}
          hint={dayCount > 0 ? `${dayCount} 天有消耗` : undefined}
        />
        <Stat label="合计 token" value={data ? formatTokens(data.totalTokens) : '—'} />
        <Stat
          label="缓存成本占比"
          value={data ? `${Math.round(cacheShare * 100)}%` : '—'}
          hint="缓存读单价仅为输入的 1/10"
        />
      </div>

      <p className="mb-6 max-w-4xl text-xs leading-relaxed text-muted-foreground">
        订阅制下真实边际成本为 0，这里折算的是「若按官方 API 计费会花多少钱」。四类 token
        分别计价：缓存写入按输入价 1.25×、缓存读取 0.1×。口径与 ccusage 一致。
        点任意一天可展开当天的模型明细；≈ 表示该模型未匹配到已知费率、为估算值。
        {data?.claudeTrustedSince
          ? `Claude 数据自 ${data.claudeTrustedSince} 起可信，此前记录不参与统计。`
          : ''}
      </p>

      {failed && <p className="mb-4 text-sm text-warn">数据获取失败，稍后自动重试</p>}
      {!data ? (
        <p className="text-sm text-muted-foreground">加载中…</p>
      ) : data.days.length === 0 ? (
        <p className="text-sm text-muted-foreground">该时间范围内暂无消耗记录。</p>
      ) : (
        <DetailTable days={data.days} />
      )}
    </main>
  )
}
