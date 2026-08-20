import { claudeAdapter } from '@/lib/adapters/claude'
import { createClaudeEditSource } from '@/lib/adapters/claude-edits'
import {
  collectClaudeSubagentBacklog,
  defaultClaudeBaseDir,
} from '@/lib/adapters/claude-events'
import { codexAdapter } from '@/lib/adapters/codex'
import { createCodexEditSource } from '@/lib/adapters/codex-edits'
import { createGeminiEditSource } from '@/lib/adapters/gemini-edits'
import { geminiAdapter } from '@/lib/adapters/gemini'
import { collectEditsOnce, type EditSource } from '@/lib/editsCollector'
import {
  createFileCursorStore,
  getDb,
  insertEvents,
  insertSnapshots,
  latestBriefing,
  maxEventTs,
  readMeta,
  seedSubscriptions,
  writeMeta,
  type Db,
} from '@/lib/db'
import type { Adapter, ToolStatus, UsageEvent } from '@/lib/types'

const POLL_INTERVAL_MS = 60_000 // 主循环节拍：本地日志解析每分钟一次

export interface Collector {
  runOnce(): Promise<void>
  getLiveStatuses(): ToolStatus[]
}

export interface CollectorDeps {
  db: Db
  adapters: Adapter[]
  /** 代码产出的采集来源。留空表示这一轮不采代码改动（测试里常这么用）。 */
  editSources?: EditSource[]
  /** 一次性补采历史遗漏的用量。跑成功一次后由 meta 里的标记永久跳过。 */
  backlogOnce?: () => Promise<UsageEvent[]>
  now?: () => number
}

/** 补采完成标记。删掉它就会重跑一次——入库按 message.id 去重，重跑无害。 */
export const BACKLOG_DONE_KEY = 'claude_subagent_events_backfilled'

export function createCollector(deps: CollectorDeps): Collector {
  const live = new Map<string, ToolStatus>()
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000))
  // 每个工具各自的上次拉状态时间；0 表示从未拉取，首轮必拉
  const lastStatusAt = new Map<string, number>()
  // 上一轮还在跑就跳过这一拍。主循环是固定 60 秒的 setInterval，而 Claude 的
  // usage 调用走网络：网络一慢，一轮跑不完下一拍就又进来，请求越堆越多——
  // 最该退避的时候反而在加压。
  let running = false

  return {
    async runOnce() {
      if (running) return
      running = true
      try {
        await runCycle()
      } finally {
        // 必须放在 finally：某一轮抛错就把闸门永久锁死，采集器再也不会跑了
        running = false
      }
    },
    getLiveStatuses() {
      return Array.from(live.values())
    },
  }

  async function runCycle(): Promise<void> {
    const tick = now()
      // 补采排在最前：它只跑一次，跑不成也不能影响常规采集，所以自带 try
      if (deps.backlogOnce && !readMeta(deps.db, BACKLOG_DONE_KEY)) {
        try {
          const events = await deps.backlogOnce()
          if (events.length > 0) insertEvents(deps.db, events)
          // 标记只在成功后写：失败就让下一轮再试，而不是把缺口永久固化
          writeMeta(deps.db, BACKLOG_DONE_KEY, '1')
        } catch (error) {
          console.error('历史用量补采失败:', error)
        }
      }
      for (const adapter of deps.adapters) {
        // 节流按工具区分：走网络的 Claude 设 statusPollSeconds=300，
        // 读本地文件的 Codex/Gemini 未设 = 0 = 每轮都刷
        const interval = adapter.statusPollSeconds ?? 0
        const dueForStatus = tick - (lastStatusAt.get(adapter.tool) ?? 0) >= interval
        try {
          if (dueForStatus) {
            const status = await adapter.fetchStatus()
            live.set(adapter.tool, status)
            if (status.connected && !status.stale && status.windows.length > 0) {
              insertSnapshots(deps.db, [status])
            }
            lastStatusAt.set(adapter.tool, tick)
          }
          const since = maxEventTs(deps.db, adapter.tool)
          // 每个工具一个 scope：会话文件的字节进度按工具分开记
          const events = await adapter.collectEvents(
            since,
            createFileCursorStore(deps.db, `events:${adapter.tool}`),
          )
          if (events.length > 0) insertEvents(deps.db, events)
        } catch (error) {
          live.set(adapter.tool, {
            tool: adapter.tool,
            connected: false,
            windows: [],
            error: error instanceof Error ? error.message : String(error),
            capturedAt: now(),
          })
        }
      }

    // 代码改动的采集和 token 采集互不依赖：它走自己的 mtime 游标，
    // 失败也不该影响上面已经拿到的用量数据
    if (deps.editSources?.length) {
      try {
        await collectEditsOnce(deps.db, deps.editSources)
      } catch (error) {
        console.error('代码产出采集失败:', error)
      }
    }
  }
}

const globalForCollector = globalThis as unknown as {
  __aiusageCollector?: Collector
  __aiusageCollectorStarted?: boolean
}

export function getCollector(): Collector {
  if (!globalForCollector.__aiusageCollector) {
    globalForCollector.__aiusageCollector = createCollector({
      db: getDb(),
      adapters: [claudeAdapter, codexAdapter, geminiAdapter],
      // Gemini 走 Antigravity 的会话库，与另外两个的 jsonl 是两套格式
      editSources: [createClaudeEditSource(), createCodexEditSource(), createGeminiEditSource()],
      backlogOnce: () => collectClaudeSubagentBacklog(defaultClaudeBaseDir()),
    })
  }
  return globalForCollector.__aiusageCollector
}

/** 简报最短重生成间隔 */
const BRIEFING_INTERVAL_SECONDS = 3600

/**
 * 该不该重新生成简报——只看上一份的生成时刻，不看跑了多少轮。
 *
 * 原来按「第 60 轮」触发，隐含假设「60 轮 = 60 分钟」，而 setInterval 在
 * 系统睡眠期间根本不触发。实测：机器 8/1 20:31 之后整夜睡眠，早上开盖时
 * 简报已经 12.5 小时没更新，页面顶着过期横幅，而轮次计数才刚往前挪一格。
 * 改看时间差之后，唤醒后的第一轮就会发现超时并补上。
 *
 * 顺带治好另一个毛病：原来第 1 轮无条件生成，于是每次重启服务都白烧一次
 * 模型调用，哪怕上一份是一分钟前刚生成的。
 */
export function briefingIsDue(lastGeneratedAt: number | null, now: number): boolean {
  if (lastGeneratedAt === null) return true
  return now - lastGeneratedAt >= BRIEFING_INTERVAL_SECONDS
}

export function startCollector(): void {
  if (globalForCollector.__aiusageCollectorStarted) return
  globalForCollector.__aiusageCollectorStarted = true
  const collector = getCollector()
  seedSubscriptions(getDb())

  const maybeBrief = async () => {
    const now = Math.floor(Date.now() / 1000)
    if (!briefingIsDue(latestBriefing(getDb())?.generatedAt ?? null, now)) return
    const { generateBriefing } = await import('@/lib/briefing')
    await generateBriefing(getDb(), now)
  }

  const cycle = async () => {
    await collector.runOnce()
    // 生成失败已在 generateBriefing 内部兜底并入库，这里只兜住意外抛出，
    // 不能让它把主循环带崩
    await maybeBrief().catch((error) => console.error('简报调度失败:', error))
  }
  void cycle()
  setInterval(() => void cycle(), POLL_INTERVAL_MS)
}
