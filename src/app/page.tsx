'use client'

import { useEffect, useRef, useState } from 'react'
import BriefingPanel from '@/components/BriefingPanel'
import DailyCostStrip from '@/components/DailyCostStrip'
import SummaryTiles, { type Summary } from '@/components/SummaryTiles'
import ToolCard, { isCritical, type ToolStatusWithPrediction } from '@/components/ToolCard'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { dailyCostSeries, recentTotals, type DayCost } from '@/lib/detail'
import { formatDuration, formatRelativeTime } from '@/lib/format'
import { toolMeta } from '@/lib/toolMeta'
import { cn } from '@/lib/utils'

interface StatusResponse {
  statuses: ToolStatusWithPrediction[]
  updatedAt: number
}

interface DetailResponse {
  today: string
  days: DayCost[]
}

const WINDOW_LABELS = { '5h': '5 小时窗口', '7d': '周限额' } as const

/** 每日成本条画几天。7 天正好覆盖一个工作周，也和「近 7 天」两个指标同口径。 */
const STRIP_DAYS = 7

/** 从状态与成本数据算出顶部四个概览指标。 */
function buildSummary(statuses: ToolStatusWithPrediction[], detail: DetailResponse | null): Summary {
  const days = detail?.days ?? []
  let topWindow: Summary['topWindow'] = null
  for (const s of statuses) {
    for (const w of s.windows) {
      if (!topWindow || w.usedPercent > topWindow.percent) {
        topWindow = {
          percent: w.usedPercent,
          label: `${toolMeta(s.tool).label} · ${WINDOW_LABELS[w.kind]}`,
        }
      }
    }
  }
  const totals = detail
    ? recentTotals(days, detail.today, STRIP_DAYS)
    : { totalUsd: 0, totalTokens: 0, activeDays: 0 }
  return {
    todayUsd: days.find((d) => d.date === detail?.today)?.costUsd ?? 0,
    ...totals,
    topWindow,
  }
}

function notifyCriticalWindows(statuses: ToolStatusWithPrediction[], notified: Set<string>) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  for (const s of statuses) {
    for (const w of s.windows) {
      const key = `${s.tool}:${w.kind}`
      if (w.usedPercent >= 80 && !notified.has(key)) {
        notified.add(key)
        new Notification(`${s.tool} 额度告急`, {
          body: `${WINDOW_LABELS[w.kind]}已用 ${Math.round(w.usedPercent)}%`,
        })
      }
      if (w.usedPercent < 80) notified.delete(key)
    }
  }
}

/**
 * 告急的工具排到最前面并升级为跨列大卡。
 * 只提升一张——同时放大两张版面会散，而且「最该看哪个」的信息就丢了。
 */
function orderStatuses(
  statuses: ToolStatusWithPrediction[],
): { status: ToolStatusWithPrediction; focus: boolean }[] {
  const criticalIndex = statuses.findIndex(isCritical)
  if (criticalIndex < 0) return statuses.map((status) => ({ status, focus: false }))
  const promoted = statuses[criticalIndex]
  const rest = statuses.filter((_, i) => i !== criticalIndex)
  return [{ status: promoted, focus: true }, ...rest.map((status) => ({ status, focus: false }))]
}

function LoadingCards() {
  return (
    <>
      {[0, 1, 2].map((i) => (
        <Card key={i}>
          <CardContent className="flex gap-4">
            <Skeleton className="size-16 shrink-0 rounded-full" />
            <div className="flex-1 space-y-3">
              <Skeleton className="h-8 w-32" />
              <Skeleton className="h-1.5 w-full" />
              <Skeleton className="h-1.5 w-full" />
            </div>
          </CardContent>
        </Card>
      ))}
    </>
  )
}

/** 采集落后多久算「可能停了」。Claude 状态每 5 分钟拉一次，正常也会落后几分钟。 */
const STALE_AFTER_SECONDS = 10 * 60

export default function OverviewPage() {
  const [data, setData] = useState<StatusResponse | null>(null)
  const [detail, setDetail] = useState<DetailResponse | null>(null)
  const [failed, setFailed] = useState(false)
  const notifiedRef = useRef(new Set<string>())

  useEffect(() => {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission()
    }
    let cancelled = false
    const load = async () => {
      try {
        // 用 /api/detail 而不是 /api/costs：同样给出近 7 天合计，还额外带
        // 按天的成本和服务端算的「今天」，顶部指标和每日成本条一次取齐
        const [statusRes, detailRes] = await Promise.all([
          fetch('/api/status'),
          fetch('/api/detail?range=7d'),
        ])
        const json: StatusResponse = await statusRes.json()
        if (cancelled) return
        setData(json)
        setFailed(false)
        notifyCriticalWindows(json.statuses, notifiedRef.current)
        if (detailRes.ok) {
          const detailJson: DetailResponse = await detailRes.json()
          if (!cancelled) setDetail(detailJson)
        }
      } catch {
        if (!cancelled) setFailed(true)
      }
    }
    void load()
    const timer = setInterval(() => void load(), 30_000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  // 三个工具同处一行：未接入的那个照样占一格，但它没有进度条，
  // 不会撑高行高——单独折叠成一行反而多吃掉一整段纵向空间，首屏就装不下了
  const cards = orderStatuses(data?.statuses ?? [])

  // 最新一条快照的采集时刻。Claude 的状态每 5 分钟才拉一次，所以正常也会落后几分钟。
  const capturedAts = (data?.statuses ?? [])
    .map((s) => s.capturedAt)
    .filter((t): t is number => typeof t === 'number')
  const latestCapturedAt = capturedAts.length > 0 ? Math.max(...capturedAts) : 0
  const staleSeconds = data && latestCapturedAt > 0 ? data.updatedAt - latestCapturedAt : null

  return (
    <main className="mx-auto w-full max-w-[1800px] px-6 py-6">
      <header className="mb-4">
        <h1 className="text-2xl font-semibold tracking-tight">总览</h1>
        {/*
          衡量的是快照的采集时刻，不是 updatedAt——后者是接口响应时刻，
          采集器死了它照样每秒在变，永远显示「刚刚更新」。
          两个数都来自服务端，不用碰客户端时钟。
        */}
        <p
          className={cn(
            'mt-1 text-sm tabular-nums',
            failed || (staleSeconds !== null && staleSeconds > STALE_AFTER_SECONDS)
              ? 'text-warn'
              : 'text-muted-foreground',
          )}
          title={data ? new Date(data.updatedAt * 1000).toLocaleString('zh-CN') : undefined}
        >
          {failed
            ? '数据获取失败，稍后自动重试'
            : !data
              ? '加载中…'
              : staleSeconds === null
                ? '暂无采集数据'
                : staleSeconds > STALE_AFTER_SECONDS
                  ? `采集已停 ${formatDuration(staleSeconds)}，下方数字可能已经过时`
                  : `数据更新于 ${formatRelativeTime(latestCapturedAt, data.updatedAt)}`}
        </p>
      </header>

      {/* gap-4 而不是 gap-5：五段内容之间省下的 20px 正好是首屏差的那一截 */}
      <div className="flex flex-col gap-4">
        {/*
          简报放在最上面：它是唯一一段「这些数字意味着什么」的解读，
          压在页面最底下等于没人看。下面的指标和卡片是它的佐证材料。
        */}
        <BriefingPanel />

        {data ? (
          <SummaryTiles summary={buildSummary(data.statuses, detail)} />
        ) : (
          <Skeleton className="h-[92px] w-full rounded-xl" />
        )}

        {/* 列数跟着实际有卡的工具走：只有两个还留三列，右边会空出一整格 */}
        <div
          className={cn(
            'grid grid-cols-1 gap-4 md:grid-cols-2',
            (!data || cards.length >= 3) && 'lg:grid-cols-3',
          )}
        >
          {data ? (
            cards.map(({ status, focus }) => (
              <ToolCard key={status.tool} status={status} now={data.updatedAt} focus={focus} />
            ))
          ) : (
            <LoadingCards />
          )}
        </div>

        {detail ? (
          <DailyCostStrip
            series={dailyCostSeries(detail.days, detail.today, STRIP_DAYS)}
            today={detail.today}
          />
        ) : (
          <Skeleton className="h-[196px] w-full rounded-xl" />
        )}
      </div>
    </main>
  )
}
