'use client'

import { useState } from 'react'
import { formatUsd } from '@/lib/format'
import { toolMeta } from '@/lib/toolMeta'
import type { Subscription, ToolId } from '@/lib/types'

interface Draft {
  id: number | null // null = 新增
  tool: ToolId
  plan: string
  amount: string
  cycle: 'monthly' | 'yearly'
  startedOn: string
  endedOn: string
}

const TOOL_OPTIONS: ToolId[] = ['claude', 'codex', 'gemini']

const emptyDraft = (): Draft => ({
  id: null,
  tool: 'claude',
  plan: '',
  amount: '',
  cycle: 'monthly',
  startedOn: '',
  endedOn: '',
})

const toDraft = (s: Subscription): Draft => ({
  id: s.id,
  tool: s.tool,
  plan: s.plan,
  amount: String(s.amount),
  cycle: s.cycle,
  startedOn: s.startedOn,
  endedOn: s.endedOn ?? '',
})

const field = 'rounded-lg border border-border bg-muted px-2.5 py-1.5 text-sm outline-none focus:border-muted'

export default function SubscriptionForm({
  subscriptions,
  onChanged,
}: {
  subscriptions: Subscription[]
  onChanged: () => void
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const patchDraft = (over: Partial<Draft>) =>
    setDraft((d) => (d === null ? d : { ...d, ...over }))

  const openDraft = (next: Draft) => {
    setDraft(next)
    setError('')
  }

  const request = async (url: string, init: RequestInit): Promise<boolean> => {
    setBusy(true)
    setError('')
    try {
      const res = await fetch(url, init)
      if (!res.ok) {
        const body: { error?: string } = await res.json().catch(() => ({}))
        setError(body.error ?? '操作失败，请重试')
        return false
      }
      onChanged()
      return true
    } catch {
      setError('操作失败，请重试')
      return false
    } finally {
      setBusy(false)
    }
  }

  const submit = async () => {
    if (draft === null) return
    const amount = Number(draft.amount)
    if (!Number.isFinite(amount) || amount <= 0) {
      setError('月费必须是大于 0 的数字')
      return
    }
    const body = {
      tool: draft.tool,
      plan: draft.plan,
      amount,
      currency: 'USD',
      cycle: draft.cycle,
      startedOn: draft.startedOn,
      endedOn: draft.endedOn === '' ? null : draft.endedOn,
    }
    const ok = await request(
      draft.id === null ? '/api/billing/subscriptions' : `/api/billing/subscriptions/${draft.id}`,
      {
        method: draft.id === null ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    )
    if (ok) setDraft(null)
  }

  const remove = async (id: number) => {
    const ok = await request(`/api/billing/subscriptions/${id}`, { method: 'DELETE' })
    // 只有真删掉了才收起草稿。失败时错误提示会显示出来，草稿却被一起清空的话，
    // 用户填过的内容白填了，还得重来一遍
    if (ok) setDraft((d) => (d?.id === id ? null : d))
  }

  return (
    <section className="rounded-2xl border border-border bg-card p-5">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 text-left text-sm font-semibold text-muted-foreground"
      >
        <span className="transition-transform" style={{ rotate: open ? '90deg' : '0deg' }}>
          ›
        </span>
        管理订阅（{subscriptions.length} 条）
      </button>

      {open && (
        <div className="mt-4 flex flex-col gap-2">
          {subscriptions.map((s) => (
            <div
              key={s.id}
              className="flex flex-wrap items-center gap-3 rounded-xl border border-border px-4 py-2.5 text-sm"
            >
              <span style={{ color: toolMeta(s.tool).accent }}>{toolMeta(s.tool).glyph}</span>
              <span className="font-medium">{toolMeta(s.tool).label}</span>
              {s.plan && <span className="text-xs text-muted-foreground">{s.plan}</span>}
              <span className="font-mono tabular-nums">
                {formatUsd(s.amount)}/{s.cycle === 'yearly' ? '年' : '月'}
              </span>
              <span className="text-xs text-muted-foreground">
                {s.startedOn} 起{s.endedOn ? ` · ${s.endedOn} 止` : ''}
              </span>
              <div className="ml-auto flex gap-3 text-xs">
                <button
                  onClick={() => openDraft(toDraft(s))}
                  disabled={busy}
                  className="text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  编辑
                </button>
                <button
                  onClick={() => void remove(s.id)}
                  disabled={busy}
                  className="text-muted-foreground hover:text-danger disabled:opacity-50"
                >
                  删除
                </button>
              </div>
            </div>
          ))}

          {draft === null ? (
            <button
              onClick={() => openDraft(emptyDraft())}
              className="self-start rounded-lg border border-border px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
            >
              + 添加订阅
            </button>
          ) : (
            <div className="flex flex-col gap-3 rounded-xl border border-border p-4">
              <div className="flex flex-wrap gap-3">
                <select
                  value={draft.tool}
                  onChange={(e) => patchDraft({ tool: e.target.value as ToolId })}
                  className={field}
                >
                  {TOOL_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {toolMeta(t).label}
                    </option>
                  ))}
                </select>
                <input
                  value={draft.plan}
                  onChange={(e) => patchDraft({ plan: e.target.value })}
                  placeholder="套餐名（如 Max 5x）"
                  className={`${field} w-44`}
                />
                <input
                  value={draft.amount}
                  onChange={(e) => patchDraft({ amount: e.target.value })}
                  inputMode="decimal"
                  placeholder="金额 USD"
                  className={`${field} w-28 font-mono`}
                />
                <select
                  value={draft.cycle}
                  onChange={(e) => patchDraft({ cycle: e.target.value as 'monthly' | 'yearly' })}
                  className={field}
                >
                  <option value="monthly">按月</option>
                  <option value="yearly">按年</option>
                </select>
                <input
                  value={draft.startedOn}
                  onChange={(e) => patchDraft({ startedOn: e.target.value })}
                  placeholder="生效月 2026-07"
                  className={`${field} w-36 font-mono`}
                />
                <input
                  value={draft.endedOn}
                  onChange={(e) => patchDraft({ endedOn: e.target.value })}
                  placeholder="结束月（留空=在订）"
                  className={`${field} w-44 font-mono`}
                />
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => void submit()}
                  disabled={busy}
                  className="rounded-lg bg-muted px-3 py-1.5 text-sm hover:text-foreground disabled:opacity-50"
                >
                  {draft.id === null ? '添加' : '保存'}
                </button>
                <button
                  onClick={() => {
                    setDraft(null)
                    setError('')
                  }}
                  disabled={busy}
                  className="text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {error && <p className="text-sm text-danger">{error}</p>}
          <p className="text-xs text-muted-foreground">
            改价或换套餐时，给旧记录填上「结束月」再新增一条，历史月份的回本倍数才不会被新价格污染。v1
            只支持 USD。
          </p>
        </div>
      )}
    </section>
  )
}
