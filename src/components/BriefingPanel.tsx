'use client'

import { AlertTriangle, RefreshCw, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import type { BriefingStaleness } from '@/lib/briefing'
import { formatRelativeTime } from '@/lib/format'
import { cn } from '@/lib/utils'

interface Briefing {
  generatedAt: number
  content: string
  fromAi: boolean
  staleness: BriefingStaleness
  now: number
}

/** 过期原因决定提示语——「太旧」和「口径已变」要采取的行动不一样 */
const STALE_REASON: Record<'age' | 'calibration', string> = {
  age: '这份简报已经过期，里面的百分比可能和上方卡片对不上',
  calibration: '这份简报生成于成本口径修正之前，其中的 token 与金额约为实际值的 3 倍，结论不可用',
}

export default function BriefingPanel() {
  const [briefing, setBriefing] = useState<Briefing | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [generating, setGenerating] = useState(false)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const res = await fetch('/api/briefing')
        const json: Briefing | null = await res.json()
        if (!cancelled) {
          if (json) setBriefing(json)
          setLoaded(true)
        }
      } catch {
        if (!cancelled) setLoaded(true)
      }
    }
    void load()
    const timer = setInterval(() => void load(), 60_000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  const regenerate = async () => {
    setGenerating(true)
    try {
      const res = await fetch('/api/briefing', { method: 'POST' })
      setBriefing(await res.json())
    } catch {
      /* 保留旧简报 */
    } finally {
      setGenerating(false)
    }
  }

  const stale = briefing?.staleness.stale === true
  const reason = briefing?.staleness.stale === true ? briefing.staleness.reason : null

  return (
    <Card className={cn(stale && 'border-warn/50')}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <Sparkles className="size-4 text-muted-foreground" />
          AI 简报
        </CardTitle>
        <CardAction className="flex items-center gap-3">
          {briefing && (
            // 相对时间，不是 toLocaleTimeString——"生成于 14:15:33" 会让 5 天前的
            // 内容看着像今天下午刚生成的，实测就这么误导过一次
            <span
              className={cn(
                'hidden text-xs tabular-nums sm:inline',
                stale ? 'text-warn' : 'text-muted-foreground',
              )}
              title={new Date(briefing.generatedAt * 1000).toLocaleString('zh-CN')}
            >
              {formatRelativeTime(briefing.generatedAt, briefing.now)}生成
            </span>
          )}
          <Button variant="outline" size="sm" onClick={() => void regenerate()} disabled={generating}>
            <RefreshCw className={cn('size-3.5', generating && 'animate-spin')} />
            {generating ? '生成中…' : '重新生成'}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {!loaded ? (
          <div className="space-y-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/5" />
          </div>
        ) : (
          <>
            {reason && (
              <p className="mb-3 flex items-start gap-2 rounded-lg bg-warn/10 px-3 py-2 text-xs text-warn">
                <AlertTriangle className="mt-px size-3.5 shrink-0" />
                {STALE_REASON[reason]}
              </p>
            )}
            {/*
              正文铺满卡片，不再限宽：限到 max-w-3xl 时右边空掉一大半，而且行数翻倍，
              首屏直接被顶出滚动条。宽行确实更难回行首，但这里换来的是「一屏看完」。
            */}
            <p
              className={cn(
                'text-sm leading-relaxed whitespace-pre-wrap',
                stale ? 'text-muted-foreground/60' : 'text-muted-foreground',
              )}
            >
              {briefing?.content ?? '暂无简报——点击「重新生成」，或等待每小时自动生成。'}
            </p>
            {briefing && !briefing.fromAi && (
              // 兜底摘要现在也入库了，得让人知道这段不是 AI 写的、也知道为什么
              <p className="mt-3 text-xs text-muted-foreground">
                这是确定性摘要，不是 AI 生成的：本机 claude CLI 不可用。
                装好后用 <code className="font-mono">AIUSAGE_CLAUDE_BIN</code> 指到它的绝对路径即可恢复。
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
