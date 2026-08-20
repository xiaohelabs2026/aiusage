import { NextRequest, NextResponse } from 'next/server'
import { firstIssueMessage, subscriptionInputSchema } from '@/lib/billing'
import { getDb, insertSubscription } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => undefined)
    if (body === undefined) {
      // 请求体写坏了是调用方的问题，属于 4xx。原来 req.json() 抛错会落进下面的
      // 通用 catch 报 500，把人引去查服务端日志里根本不存在的故障。
      return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 })
    }
    const parsed = subscriptionInputSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: firstIssueMessage(parsed.error) }, { status: 400 })
    }
    return NextResponse.json(insertSubscription(getDb(), parsed.data), { status: 201 })
  } catch (error) {
    console.error('创建订阅失败:', error)
    return NextResponse.json({ error: '保存失败，请重试' }, { status: 500 })
  }
}
