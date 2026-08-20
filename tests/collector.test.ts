import { describe, expect, it } from 'vitest'
import { createDb, insertEvents, latestSnapshots, maxEventTs, readMeta, writeMeta } from '@/lib/db'
import { BACKLOG_DONE_KEY, briefingIsDue, createCollector } from '@/lib/collector'
import type { Adapter, ToolStatus, UsageEvent } from '@/lib/types'

const NOW = 1_784_000_000

const fakeAdapter = (
  tool: ToolStatus['tool'],
  over: Partial<{
    status: Partial<ToolStatus>
    events: UsageEvent[]
    failStatus: boolean
    receivedSince: number[]
  }> = {},
): Adapter => ({
  tool,
  async fetchStatus() {
    if (over.failStatus) throw new Error('boom')
    return {
      tool,
      connected: true,
      windows: [{ kind: '5h', usedPercent: 12, resetsAt: NOW + 600 }],
      capturedAt: NOW,
      ...over.status,
    }
  },
  async collectEvents(sinceTs) {
    over.receivedSince?.push(sinceTs)
    return over.events ?? []
  },
})

describe('collector', () => {
  it('一轮采集：快照落库、事件增量、getLiveStatuses 返回全部工具', async () => {
    const db = createDb(':memory:')
    insertEvents(db, [
      {
        tool: 'claude',
        ts: 500,
        model: 'm',
        project: 'p',
        inputTokens: 1,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 1,
        dedupeKey: 'claude:seed',
      },
    ])
    const receivedSince: number[] = []
    const claudeEvents: UsageEvent[] = [
      {
        tool: 'claude',
        ts: 900,
        model: 'm',
        project: 'p',
        inputTokens: 10,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 5,
        dedupeKey: 'claude:new',
      },
    ]
    const collector = createCollector({
      db,
      adapters: [
        fakeAdapter('claude', { events: claudeEvents, receivedSince }),
        fakeAdapter('codex', { failStatus: true }),
        fakeAdapter('gemini', { status: { connected: false, windows: [] } }),
      ],
    })

    await collector.runOnce()

    expect(receivedSince).toEqual([500])
    expect(maxEventTs(db, 'claude')).toBe(900)
    const snaps = latestSnapshots(db)
    expect(snaps.some((s) => s.tool === 'claude')).toBe(true)

    const live = collector.getLiveStatuses()
    expect(live).toHaveLength(3)
    const codex = live.find((s) => s.tool === 'codex')
    expect(codex?.connected).toBe(false)
    expect(codex?.error).toContain('boom')
  })

  it('声明了 statusPollSeconds 的工具按较慢节奏拉状态，本地事件每轮都采集', async () => {
    const db = createDb(':memory:')
    let statusCalls = 0
    const receivedSince: number[] = []
    const adapter: Adapter = {
      tool: 'claude',
      statusPollSeconds: 300, // 走网络、易限流：5 分钟一次
      async fetchStatus() {
        statusCalls += 1
        return {
          tool: 'claude',
          connected: true,
          windows: [{ kind: '5h', usedPercent: 10, resetsAt: NOW + 600 }],
          capturedAt: NOW,
        }
      },
      async collectEvents(sinceTs) {
        receivedSince.push(sinceTs)
        return []
      },
    }
    let clock = NOW
    const collector = createCollector({ db, adapters: [adapter], now: () => clock })

    await collector.runOnce() // 首轮：拉状态
    clock = NOW + 60
    await collector.runOnce() // 60s 后：未到状态间隔，只采事件
    clock = NOW + 120
    await collector.runOnce() // 120s 后：仍未到

    expect(statusCalls).toBe(1) // 5 分钟内只拉一次状态
    expect(receivedSince).toHaveLength(3) // 事件每轮都采

    clock = NOW + 301
    await collector.runOnce() // 超过 5 分钟：再拉一次状态
    expect(statusCalls).toBe(2)
  })

  it('未声明 statusPollSeconds 的本地工具每轮都刷新状态', async () => {
    const db = createDb(':memory:')
    let statusCalls = 0
    const adapter: Adapter = {
      tool: 'codex', // 读本地文件，不设 statusPollSeconds
      async fetchStatus() {
        statusCalls += 1
        return {
          tool: 'codex',
          connected: true,
          windows: [{ kind: '7d', usedPercent: 1, resetsAt: NOW + 600 }],
          capturedAt: NOW,
        }
      },
      async collectEvents() {
        return []
      },
    }
    let clock = NOW
    const collector = createCollector({ db, adapters: [adapter], now: () => clock })

    await collector.runOnce()
    clock = NOW + 60
    await collector.runOnce()
    clock = NOW + 120
    await collector.runOnce()

    expect(statusCalls).toBe(3) // 每轮都拉，无节流
  })
})

describe('runOnce 的重入保护', () => {
  it('上一轮没跑完时跳过这一拍，不叠加', async () => {
    // 回归点：主循环是 setInterval(60s)，而 Claude 的 usage 调用走网络。
    // 网络一慢，一轮跑不完下一拍就又进来了，请求越堆越多——正是最该退避的时候
    // 反而在加压。
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let started = 0
    const slow: Adapter = {
      tool: 'claude',
      async fetchStatus() {
        started += 1
        await gate
        return { tool: 'claude', connected: true, windows: [], capturedAt: NOW }
      },
      collectEvents: async () => [],
    }
    const collector = createCollector({ db: createDb(':memory:'), adapters: [slow], now: () => NOW })

    const first = collector.runOnce()
    const second = collector.runOnce() // 第一轮还卡在网络里
    await second
    expect(started).toBe(1)

    release()
    await first
    expect(started).toBe(1)
  })

  it('上一轮结束后恢复正常轮询', async () => {
    const collector = createCollector({
      db: createDb(':memory:'),
      adapters: [fakeAdapter('codex')],
      now: () => NOW,
    })
    await collector.runOnce()
    await collector.runOnce()
    expect(collector.getLiveStatuses()).toHaveLength(1)
  })

  it('这一轮抛错也要把闸门放开，不能把采集器永久锁死', async () => {
    const collector = createCollector({
      db: createDb(':memory:'),
      adapters: [fakeAdapter('claude', { failStatus: true })],
      now: () => NOW,
    })
    await collector.runOnce()
    await collector.runOnce()
    // 锁没放开的话第二轮会被跳过，live 里就不会有这条错误状态
    expect(collector.getLiveStatuses()[0].connected).toBe(false)
  })
})

describe('一次性历史补采', () => {
  // 子代理的会话此前从未被扫过，而增量采集按 mtime 过滤——那些文件的 mtime
  // 早就老于游标，光把目录列举改成递归它们永远进不来，必须补采一次。

  const backlogEvent = (id: string): UsageEvent => ({
    tool: 'claude',
    ts: NOW - 86400,
    model: 'claude-opus-4-8',
    project: 'demo',
    inputTokens: 10,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 5,
    dedupeKey: `claude:${id}`,
  })

  it('第一轮跑补采并落库，之后不再跑', async () => {
    const db = createDb(':memory:')
    let calls = 0
    const collector = createCollector({
      db,
      adapters: [fakeAdapter('claude')],
      backlogOnce: async () => {
        calls += 1
        return [backlogEvent('b1')]
      },
      now: () => NOW,
    })

    await collector.runOnce()
    await collector.runOnce()
    await collector.runOnce()

    expect(calls).toBe(1)
    expect(readMeta(db, BACKLOG_DONE_KEY)).toBe('1')
    expect(maxEventTs(db, 'claude')).toBe(NOW - 86400)
  })

  it('标记已存在时直接跳过——重启不会反复扫全盘', async () => {
    const db = createDb(':memory:')
    writeMeta(db, BACKLOG_DONE_KEY, '1')
    let calls = 0
    const collector = createCollector({
      db,
      adapters: [fakeAdapter('claude')],
      backlogOnce: async () => {
        calls += 1
        return []
      },
      now: () => NOW,
    })
    await collector.runOnce()
    expect(calls).toBe(0)
  })

  it('补采失败不写标记、也不拖垮常规采集', async () => {
    // 写了标记就等于把缺口永久固化。失败要留给下一轮重试。
    const db = createDb(':memory:')
    const collector = createCollector({
      db,
      adapters: [fakeAdapter('codex', { events: [{ ...backlogEvent('c1'), tool: 'codex' }] })],
      backlogOnce: async () => {
        throw new Error('磁盘读不了')
      },
      now: () => NOW,
    })

    await collector.runOnce()

    expect(readMeta(db, BACKLOG_DONE_KEY)).toBeNull()
    // 常规采集照常完成
    expect(maxEventTs(db, 'codex')).toBe(NOW - 86400)
    expect(latestSnapshots(db).length).toBeGreaterThan(0)
  })

  it('不给 backlogOnce 时什么都不做', async () => {
    const db = createDb(':memory:')
    const collector = createCollector({ db, adapters: [fakeAdapter('claude')], now: () => NOW })
    await collector.runOnce()
    expect(readMeta(db, BACKLOG_DONE_KEY)).toBeNull()
  })
})

describe('briefingIsDue', () => {
  it('从没生成过就该生成', () => {
    expect(briefingIsDue(null, NOW)).toBe(true)
  })

  it('不足一小时不重复生成', () => {
    expect(briefingIsDue(NOW - 3599, NOW)).toBe(false)
  })

  it('满一小时就该生成', () => {
    expect(briefingIsDue(NOW - 3600, NOW)).toBe(true)
  })

  it('机器睡了一夜，醒来第一轮就补上', () => {
    // 真实故障：调度按「第 N 轮」算，而 setInterval 在睡眠期间根本不触发。
    // 8/1 20:31 之后断档，早上开盖时简报已经 12.5 小时没更新，页面顶着过期横幅。
    // 改看时间差之后，唤醒后的第一轮就会发现已经超时。
    expect(briefingIsDue(NOW - 12.5 * 3600, NOW)).toBe(true)
  })
})
