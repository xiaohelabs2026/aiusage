import type { FileCategory } from '@/lib/fileCategory'
import type { FileCursorStore } from '@/lib/fileCursor'

export type ToolId = 'claude' | 'codex' | 'gemini'
export type WindowKind = '5h' | '7d'

export interface WindowStatus {
  kind: WindowKind
  usedPercent: number
  resetsAt: number | null
}

export interface ToolStatus {
  tool: ToolId
  connected: boolean
  windows: WindowStatus[]
  error?: string
  capturedAt: number
  stale?: boolean // true 表示实时接口暂时不可用，展示的是回退的历史数据
  /**
   * 非错误的补充说明。用于「连得上、但这个工具本身就不提供额度数据」这种情况——
   * 塞进 error 会让它在界面上显示成故障，而它并不是。
   */
  note?: string
}

export interface UsageEvent {
  tool: ToolId
  ts: number
  model: string
  project: string
  inputTokens: number // 未缓存的常规输入 token
  cacheWriteTokens: number // 缓存写入（Claude cache creation；Codex 无，为 0）
  cacheReadTokens: number // 缓存读取（Claude cache read；Codex cached input）
  outputTokens: number
  dedupeKey: string
}

/**
 * 一次成功的文件改动。
 *
 * 与 UsageEvent 是两回事：那个记的是花了多少 token，这个记的是往文件里写进了多少行。
 * 一次编辑一条；Codex 的一次 patch 可能同时动多个文件，按文件拆成多条。
 */
export interface CodeEdit {
  tool: ToolId
  ts: number
  project: string
  filePath: string
  category: FileCategory
  added: number
  removed: number
  dedupeKey: string
}

export interface Adapter {
  tool: ToolId
  fetchStatus(): Promise<ToolStatus>
  /**
   * cursors 记的是每个会话文件上次读到了第几个字节，只读增量那一段。
   * 省略时退回整读——不丢数据，只是每轮把活跃会话从头啃一遍。
   */
  collectEvents(sinceTs: number, cursors?: FileCursorStore): Promise<UsageEvent[]>
  // 拉取状态的最小间隔（秒）。走网络、会被限流的适配器（Claude usage 接口）设大值；
  // 读本地文件、成本几乎为零的适配器（Codex/Gemini）留空 = 每轮都刷。
  statusPollSeconds?: number
}

export type BillingCycle = 'monthly' | 'yearly'

export interface Subscription {
  id: number
  tool: ToolId
  plan: string // 套餐名，如 'Max 5x'；可为空字符串
  amount: number // 该周期的付款金额
  currency: string // v1 仅 'USD'
  cycle: BillingCycle
  startedOn: string // 'YYYY-MM' 生效月（含）
  endedOn: string | null // 'YYYY-MM' 结束月（含）；null = 仍在订阅
}

export type SubscriptionInput = Omit<Subscription, 'id'>
