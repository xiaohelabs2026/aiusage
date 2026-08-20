import fs from 'fs'
import os from 'os'
import path from 'path'
import { createMemoryCursorStore, type FileCursorStore } from '@/lib/fileCursor'
import { forEachLineFrom } from '@/lib/jsonlStream'
import { advanceCursor, planTailScan } from '@/lib/tailScan'
import type { Adapter, ToolStatus, UsageEvent, WindowStatus } from '@/lib/types'

interface RateLimitWindow {
  used_percent?: number
  window_minutes?: number
  resets_at?: number
}

interface CodexLine {
  timestamp?: string
  type?: string
  payload?: {
    type?: string
    cwd?: string
    model?: string
    info?: {
      last_token_usage?: {
        input_tokens?: number
        cached_input_tokens?: number
        output_tokens?: number
      }
      total_token_usage?: unknown
    }
    rate_limits?: {
      primary?: RateLimitWindow | null
      secondary?: RateLimitWindow | null
    }
  }
}

function windowKind(minutes: number | undefined): WindowStatus['kind'] | null {
  if (minutes === 300) return '5h'
  if (minutes === 10080) return '7d'
  return null
}

function toWindowStatus(raw: RateLimitWindow | null | undefined): WindowStatus | null {
  if (!raw || typeof raw.used_percent !== 'number') return null
  const kind = windowKind(raw.window_minutes)
  if (!kind) return null
  return {
    kind,
    usedPercent: raw.used_percent,
    resetsAt: typeof raw.resets_at === 'number' ? raw.resets_at : null,
  }
}

export interface CodexParseResult {
  rateLimits: WindowStatus[] | null
  events: UsageEvent[]
}

/**
 * 只在文件开头出现的两个字段。
 *
 * 分片续读时必须带着走：项目名来自第一行的 session_meta，模型来自随后的
 * turn_context，从文件中间接着读的那些分片一个都看不到。不带的话不会报错，
 * 只会让这些事件的项目和模型全部退化成兜底值 'codex'。
 */
export interface CodexEventContext {
  project: string | null
  model: string | null
}

const NO_CONTEXT: CodexEventContext = { project: null, model: null }

function parseCodexLine(line: string): CodexLine | null {
  if (!line.trim()) return null
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

export interface CodexEventAccumulator {
  push(line: string): void
  context(): CodexEventContext
  result(): CodexParseResult
}

/**
 * 逐行攒 Codex 的用量事件。
 *
 * 做成累加器而不是纯函数，是因为增量读只拿得到文件末尾的一段：
 *   - startLineIndex 让行号接得上。去重键是 `codex:<文件名>:<行号>`，行号一归零，
 *     同一条事件会换个身份重新入库，更糟的是撞上前面某条的键。
 *   - seed 把开头才有的项目名和模型带进来。
 */
export function createCodexEventAccumulator(
  fileName: string,
  startLineIndex = 0,
  seed: CodexEventContext = NO_CONTEXT,
): CodexEventAccumulator {
  const tokenCounts: { line: CodexLine; index: number }[] = []
  let index = startLineIndex
  let project = seed.project
  let sawMeta = seed.project !== null
  let model = seed.model
  let lastRateLimits: NonNullable<CodexLine['payload']>['rate_limits'] = undefined

  return {
    push(raw: string): void {
      const at = index++
      const line = parseCodexLine(raw)
      if (!line) return

      if (line.type === 'session_meta') {
        // 只认第一条：后面再出现也不改写，与原来的 find 语义一致
        if (!sawMeta) {
          sawMeta = true
          project = path.basename(line.payload?.cwd ?? 'codex')
        }
        return
      }
      if (line.type === 'turn_context' && model === null && line.payload?.model) {
        model = line.payload.model
        return
      }
      if (line.type === 'event_msg' && line.payload?.type === 'token_count') {
        if (line.payload.rate_limits != null) lastRateLimits = line.payload.rate_limits
        tokenCounts.push({ line, index: at })
      }
    },

    context: (): CodexEventContext => ({ project, model }),

    result(): CodexParseResult {
      const rateLimits = lastRateLimits
        ? [toWindowStatus(lastRateLimits.primary), toWindowStatus(lastRateLimits.secondary)].filter(
            (w): w is WindowStatus => w !== null,
          )
        : null

      const events = tokenCounts
        .map(({ line, index: at }): UsageEvent | null => {
          const usage = line.payload?.info?.last_token_usage
          if (!usage || !line.timestamp) return null
          const ts = Math.floor(Date.parse(line.timestamp) / 1000)
          if (!Number.isFinite(ts)) return null
          const totalInput = usage.input_tokens ?? 0
          const cachedInput = usage.cached_input_tokens ?? 0
          return {
            tool: 'codex',
            ts,
            model: model ?? 'codex',
            project: project ?? 'codex',
            inputTokens: Math.max(0, totalInput - cachedInput), // 未缓存输入
            cacheWriteTokens: 0, // OpenAI 无缓存写入计费
            cacheReadTokens: cachedInput,
            outputTokens: usage.output_tokens ?? 0,
            dedupeKey: `codex:${fileName}:${at}`,
          }
        })
        .filter((e): e is UsageEvent => e !== null)

      return { rateLimits, events }
    },
  }
}

export function parseCodexJsonl(content: string, fileName: string): CodexParseResult {
  const acc = createCodexEventAccumulator(fileName)
  for (const line of content.split('\n')) acc.push(line)
  return acc.result()
}

/** 游标里存的上下文是 JSON 串；存坏了就当没有，大不了这一段退回兜底名 */
function readContext(raw: string): CodexEventContext {
  if (!raw) return NO_CONTEXT
  try {
    const parsed = JSON.parse(raw) as Partial<CodexEventContext>
    return { project: parsed.project ?? null, model: parsed.model ?? null }
  } catch {
    return NO_CONTEXT
  }
}

const STALE_SECONDS = 24 * 3600
const MTIME_GRACE_SECONDS = 60

/** sizeBytes 供代码产出的回填限流用；token 采集只看 mtime，多带一个字段无妨 */
export function listSessionFiles(
  sessionsDir: string,
): { filePath: string; mtimeSec: number; sizeBytes: number }[] {
  const results: { filePath: string; mtimeSec: number; sizeBytes: number }[] = []
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      // 实际是 sessions/<年>/<月>/<日>/*.jsonl，正好卡在第 3 层。
      // 原来的上限 4 只剩一级余量，Codex 哪天多分一级（比如按小时）就会静默漏采——
      // 不报错、不留日志，只是那天的数据凭空少一块。放宽到 6 留足余量。
      if (entry.isDirectory() && depth < 6) walk(full, depth + 1)
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const stat = fs.statSync(full)
          results.push({ filePath: full, mtimeSec: stat.mtimeMs / 1000, sizeBytes: stat.size })
        } catch {
          /* 文件可能被并发删除，跳过 */
        }
      }
    }
  }
  walk(sessionsDir, 0)
  return results
}

/** Codex 会话目录。适配器与代码产出采集共用同一套定位规则。 */
export function codexSessionsDir(baseDir?: string): string {
  return path.join(baseDir ?? path.join(os.homedir(), '.codex'), 'sessions')
}

export function createCodexAdapter(codexBaseDir?: string): Adapter {
  const sessionsDir = codexSessionsDir(codexBaseDir)
  return {
    tool: 'codex',
    async fetchStatus(): Promise<ToolStatus> {
      const capturedAt = Math.floor(Date.now() / 1000)
      try {
        const files = listSessionFiles(sessionsDir).sort((a, b) => b.mtimeSec - a.mtimeSec)
        for (const { filePath, mtimeSec } of files.slice(0, 10)) {
          const { rateLimits } = parseCodexJsonl(fs.readFileSync(filePath, 'utf8'), path.basename(filePath))
          if (rateLimits && rateLimits.length > 0) {
            const stale = capturedAt - mtimeSec > STALE_SECONDS
            return {
              tool: 'codex',
              connected: true,
              windows: rateLimits,
              ...(stale ? { error: '数据可能过期（最近 24h 无新会话）' } : {}),
              capturedAt,
            }
          }
        }
        return { tool: 'codex', connected: false, windows: [], error: '未找到含 rate_limits 的会话日志', capturedAt }
      } catch (error) {
        return {
          tool: 'codex',
          connected: false,
          windows: [],
          error: error instanceof Error ? error.message : String(error),
          capturedAt,
        }
      }
    },
    async collectEvents(
      sinceTs: number,
      cursors: FileCursorStore = createMemoryCursorStore(),
    ): Promise<UsageEvent[]> {
      const plans = planTailScan(
        listSessionFiles(sessionsDir),
        cursors,
        sinceTs - MTIME_GRACE_SECONDS,
      )

      const events: UsageEvent[] = []
      for (const { file, cursor } of plans) {
        const acc = createCodexEventAccumulator(
          path.basename(file.filePath),
          cursor.lineIndex,
          readContext(cursor.context),
        )
        try {
          const read = await forEachLineFrom(file.filePath, cursor.offset, (line) => acc.push(line))
          events.push(...acc.result().events.filter((e) => e.ts > sinceTs))
          cursors.write(file.filePath, advanceCursor(cursor, read, JSON.stringify(acc.context())))
        } catch {
          // 并发删除或权限变化。游标原地不动，下一轮从同一处再试
        }
      }
      return events
    },
  }
}

export const codexAdapter: Adapter = createCodexAdapter()
