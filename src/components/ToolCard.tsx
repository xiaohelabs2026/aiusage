import { AlertTriangle } from 'lucide-react'
import UsageRing from '@/components/UsageRing'
import WindowBar, { depletionWarning } from '@/components/WindowBar'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import type { Prediction } from '@/lib/predict'
import { toolMeta } from '@/lib/toolMeta'
import type { ToolStatus, WindowStatus } from '@/lib/types'
import { cn } from '@/lib/utils'

export type WindowWithPrediction = WindowStatus & { prediction?: Prediction }
export type ToolStatusWithPrediction = Omit<ToolStatus, 'windows'> & {
  windows: WindowWithPrediction[]
}

const WINDOW_LABELS = { '5h': '5 小时窗口', '7d': '周限额' } as const

/** 用量 ≥ 这个百分比就算告急：卡片会升级成跨列的大卡 */
export const CRITICAL_PERCENT = 80

type Health = { dot: string; text: string }

function health(status: ToolStatusWithPrediction): Health {
  if (status.stale) return { dot: 'var(--warn)', text: '限流中，显示最近数据' }
  if (status.connected && status.windows.length > 0) return { dot: 'var(--ok)', text: '运行中' }
  // 连得上但这个工具压根不提供额度数据（Antigravity 就是这样）。
  // 归到「未连接」会把「在用」说成「停了」，是实打实的假状态。
  if (status.connected) return { dot: 'var(--muted-foreground)', text: '在用 · 无额度数据' }
  return { dot: 'var(--muted-foreground)', text: '未连接' }
}

/** 用量最高的那个窗口——环形仪表和告急判定都看它 */
function hottestWindow(status: ToolStatusWithPrediction): WindowWithPrediction | null {
  if (status.windows.length === 0) return null
  return status.windows.reduce((max, w) => (w.usedPercent > max.usedPercent ? w : max))
}

export function isCritical(status: ToolStatusWithPrediction): boolean {
  return status.windows.some((w) => w.usedPercent >= CRITICAL_PERCENT)
}

/** 本机压根没接入这个工具：没登录、也没有任何窗口数据。页面据此把它折叠掉。 */
export function isUnavailable(status: ToolStatusWithPrediction): boolean {
  return !status.connected && status.windows.length === 0
}

export default function ToolCard({
  status,
  now,
  focus = false,
}: {
  status: ToolStatusWithPrediction
  /** 由页面传入的时间基准，组件自身保持纯函数（React Compiler 要求） */
  now: number
  /** 告急时由页面把这张卡提升为跨列大卡 */
  focus?: boolean
}) {
  const meta = toolMeta(status.tool)
  const hottest = hottestWindow(status)
  const critical = isCritical(status)
  const disconnected = isUnavailable(status)
  const { dot, text } = health(status)
  const warning = hottest ? depletionWarning(hottest.prediction, hottest.resetsAt, now) : null

  return (
    <Card
      className={cn(
        'transition-colors',
        focus && 'md:col-span-2',
        critical && 'border-danger/50',
        disconnected && 'opacity-70',
      )}
    >
      <CardContent className={cn('flex gap-4', focus && 'items-center gap-5')}>
        <UsageRing
          percent={hottest ? hottest.usedPercent : null}
          size={focus ? 96 : 64}
          caption={focus && hottest ? WINDOW_LABELS[hottest.kind] : undefined}
        />

        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span
                className="flex size-8 shrink-0 items-center justify-center rounded-lg text-base"
                style={{
                  color: meta.accent,
                  backgroundColor: `color-mix(in srgb, ${meta.accent} 16%, transparent)`,
                }}
                aria-hidden
              >
                {meta.glyph}
              </span>
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold leading-tight">{meta.label}</div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className="size-1.5 rounded-full" style={{ backgroundColor: dot }} />
                  {text}
                </div>
              </div>
            </div>
            {critical && (
              <Badge variant="destructive" className="shrink-0">
                <AlertTriangle />
                额度告急
              </Badge>
            )}
          </div>

          {status.windows.length > 0 ? (
            <div className={cn('flex flex-col gap-3', focus && 'sm:grid sm:grid-cols-2 sm:gap-5')}>
              {status.windows.map((w) => (
                <WindowBar
                  key={w.kind}
                  kind={w.kind}
                  usedPercent={w.usedPercent}
                  resetsAt={w.resetsAt}
                  prediction={w.prediction}
                  now={now}
                  hideWarning={focus}
                />
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {status.error ?? status.note ?? '暂无额度数据'}
            </p>
          )}

          {focus && warning && (
            <div className="flex items-center gap-2 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-xs text-danger">
              <AlertTriangle className="size-3.5 shrink-0" />
              {warning}
            </div>
          )}

          {status.stale && (
            <p className="text-[11px] text-muted-foreground">
              数据更新于 {new Date(status.capturedAt * 1000).toLocaleTimeString('zh-CN')}
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
