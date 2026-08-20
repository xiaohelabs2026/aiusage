import { afterEach, describe, expect, it } from 'vitest'
import { claudeTrustedSinceDate, claudeTrustedSinceTs } from '@/lib/dataTrust'
import {
  createDb,
  eventTokenGroups,
  eventTokenGroupsByDay,
  eventTokenGroupsByMonth,
  eventTotals,
  firstEventTsByTool,
  insertEvents,
  maxEventTs,
} from '@/lib/db'
import type { UsageEvent } from '@/lib/types'

// 这条边界默认关闭，用例各自开启，用完还原。
const ENV = 'AIUSAGE_CLAUDE_TRUSTED_SINCE'
const original = process.env[ENV]
afterEach(() => {
  if (original === undefined) delete process.env[ENV]
  else process.env[ENV] = original
})

const at = (iso: string) => Math.floor(new Date(iso).getTime() / 1000)

const event = (over: Partial<UsageEvent>): UsageEvent => ({
  tool: 'claude',
  ts: at('2026-04-27T10:00:00'),
  model: 'claude-opus-4-8',
  project: 'demo',
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 100,
  dedupeKey: 'k1',
  ...over,
})

describe('claudeTrustedSinceTs', () => {
  it('默认不设限——这条边界描述的是某台机器的事故，别人的历史数据不该凭空消失', () => {
    delete process.env[ENV]
    expect(claudeTrustedSinceDate()).toBe('')
    expect(claudeTrustedSinceTs()).toBe(0)
  })

  it('由环境变量显式开启', () => {
    process.env[ENV] = '2020-01-01'
    expect(claudeTrustedSinceDate()).toBe('2020-01-01')
    expect(claudeTrustedSinceTs()).toBe(at('2020-01-01T00:00:00'))
  })

  it('填了乱码按未设置处理，而不是拿个猜出来的日期去裁用户的数据', () => {
    process.env[ENV] = 'not-a-date'
    expect(claudeTrustedSinceTs()).toBe(0)
    // 格式对但日期不存在，也要拦住
    process.env[ENV] = '2026-13-99'
    expect(claudeTrustedSinceTs()).toBe(0)
  })
})

describe('可信区间过滤', () => {
  const seed = () => {
    process.env[ENV] = '2026-04-27'
    const db = createDb(':memory:')
    insertEvents(db, [
      // 早于可信起始日的 claude 数据：去重键当年用的是 uuid，成本整体虚高
      event({ dedupeKey: 'old', ts: at('2026-03-02T10:00:00'), outputTokens: 999 }),
      // 可信区间内的 claude 数据
      event({ dedupeKey: 'new', ts: at('2026-04-27T10:00:00'), outputTokens: 100 }),
      // 同样早，但 codex 的去重键是「文件名+行号」，本来就没问题，必须保留
      event({ dedupeKey: 'codex-old', tool: 'codex', ts: at('2026-03-02T10:00:00'), outputTokens: 7 }),
    ])
    return db
  }

  it('eventTokenGroups 滤掉可信起始日之前的 claude，但不动 codex', () => {
    const rows = eventTokenGroups(seed(), 0)
    const claude = rows.filter((r) => r.tool === 'claude')
    expect(claude).toHaveLength(1)
    expect(claude[0].outputTokens).toBe(100) // 不含那条 999
    expect(rows.find((r) => r.tool === 'codex')?.outputTokens).toBe(7)
  })

  it('eventTokenGroupsByDay / ByMonth / eventTotals 用同一条边界', () => {
    const db = seed()
    expect(eventTokenGroupsByDay(db, 0).some((r) => r.date === '2026-03-02' && r.tool === 'claude')).toBe(false)
    expect(eventTokenGroupsByMonth(db).some((r) => r.month === '2026-05' && r.tool === 'claude')).toBe(false)
    expect(eventTotals(db, 0, 'tool').find((t) => t.key === 'claude')?.outputTokens).toBe(100)
  })

  it('firstEventTsByTool 报的是可信起点，不是那批脏数据的起点', () => {
    const first = firstEventTsByTool(seed())
    expect(first.claude).toBe(at('2026-04-27T10:00:00'))
    expect(first.codex).toBe(at('2026-03-02T10:00:00'))
  })

  it('未设置边界时一条都不滤——clone 下来直接跑，历史数据必须原样在', () => {
    delete process.env[ENV]
    const db = createDb(':memory:')
    insertEvents(db, [event({ dedupeKey: 'ancient', ts: at('2020-01-01T10:00:00'), outputTokens: 42 })])
    expect(eventTokenGroups(db, 0).find((r) => r.tool === 'claude')?.outputTokens).toBe(42)
  })

  it('maxEventTs 不受过滤影响——它是采集器的续读位点，滤了会导致无限重读', () => {
    process.env[ENV] = '2027-01-01' // 边界设到未来，所有数据都在可信区间外
    const db = createDb(':memory:')
    insertEvents(db, [event({ dedupeKey: 'x', ts: at('2026-04-27T10:00:00') })])
    expect(maxEventTs(db, 'claude')).toBe(at('2026-04-27T10:00:00'))
    expect(eventTokenGroups(db, 0)).toHaveLength(0) // 统计确实滤掉了
  })
})
