import { beforeEach, describe, expect, it } from 'vitest'
import {
  createDb,
  insertSnapshots,
  insertEvents,
  latestSnapshots,
  snapshotHistory,
  eventTotals,
  maxEventTs,
  saveBriefing,
  latestBriefing,
  listSubscriptions,
  insertSubscription,
  updateSubscription,
  deleteSubscription,
  getSubscription,
  seedSubscriptions,
  eventTokenGroupsByMonth,
  eventTokenGroupsByDay,
  firstEventTsByTool,
  type Db,
} from '@/lib/db'
import type { ToolStatus, UsageEvent } from '@/lib/types'

const status = (over: Partial<ToolStatus> & { capturedAt: number }): ToolStatus => ({
  tool: 'claude',
  connected: true,
  windows: [
    { kind: '5h', usedPercent: 20, resetsAt: over.capturedAt + 3600 },
    { kind: '7d', usedPercent: 5, resetsAt: over.capturedAt + 86400 },
  ],
  ...over,
})

const event = (over: Partial<UsageEvent>): UsageEvent => ({
  tool: 'claude',
  ts: 1000,
  model: 'claude-fable-5',
  project: 'aiusage',
  inputTokens: 100,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 50,
  dedupeKey: 'claude:u1',
  ...over,
})

describe('db', () => {
  let db: Db
  beforeEach(() => {
    db = createDb(':memory:')
  })

  it('latestSnapshots 只返回每个 (tool, window) 的最新一行', () => {
    insertSnapshots(db, [status({ capturedAt: 100 })])
    insertSnapshots(db, [
      status({
        capturedAt: 200,
        windows: [{ kind: '5h', usedPercent: 30, resetsAt: 3800 }],
      }),
    ])
    const rows = latestSnapshots(db)
    const fiveHour = rows.find((r) => r.tool === 'claude' && r.windowKind === '5h')
    expect(fiveHour?.usedPercent).toBe(30)
    expect(fiveHour?.capturedAt).toBe(200)
    const sevenDay = rows.find((r) => r.windowKind === '7d')
    expect(sevenDay?.capturedAt).toBe(100)
  })

  it('snapshotHistory 按时间过滤并升序返回', () => {
    insertSnapshots(db, [status({ capturedAt: 100 })])
    insertSnapshots(db, [status({ capturedAt: 200 })])
    insertSnapshots(db, [status({ capturedAt: 300 })])
    const rows = snapshotHistory(db, 'claude', '5h', 150)
    expect(rows.map((r) => r.capturedAt)).toEqual([200, 300])
  })

  it('重复 dedupeKey 只保留一条', () => {
    insertEvents(db, [event({}), event({})])
    insertEvents(db, [event({})])
    expect(maxEventTs(db, 'claude')).toBe(1000)
    const totals = eventTotals(db, 0, 'model')
    expect(totals).toHaveLength(1)
    expect(totals[0].inputTokens).toBe(100)
  })

  it('eventTotals 按 model 聚合', () => {
    insertEvents(db, [
      event({ dedupeKey: 'a', model: 'm1', inputTokens: 10, outputTokens: 1 }),
      event({ dedupeKey: 'b', model: 'm1', inputTokens: 20, outputTokens: 2 }),
      event({ dedupeKey: 'c', model: 'm2', inputTokens: 5, outputTokens: 5 }),
    ])
    const totals = eventTotals(db, 0, 'model')
    const m1 = totals.find((t) => t.key === 'm1')
    expect(m1?.inputTokens).toBe(30)
    expect(m1?.outputTokens).toBe(3)
  })

  it('maxEventTs 空表返回 0', () => {
    expect(maxEventTs(db, 'codex')).toBe(0)
  })

  it('briefing 保存与读取最新', () => {
    expect(latestBriefing(db)).toBeNull()
    saveBriefing(db, '{"a":1}', '第一份', 100, true)
    saveBriefing(db, '{"a":2}', '第二份', 200, false)
    const b = latestBriefing(db)
    expect(b?.content).toBe('第二份')
    expect(b?.generatedAt).toBe(200)
  })

  it('订阅表增删改查', () => {
    expect(listSubscriptions(db)).toEqual([])
    const created = insertSubscription(db, {
      tool: 'claude',
      plan: 'Max 5x',
      amount: 100,
      currency: 'USD',
      cycle: 'monthly',
      startedOn: '2026-06',
      endedOn: null,
    })
    expect(created.id).toBeGreaterThan(0)
    expect(listSubscriptions(db)).toHaveLength(1)

    const updated = updateSubscription(db, created.id, { amount: 200, endedOn: '2026-08' })
    expect(updated?.amount).toBe(200)
    expect(updated?.endedOn).toBe('2026-08')
    expect(updated?.plan).toBe('Max 5x') // 未传的字段保持不变

    expect(updateSubscription(db, 9999, { amount: 1 })).toBeNull()
    expect(getSubscription(db, created.id)?.amount).toBe(200)
    expect(deleteSubscription(db, created.id)).toBe(true)
    expect(deleteSubscription(db, created.id)).toBe(false)
    expect(listSubscriptions(db)).toEqual([])
  })

  it('endedOn 显式传 null 可恢复为仍在订阅', () => {
    const s = insertSubscription(db, {
      tool: 'codex',
      plan: '',
      amount: 20,
      currency: 'USD',
      cycle: 'monthly',
      startedOn: '2026-03',
      endedOn: '2026-05',
    })
    expect(updateSubscription(db, s.id, { endedOn: null })?.endedOn).toBeNull()
  })

  it('seedSubscriptions 只在空表时写入，二次调用不重复', () => {
    seedSubscriptions(db)
    const first = listSubscriptions(db)
    expect(first).toHaveLength(3)
    expect(first.map((s) => s.tool).sort()).toEqual(['claude', 'codex', 'gemini'])
    // 不预填金额：预填等于替用户断言他买的是哪一档，而它是回本倍数的分母
    expect(first.every((s) => s.amount === 0)).toBe(true)
    seedSubscriptions(db)
    expect(listSubscriptions(db)).toHaveLength(3)
  })

  it('用户删光种子订阅后，重新调用 seedSubscriptions 不会复活', () => {
    seedSubscriptions(db)
    for (const s of listSubscriptions(db)) deleteSubscription(db, s.id)
    expect(listSubscriptions(db)).toHaveLength(0)
    seedSubscriptions(db)
    expect(listSubscriptions(db)).toHaveLength(0)
  })

  it('已有库升级路径：表里已有 1 条订阅但无 meta 标记，seedSubscriptions 不重复播种，且此后删光也不会复活', () => {
    insertSubscription(db, {
      tool: 'claude',
      plan: '',
      amount: 100,
      currency: 'USD',
      cycle: 'monthly',
      startedOn: '2026-06',
      endedOn: null,
    })
    seedSubscriptions(db)
    expect(listSubscriptions(db)).toHaveLength(1)

    for (const s of listSubscriptions(db)) deleteSubscription(db, s.id)
    expect(listSubscriptions(db)).toHaveLength(0)
    seedSubscriptions(db)
    expect(listSubscriptions(db)).toHaveLength(0)
  })

  it('eventTokenGroupsByMonth 按本地月份 + 工具 + 模型分组', () => {
    // 用本地时间构造，避开时区把事件甩到隔壁月
    const june = Math.floor(new Date(2026, 5, 20, 12, 0, 0).getTime() / 1000)
    const july = Math.floor(new Date(2026, 6, 2, 12, 0, 0).getTime() / 1000)
    // 跨月边界的两条：本地时间刚好在月末/月初，用来真正区分 UTC 与本地时区
    // （任何现实时区下，月中正午的事件在 UTC 和本地时间里都属于同一个月，
    // 测不出 SQL 里 'localtime' 转换是否生效）
    const juneEdge = Math.floor(new Date(2026, 5, 30, 23, 30, 0).getTime() / 1000)
    const julyEdge = Math.floor(new Date(2026, 6, 1, 0, 30, 0).getTime() / 1000)
    insertEvents(db, [
      event({ dedupeKey: 'j1', ts: june, model: 'claude-opus-4-8', inputTokens: 10 }),
      event({ dedupeKey: 'j2', ts: june, model: 'claude-opus-4-8', inputTokens: 20 }),
      event({ dedupeKey: 'j3', ts: july, model: 'claude-opus-4-8', inputTokens: 5 }),
      event({ dedupeKey: 'j4', ts: july, tool: 'codex', model: 'gpt-5.5', inputTokens: 7 }),
      event({ dedupeKey: 'j5', ts: juneEdge, model: 'claude-opus-4-8', inputTokens: 1 }),
      event({ dedupeKey: 'j6', ts: julyEdge, model: 'claude-opus-4-8', inputTokens: 2 }),
    ])
    const rows = eventTokenGroupsByMonth(db)
    const juneRow = rows.find((r) => r.month === '2026-06' && r.tool === 'claude')
    expect(juneRow?.inputTokens).toBe(31) // 10 + 20 + 1（月末 23:30 那条归入 6 月）
    const julyClaude = rows.find((r) => r.month === '2026-07' && r.tool === 'claude')
    expect(julyClaude?.inputTokens).toBe(7) // 5 + 2（月初 00:30 那条归入 7 月）
    const julyCodex = rows.find((r) => r.month === '2026-07' && r.tool === 'codex')
    expect(julyCodex?.inputTokens).toBe(7)
  })

  it('eventTokenGroupsByDay 按本地日期分组，跨午夜不串天', () => {
    // 本地 23:30 与次日 00:30。在 UTC+8 下这两条的 UTC 日期都是同一天，
    // 只有 'localtime' 真正生效才会被分到相邻两天——去掉 SQL 里的
    // 'localtime' 这条断言就会挂，不是摆设。
    const lateNight = Math.floor(new Date(2026, 5, 22, 23, 30, 0).getTime() / 1000)
    const earlyMorning = Math.floor(new Date(2026, 5, 23, 0, 30, 0).getTime() / 1000)
    insertEvents(db, [
      event({ dedupeKey: 'd1', ts: lateNight, model: 'claude-opus-4-8', inputTokens: 10 }),
      event({ dedupeKey: 'd2', ts: earlyMorning, model: 'claude-opus-4-8', inputTokens: 20 }),
      event({ dedupeKey: 'd3', ts: earlyMorning, tool: 'codex', model: 'gpt-5.5', inputTokens: 3 }),
    ])
    const rows = eventTokenGroupsByDay(db, 0)
    expect(rows.find((r) => r.date === '2026-06-22')?.inputTokens).toBe(10)
    expect(rows.find((r) => r.date === '2026-06-23' && r.tool === 'claude')?.inputTokens).toBe(20)
    expect(rows.find((r) => r.date === '2026-06-23' && r.tool === 'codex')?.inputTokens).toBe(3)
  })

  it('eventTokenGroupsByDay 遵守 sinceTs，早于窗口的事件不计入', () => {
    const old = Math.floor(new Date(2026, 5, 1, 12, 0, 0).getTime() / 1000)
    const recent = Math.floor(new Date(2026, 5, 23, 12, 0, 0).getTime() / 1000)
    insertEvents(db, [
      event({ dedupeKey: 'o1', ts: old, inputTokens: 999 }),
      event({ dedupeKey: 'r1', ts: recent, inputTokens: 5 }),
    ])
    const rows = eventTokenGroupsByDay(db, recent - 86400)
    expect(rows.map((r) => r.date)).toEqual(['2026-06-23'])
    expect(rows[0].inputTokens).toBe(5)
  })

  it('firstEventTsByTool 返回每工具最早时间戳，无数据的工具不出现', () => {
    insertEvents(db, [
      event({ dedupeKey: 'a', ts: 500 }),
      event({ dedupeKey: 'b', ts: 200 }),
      event({ dedupeKey: 'c', ts: 900, tool: 'codex' }),
    ])
    const first = firstEventTsByTool(db)
    expect(first.claude).toBe(200)
    expect(first.codex).toBe(900)
    expect(first.gemini).toBeUndefined()
  })
})
