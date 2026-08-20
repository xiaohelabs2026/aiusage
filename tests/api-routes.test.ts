import fs from 'fs'
import os from 'os'
import path from 'path'
import { NextRequest } from 'next/server'
import { beforeAll, describe, expect, it } from 'vitest'

// 必须在 import 任何路由之前设好：getDb() 是模块级单例，第一次调用就把路径定死了。
// 不指的话测试会直接读写真实的 data/usage.db。
const TMP_DB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aiusage-routes-')), 'usage.db')
process.env.AIUSAGE_DB_PATH = TMP_DB

const NOW = Math.floor(Date.now() / 1000)
const req = (url: string) => new NextRequest(`http://127.0.0.1:3789${url}`)

beforeAll(async () => {
  const { getDb, insertEvents, insertSnapshots } = await import('@/lib/db')
  const db = getDb()
  insertEvents(db, [
    {
      tool: 'claude',
      ts: NOW - 3600,
      model: 'claude-opus-4-8',
      project: 'demo',
      inputTokens: 1_000_000,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 100_000,
      dedupeKey: 'claude:route-test-1',
    },
    {
      tool: 'codex',
      ts: NOW - 40 * 86400, // 落在 7d/30d 之外，用来验证 range 真的在裁剪
      model: 'gpt-5.6',
      project: 'demo',
      inputTokens: 500_000,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 50_000,
      dedupeKey: 'codex:route-test-old',
    },
  ])
  insertSnapshots(db, [
    {
      tool: 'claude',
      connected: true,
      capturedAt: NOW - 600,
      windows: [{ kind: '5h', usedPercent: 42, resetsAt: NOW + 3600 }],
    },
  ])
})

describe('GET /api/detail', () => {
  it('返回总览页依赖的字段：today 与按天清单', async () => {
    // 总览页拿 today 去 days 里找当天那行算「今日成本」；字段一改名，
    // 页面不会报错，只会静静显示 $0.00
    const { GET } = await import('@/app/api/detail/route')
    const body = await (await GET(req('/api/detail?range=7d'))).json()
    expect(body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(Array.isArray(body.days)).toBe(true)
    expect(body.days.some((d: { date: string }) => d.date === body.today)).toBe(true)
    expect(body.range).toBe('7d')
  })

  it('range 非法时退回 30d，而不是把 sinceTs 算成 NaN', async () => {
    // sinceTs = now - RANGE_SECONDS[未知键] = NaN，SQL 里 ts > NaN 会一条都不返回
    const { GET } = await import('@/app/api/detail/route')
    const body = await (await GET(req('/api/detail?range=;drop'))).json()
    expect(body.range).toBe('30d')
    expect(body.days.length).toBeGreaterThan(0)
  })

  it('range 真的在裁剪：7d 不含 40 天前那条', async () => {
    const { GET } = await import('@/app/api/detail/route')
    const week = await (await GET(req('/api/detail?range=7d'))).json()
    const all = await (await GET(req('/api/detail?range=all'))).json()
    expect(all.totalTokens).toBeGreaterThan(week.totalTokens)
  })
})

describe('GET /api/costs', () => {
  it('返回 totalUsd 与按项目拆分', async () => {
    const { GET } = await import('@/app/api/costs/route')
    const body = await (await GET(req('/api/costs?range=7d'))).json()
    expect(typeof body.totalUsd).toBe('number')
    expect(Array.isArray(body.projects)).toBe(true)
  })

  it('range 非法时退回 7d', async () => {
    const { GET } = await import('@/app/api/costs/route')
    const body = await (await GET(req('/api/costs?range=bogus'))).json()
    expect(body.range).toBe('7d')
  })
})

describe('GET /api/history', () => {
  it('只认 7d，其余一律按 24h', async () => {
    const { GET } = await import('@/app/api/history/route')
    expect((await (await GET(req('/api/history?range=7d'))).json()).range).toBe('7d')
    expect((await (await GET(req('/api/history?range=bogus'))).json()).range).toBe('24h')
    expect((await (await GET(req('/api/history'))).json()).range).toBe('24h')
  })

  it('带出快照与四类汇总', async () => {
    const { GET } = await import('@/app/api/history/route')
    const body = await (await GET(req('/api/history?range=7d'))).json()
    expect(body.snapshots.some((s: { tool: string }) => s.tool === 'claude')).toBe(true)
    for (const key of ['totalsByBucket', 'totalsByModel', 'totalsByProject', 'totalsByTool']) {
      expect(Array.isArray(body[key])).toBe(true)
    }
  })
})

describe('GET /api/billing', () => {
  it('返回逐月账单结构', async () => {
    const { GET } = await import('@/app/api/billing/route')
    const body = await (await GET()).json()
    expect(Array.isArray(body.months)).toBe(true)
  })
})

describe('GET /api/code', () => {
  beforeAll(async () => {
    const { getDb, insertCodeEdits } = await import('@/lib/db')
    insertCodeEdits(getDb(), [
      { tool: 'claude', ts: NOW - 3600, project: 'demo', filePath: '/demo/a.ts', category: 'code', added: 100, removed: 10, dedupeKey: 'claude:e1' },
      { tool: 'codex', ts: NOW - 3600, project: 'demo', filePath: '/demo/b.go', category: 'code', added: 40, removed: 0, dedupeKey: 'codex:e2' },
      { tool: 'claude', ts: NOW - 3600, project: 'demo', filePath: '/demo/R.md', category: 'docs', added: 7, removed: 0, dedupeKey: 'claude:e3' },
      // 落在 7d 之外，用来验证区间真的在裁剪
      { tool: 'claude', ts: NOW - 40 * 86400, project: '旧项目', filePath: '/old/x.ts', category: 'code', added: 999, removed: 0, dedupeKey: 'claude:e4' },
    ])
  })

  it('返回页面依赖的全部字段', async () => {
    const { GET } = await import('@/app/api/code/route')
    const body = await (await GET(req('/api/code?range=7d'))).json()
    expect(body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(body.range).toBe('7d')
    expect(body.category).toBe('code')
    expect(Array.isArray(body.days)).toBe(true)
    expect(Array.isArray(body.projects)).toBe(true)
    expect(body.totals).toMatchObject({ added: expect.any(Number), removed: expect.any(Number) })
  })

  it('顶部合计与柱状图覆盖同一批天——两者必须能对上账', async () => {
    // 上一次踩过：合计走滚动 168 小时、柱子走 7 个自然日，同屏两个都叫「7 天」
    // 却差了 100 多刀。这里把「合计 == 各天之和」做成硬契约。
    const { GET } = await import('@/app/api/code/route')
    const body = await (await GET(req('/api/code?range=7d'))).json()
    const fromDays = body.days.reduce(
      (sum: number, d: { byTool: Record<string, { added: number }> }) =>
        sum + Object.values(d.byTool).reduce((s, t) => s + t.added, 0),
      0,
    )
    expect(fromDays).toBe(body.totals.added)
  })

  it('7d 返回正好 7 个自然日，中间没数据的那天也要在', async () => {
    const { GET } = await import('@/app/api/code/route')
    const body = await (await GET(req('/api/code?range=7d'))).json()
    expect(body.days).toHaveLength(7)
    expect(body.days[6].date).toBe(body.today)
  })

  it('区间真的在裁剪：7d 不含 40 天前那条', async () => {
    const { GET } = await import('@/app/api/code/route')
    const week = await (await GET(req('/api/code?range=7d'))).json()
    const all = await (await GET(req('/api/code?range=all'))).json()
    expect(week.projects.some((p: { project: string }) => p.project === '旧项目')).toBe(false)
    expect(all.projects.some((p: { project: string }) => p.project === '旧项目')).toBe(true)
  })

  it('category=code 排除文档，all 包含', async () => {
    const { GET } = await import('@/app/api/code/route')
    const code = await (await GET(req('/api/code?range=7d&category=code'))).json()
    const all = await (await GET(req('/api/code?range=7d&category=all'))).json()
    expect(code.totals.added).toBe(140)
    expect(all.totals.added).toBe(147)
    expect(all.category).toBe('all')
  })

  it('非法参数回退到默认值而不是报错', async () => {
    // 与其他路由一致：range 退 30d，category 退 code
    const { GET } = await import('@/app/api/code/route')
    const body = await (await GET(req('/api/code?range=;drop&category=%E4%B9%B1%E5%86%99'))).json()
    expect(body.range).toBe('30d')
    expect(body.category).toBe('code')
    expect(body.days.length).toBeGreaterThan(0)
  })

  it('带出各工具的口径说明', async () => {
    // Gemini 的行数准、归日近似（会话库里没有逐条时间戳）。
    // 这个差别必须在页面上说清楚，不能让它和另外两个看起来一样精确。
    const { GET } = await import('@/app/api/code/route')
    const body = await (await GET(req('/api/code'))).json()
    expect(body.notes).toContainEqual({ tool: 'gemini', note: expect.any(String) })
  })
})

describe('订阅写接口对坏请求体的处理', () => {
  const post = (body: string) =>
    new NextRequest('http://127.0.0.1:3789/api/billing/subscriptions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })

  it('请求体不是合法 JSON 时返回 400，而不是 500', async () => {
    // req.json() 抛错原本落进通用 catch，对外表现成「服务器内部错误」。
    // 但这是调用方把请求写坏了，属于 4xx；报 500 会让人去查服务端日志找不存在的故障。
    const { POST } = await import('@/app/api/billing/subscriptions/route')
    const res = await POST(post('{ 这不是 json'))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBeTruthy()
  })

  it('合法 JSON 但字段不合规仍走 zod 的 400', async () => {
    const { POST } = await import('@/app/api/billing/subscriptions/route')
    const res = await POST(post(JSON.stringify({ tool: 'claude' })))
    expect(res.status).toBe(400)
  })
})
