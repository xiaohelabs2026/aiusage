import { NextRequest, NextResponse } from 'next/server'
import { firstIssueMessage, subscriptionPatchSchema } from '@/lib/billing'
import { deleteSubscription, getDb, updateSubscription } from '@/lib/db'

export const dynamic = 'force-dynamic'

const parseId = (raw: string): number | null => {
  const id = Number(raw)
  return Number.isInteger(id) && id > 0 ? id : null
}

export async function PATCH(
  req: NextRequest,
  ctx: RouteContext<'/api/billing/subscriptions/[id]'>,
) {
  try {
    const id = parseId((await ctx.params).id)
    if (id === null) return NextResponse.json({ error: 'id 不合法' }, { status: 400 })

    const body = await req.json().catch(() => undefined)
    if (body === undefined) {
      return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 })
    }
    const parsed = subscriptionPatchSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: firstIssueMessage(parsed.error) }, { status: 400 })
    }
    // 缺省字段保持原值：剔除 undefined，只保留调用方显式传的键（含 endedOn: null）
    const patch = Object.fromEntries(
      Object.entries(parsed.data).filter(([, v]) => v !== undefined),
    )
    const updated = updateSubscription(getDb(), id, patch)
    if (!updated) return NextResponse.json({ error: '订阅不存在' }, { status: 404 })
    return NextResponse.json(updated)
  } catch (error) {
    console.error('更新订阅失败:', error)
    return NextResponse.json({ error: '保存失败，请重试' }, { status: 500 })
  }
}

export async function DELETE(
  _req: NextRequest,
  ctx: RouteContext<'/api/billing/subscriptions/[id]'>,
) {
  try {
    const id = parseId((await ctx.params).id)
    if (id === null) return NextResponse.json({ error: 'id 不合法' }, { status: 400 })
    if (!deleteSubscription(getDb(), id)) {
      return NextResponse.json({ error: '订阅不存在' }, { status: 404 })
    }
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('删除订阅失败:', error)
    return NextResponse.json({ error: '删除失败，请重试' }, { status: 500 })
  }
}
