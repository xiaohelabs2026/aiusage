'use client'

import { useEffect, useState } from 'react'
import BillingChart from '@/components/BillingChart'
import BillingSummary from '@/components/BillingSummary'
import BillingToolRow from '@/components/BillingToolRow'
import SubscriptionForm from '@/components/SubscriptionForm'
import type { BillingRollup } from '@/lib/billing'

interface BillingResponse extends BillingRollup {
  updatedAt: number
}

export default function BillingPage() {
  const [data, setData] = useState<BillingResponse | null>(null)
  const [failed, setFailed] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const res = await fetch('/api/billing')
        if (!res.ok) throw new Error(String(res.status))
        const json: BillingResponse = await res.json()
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
  }, [reloadKey])

  const current = data?.current ?? null
  const maxEquivalent = current?.tools.reduce((max, t) => Math.max(max, t.equivalentUsd), 0) ?? 0
  // 用量数据不可用的月份不画进图里，只在下方说明；见图表下的注释
  const chartMonths = data?.months.filter((m) => !m.noData) ?? []
  const hiddenMonths = data?.months.filter((m) => m.noData) ?? []

  return (
    <main className="mx-auto w-full max-w-[1800px] px-6 py-10">
      <header className="mb-6">
        <h1 className="text-2xl font-bold">订阅账单</h1>
        <p className="mt-1 text-sm text-muted-foreground">月费花得值不值：真实支出 vs 等价 API 成本</p>
      </header>

      {failed && <p className="mb-4 text-sm text-warn">数据获取失败，稍后自动重试</p>}

      {!data ? (
        <p className="text-sm text-muted-foreground">加载中…</p>
      ) : (
        <div className="flex flex-col gap-6">
          {data.subscriptions.every((s) => s.amount <= 0) ? (
            // 首次运行播下的三条种子金额都是 0，等同于「还没登记」：
            // 此时算回本没有意义，直接引导去填，别摆一堆 0 让人以为是真数据
            <p className="text-sm text-muted-foreground">还没登记月费，先在下方「管理订阅」里填上各工具的实际订阅金额才能算回本。</p>
          ) : (
            <>
              {current && <BillingSummary month={current} />}
              {data.warnings.map((w) => (
                <p key={w} className="text-sm text-warn">
                  {w}
                </p>
              ))}
              {current && current.tools.length > 0 && (
                <section className="flex flex-col gap-3">
                  <h2 className="text-sm font-semibold text-muted-foreground">本月按工具拆分</h2>
                  {current.tools.map((t) => (
                    <BillingToolRow key={t.tool} tool={t} maxEquivalent={maxEquivalent} />
                  ))}
                </section>
              )}
              <section className="rounded-2xl border border-border bg-card p-5">
                <h3 className="mb-4 text-sm font-semibold text-muted-foreground">逐月：支出 vs 等价成本</h3>
                {chartMonths.length > 0 ? (
                  <BillingChart months={chartMonths} />
                ) : (
                  <p className="text-sm text-muted-foreground">暂无月度数据。</p>
                )}
                <p className="mt-3 text-xs text-muted-foreground">半透明的柱子表示该月数据不完整（当前月未过完，或该月数据从月中才开始采集）。</p>
                {hiddenMonths.length > 0 && (
                  // 不能把这些月画进去：支出柱有高度、等价柱是 0，看上去就是「钱白花了」，
                  // 而真相是那段用量无从得知。宁可不画，也不做没有依据的暗示。
                  <p className="mt-1 text-xs text-muted-foreground">
                    已隐藏 {hiddenMonths[0].month} ~ {hiddenMonths[hiddenMonths.length - 1].month}
                    （共 {hiddenMonths.length} 个月）：这些月份有订阅在付费，但用量数据不可用，
                    画出来会让人误以为订阅白花了。
                  </p>
                )}
              </section>
            </>
          )}
          <SubscriptionForm subscriptions={data.subscriptions} onChanged={() => setReloadKey((k) => k + 1)} />
        </div>
      )}
    </main>
  )
}
