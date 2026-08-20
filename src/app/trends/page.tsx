'use client'

import { useEffect, useState } from 'react'
import TrendCharts, { type HistoryData } from '@/components/TrendCharts'

type Range = '24h' | '7d'

export default function TrendsPage() {
  const [range, setRange] = useState<Range>('24h')
  const [data, setData] = useState<HistoryData | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const res = await fetch(`/api/history?range=${range}`)
        const json: HistoryData = await res.json()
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

  return (
    <main className="mx-auto w-full max-w-[1800px] px-6 py-10">
      <header className="mb-8 flex items-center justify-between">
        <h1 className="text-2xl font-bold">用量趋势</h1>
        <div className="flex overflow-hidden rounded-lg border border-border text-sm">
          {(['24h', '7d'] as Range[]).map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`px-4 py-1.5 ${
                range === r ? 'bg-border text-foreground' : 'bg-card text-muted-foreground hover:text-foreground'
              }`}
            >
              {r === '24h' ? '近 24 小时' : '近 7 天'}
            </button>
          ))}
        </div>
      </header>
      {failed && <p className="mb-4 text-sm text-warn">数据获取失败，稍后自动重试</p>}
      {data ? <TrendCharts data={data} /> : <p className="text-sm text-muted-foreground">加载中…</p>}
    </main>
  )
}
