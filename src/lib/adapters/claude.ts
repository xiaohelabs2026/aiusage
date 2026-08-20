import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import { collectClaudeEvents } from '@/lib/adapters/claude-events'
import type { FileCursorStore } from '@/lib/fileCursor'
import type { Adapter, ToolStatus, WindowStatus } from '@/lib/types'

const execFileAsync = promisify(execFile)

/**
 * Claude 状态适配器。
 *
 * 额度来源完全由环境变量提供，仓库里不写死任何接口地址、凭证存放位置或请求头——
 * 这些属于部署环境的事，不同机器、不同登录方式都不一样，写死在代码里既不通用，
 * 也把本该由部署者自己掌握的细节固化进了公开仓库：
 *
 *   AIUSAGE_CLAUDE_USAGE_URL      额度接口地址
 *   AIUSAGE_CLAUDE_TOKEN_CMD      一条把访问令牌打印到 stdout 的 shell 命令
 *   AIUSAGE_CLAUDE_USAGE_HEADERS  附加请求头，JSON 对象，选填
 *
 * 前两个缺任意一个，就只做本地日志采集：token、成本、代码产出统计全都照常，
 * 只有额度窗口空着。这是「没配」不是「故障」，所以走 note 而不是 error——
 * 写进 error 会让界面把它显示成红色告警，而它并不是。
 */

/** 令牌命令的超时。命令挂住会拖死整轮采集，必须有上限。 */
export const TOKEN_CMD_TIMEOUT_MS = 10_000

/**
 * 单次额度请求的上限。fetch 默认不超时，连接卡住就是无限期挂着——
 * 采集主循环每 60 秒一拍，一个挂死的请求会让这个工具的状态永远停在上一次。
 */
export const USAGE_TIMEOUT_MS = 15_000

interface UsageWindow {
  utilization?: unknown
  resets_at?: unknown
}

function toUnixSeconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value)
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000)
  }
  return null
}

function parseWindow(kind: WindowStatus['kind'], raw: unknown): WindowStatus | null {
  if (typeof raw !== 'object' || raw === null) return null
  const w = raw as UsageWindow
  if (typeof w.utilization !== 'number') return null
  return { kind, usedPercent: w.utilization, resetsAt: toUnixSeconds(w.resets_at) }
}

export function parseUsageResponse(json: unknown): WindowStatus[] {
  if (typeof json !== 'object' || json === null) return []
  const body = json as { five_hour?: unknown; seven_day?: unknown }
  return [parseWindow('5h', body.five_hour), parseWindow('7d', body.seven_day)].filter(
    (w): w is WindowStatus => w !== null,
  )
}

/**
 * 解析 AIUSAGE_CLAUDE_USAGE_HEADERS。配错了要看得见，所以抛错而不是静默当空对象——
 * 静默忽略的话，表现只是额度一直取不到，人得翻半天才想到是这个变量写错了。
 */
export function parseUsageHeaders(raw: string | undefined): Record<string, string> {
  if (!raw || raw.trim() === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('AIUSAGE_CLAUDE_USAGE_HEADERS 不是合法 JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('AIUSAGE_CLAUDE_USAGE_HEADERS 必须是 JSON 对象')
  }
  const entries = Object.entries(parsed)
  const bad = entries.find(([, v]) => typeof v !== 'string')
  if (bad) throw new Error(`AIUSAGE_CLAUDE_USAGE_HEADERS 的 ${bad[0]} 不是字符串`)
  return Object.fromEntries(entries) as Record<string, string>
}

/**
 * 按配置的命令取令牌。命令内容由部署者自己决定，仓库不预设凭证放在哪、怎么取。
 */
export function createCommandTokenReader(command: string): () => Promise<string> {
  return async () => {
    try {
      const { stdout } = await execFileAsync('/bin/sh', ['-c', command], {
        timeout: TOKEN_CMD_TIMEOUT_MS,
      })
      const token = stdout.trim()
      if (!token) throw new Error('命令没有输出任何内容')
      return token
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`AIUSAGE_CLAUDE_TOKEN_CMD 取令牌失败：${detail}`)
    }
  }
}

/** 带状态码的接口错误。退避策略要按状态码分流，靠字符串里搜 "429" 太脆。 */
export class UsageHttpError extends Error {
  constructor(readonly status: number) {
    super(`额度接口返回 HTTP ${status}`)
    this.name = 'UsageHttpError'
  }
}

async function fetchUsageJson(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number = USAGE_TIMEOUT_MS,
): Promise<unknown> {
  // no-store：Next.js 会包裹全局 fetch，这个接口是实时额度，任何缓存都不能要
  const res = await fetch(url, {
    headers,
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) throw new UsageHttpError(res.status)
  return res.json()
}

export const __testing = { fetchUsageJson }

/** 取出 HTTP 状态码。注入的 fetchJson 可能只抛普通 Error，退回按消息解析。 */
function httpStatusOf(error: unknown): number | null {
  if (error instanceof UsageHttpError) return error.status
  const message = error instanceof Error ? error.message : String(error)
  const matched = /HTTP (\d{3})/.exec(message)
  return matched ? Number(matched[1]) : null
}

export interface ClaudeAdapterDeps {
  readToken: () => Promise<string>
  fetchJson: (url: string, headers: Record<string, string>) => Promise<unknown>
  now: () => number
  claudeBaseDir?: string
  /** 额度接口地址。留空 = 未配置额度来源，适配器只采集本地日志，不打任何接口 */
  usageUrl?: string
  /** 额度接口的附加请求头 */
  usageHeaders?: Record<string, string>
  /** 环境变量配错时的说明，原样透出给界面，免得人对着空额度猜半天 */
  configError?: string
}

const MAX_BACKOFF_SECONDS = 900 // 退避上限 15 分钟
const STATUS_POLL_SECONDS = 300 // 额度接口账号级共享、易 429，最多 5 分钟拉一次

/**
 * 401/403 的固定重试间隔，不参与指数增长。
 *
 * 令牌失效只会在 Claude Code 刷新凭证的那一刻恢复，退避再久也帮不上忙，
 * 反而会让「已经修好」的状态迟迟不被发现。线上真实故障：令牌过夜失效，
 * failCount 一路涨到退避上限；早上 Claude Code 刷新了令牌、手工请求已经 200，
 * 采集器却还锁在 15 分钟退避里，菜单栏白白显示了十几分钟「停」。
 * 认证失败不像限流那样受配额惩罚，每分钟探一次是安全的。
 */
const AUTH_RETRY_SECONDS = 60

const AUTH_HINT =
  'Claude 登录令牌被拒绝——Claude Code 下次刷新令牌后会自动恢复；若长时间不恢复，在终端跑一次 claude 重新登录'

const NOT_CONFIGURED_NOTE =
  '未配置额度来源（AIUSAGE_CLAUDE_USAGE_URL / AIUSAGE_CLAUDE_TOKEN_CMD），token、成本与代码产出不受影响'

interface Backoff {
  wait: number
  /** 退避期内显示给用户的原因，必须和真实失败原因一致 */
  reason: string
}

function backoffFor(status: number | null, failCount: number): Backoff {
  if (status === 401 || status === 403) {
    return { wait: AUTH_RETRY_SECONDS, reason: '登录令牌失效' }
  }
  const base = status === 429 ? 120 : 30
  const wait = Math.min(base * 2 ** (failCount - 1), MAX_BACKOFF_SECONDS)
  return { wait, reason: status === 429 ? '额度接口限流' : '额度接口调用失败' }
}

/** 本地有会话日志就说明这个工具在用，跟额度配没配没关系 */
function hasLocalSessions(baseDir: string): boolean {
  try {
    return fs.readdirSync(path.join(baseDir, 'projects')).length > 0
  } catch {
    return false
  }
}

export function createClaudeAdapter(deps: ClaudeAdapterDeps): Adapter {
  const baseDir = deps.claudeBaseDir ?? path.join(os.homedir(), '.claude')
  const usageUrl = deps.usageUrl ?? ''
  const usageHeaders = deps.usageHeaders ?? {}
  // 额度接口限流是账号级共享的（Claude Code 自身也在打），失败后指数退避 + 抖动，避免继续轰接口
  let backoffUntil = 0
  let failCount = 0
  let backoffReason = ''

  return {
    tool: 'claude',
    statusPollSeconds: STATUS_POLL_SECONDS,
    async fetchStatus(): Promise<ToolStatus> {
      const capturedAt = deps.now()

      // 没配额度来源 ≠ 这个工具停了。本地有日志就如实说它在用，
      // 额度留空并说明原因——一律报「停」等于在报假状态。
      if (!usageUrl) {
        return {
          tool: 'claude',
          connected: hasLocalSessions(baseDir),
          windows: [],
          note: deps.configError ? `${deps.configError}；${NOT_CONFIGURED_NOTE}` : NOT_CONFIGURED_NOTE,
          capturedAt,
        }
      }

      if (capturedAt < backoffUntil) {
        // 原因照抄上一次真实失败：这条分支以前写死「限流中」，于是 401 也被
        // 报成限流，菜单栏在「HTTP 401」和「限流中」之间来回跳，两种说法还打架
        return {
          tool: 'claude',
          connected: false,
          windows: [],
          error: `${backoffReason}，退避重试（约 ${backoffUntil - capturedAt}s 后）`,
          capturedAt,
        }
      }
      try {
        const token = await deps.readToken()
        const json = await deps.fetchJson(usageUrl, {
          ...usageHeaders,
          Authorization: `Bearer ${token}`,
        })
        const windows = parseUsageResponse(json)
        if (windows.length === 0) {
          return { tool: 'claude', connected: false, windows: [], error: '额度响应无可用窗口', capturedAt }
        }
        failCount = 0
        backoffUntil = 0
        backoffReason = ''
        return { tool: 'claude', connected: true, windows, capturedAt }
      } catch (error) {
        const status = httpStatusOf(error)
        const message = error instanceof Error ? error.message : String(error)
        failCount += 1
        const { wait, reason } = backoffFor(status, failCount)
        backoffReason = reason
        backoffUntil = capturedAt + wait + Math.floor(Math.random() * 15)
        return {
          tool: 'claude',
          connected: false,
          windows: [],
          // 裸的「HTTP 401」不告诉人该干什么，而这恰恰是最常见的一种失败
          error: status === 401 || status === 403 ? `${AUTH_HINT}（HTTP ${status}）` : message,
          capturedAt,
        }
      }
    },
    collectEvents(sinceTs: number, cursors?: FileCursorStore) {
      return collectClaudeEvents(baseDir, sinceTs, cursors)
    },
  }
}

/** 从环境变量读额度来源。两个必填项缺任一就是「未配置」，不算错误。 */
export function readUsageConfigFromEnv(env: Record<string, string | undefined> = process.env): {
  usageUrl: string
  usageHeaders: Record<string, string>
  tokenCmd: string
  configError?: string
} {
  const usageUrl = env.AIUSAGE_CLAUDE_USAGE_URL?.trim() ?? ''
  const tokenCmd = env.AIUSAGE_CLAUDE_TOKEN_CMD?.trim() ?? ''
  if (!usageUrl || !tokenCmd) return { usageUrl: '', usageHeaders: {}, tokenCmd: '' }
  try {
    return { usageUrl, tokenCmd, usageHeaders: parseUsageHeaders(env.AIUSAGE_CLAUDE_USAGE_HEADERS) }
  } catch (error) {
    // 配了但配错：降级成「未配置」，同时把原因带出去，别让人对着空额度猜
    const configError = error instanceof Error ? error.message : String(error)
    return { usageUrl: '', usageHeaders: {}, tokenCmd: '', configError }
  }
}

const envConfig = readUsageConfigFromEnv()

export const claudeAdapter: Adapter = createClaudeAdapter({
  readToken: createCommandTokenReader(envConfig.tokenCmd),
  fetchJson: fetchUsageJson,
  now: () => Math.floor(Date.now() / 1000),
  usageUrl: envConfig.usageUrl,
  usageHeaders: envConfig.usageHeaders,
  configError: envConfig.configError,
})
