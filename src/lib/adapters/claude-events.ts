import fs from 'fs'
import os from 'os'
import path from 'path'
import { createMemoryCursorStore, type FileCursorStore } from '@/lib/fileCursor'
import { forEachLine, forEachLineFrom } from '@/lib/jsonlStream'
import { advanceCursor, planTailScan } from '@/lib/tailScan'
import type { UsageEvent } from '@/lib/types'

interface AssistantLine {
  type?: string
  uuid?: string
  timestamp?: string
  message?: {
    id?: string
    model?: string
    usage?: {
      input_tokens?: number
      output_tokens?: number
      cache_creation_input_tokens?: number
      cache_read_input_tokens?: number
    }
  }
}

/** 会话日志的默认位置。采集用量和采集代码改动共用同一个定义。 */
export const defaultClaudeBaseDir = (): string => path.join(os.homedir(), '.claude')

/** 项目目录名形如 -Users-dev-Desktop-myself-demo，去掉用户前缀取可读名 */
export function projectNameFromDir(dirName: string): string {
  const parts = dirName.split('-').filter(Boolean)
  const usersIdx = parts.indexOf('Users')
  const trimmed = usersIdx === 0 ? parts.slice(2) : parts
  return trimmed.join('-') || dirName
}

/**
 * JSON.parse 之前的廉价预筛。带 usage 的助手行只占日志的一小部分，
 * 而这些文件能到几百 MB。
 *
 * 不可能误杀：下面的解析要求 message.usage 存在，那么 "usage" 这个键名
 * 必然在原始行里字面出现。误放最多是多解析一行然后被拒。
 */
const EVENT_PREFILTER = (line: string): boolean => line.includes('"usage"')

export function parseClaudeEventLine(line: string, project: string): UsageEvent | null {
  if (!line.trim()) return null
  let parsed: AssistantLine
  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }
  const usage = parsed.message?.usage
  if (parsed.type !== 'assistant' || !usage || !parsed.uuid || !parsed.timestamp) return null
  const ts = Math.floor(Date.parse(parsed.timestamp) / 1000)
  if (!Number.isFinite(ts)) return null
  return {
    tool: 'claude',
    ts,
    model: parsed.message?.model ?? 'unknown',
    project,
    inputTokens: usage.input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    // 必须用 message.id，不能用 uuid：Claude Code 在消息流式生成期间会把同一条
    // 消息反复追加进 JSONL，每行一个新 uuid，但 message.id 不变、usage 是累计值。
    // 一次 API 调用常被写 4~5 行，按 uuid 去重会把成本放大近 3 倍。
    // 没有 message.id 的行（老格式）退回 uuid，至少不比现在差。
    dedupeKey: `claude:${parsed.message?.id ?? parsed.uuid}`,
  }
}

export function parseClaudeJsonl(content: string, project: string): UsageEvent[] {
  return content
    .split('\n')
    .map((line) => parseClaudeEventLine(line, project))
    .filter((e): e is UsageEvent => e !== null)
}

/**
 * 项目名取 projects/ 后面那一段目录。
 * 不能用文件的父目录名：子代理的日志埋在
 * projects/<项目>/<会话>/subagents/... 里，父目录是会话或工作流的 id。
 */
export function projectOfPath(filePath: string): string {
  const parts = filePath.split(path.sep)
  const at = parts.lastIndexOf('projects')
  return at >= 0 && parts[at + 1] ? projectNameFromDir(parts[at + 1]) : 'claude'
}

/**
 * 全部会话文件，含子代理那一层。mtime 做增量，size 给回填限流。
 *
 * 必须递归：子代理的会话记在 projects/<项目>/<会话>/subagents/ 下，
 * 只扫顶层会把它们整块漏掉——token 用量和代码改动都采不到。
 */
export function listClaudeSessionFiles(
  baseDir: string,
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
      if (entry.isDirectory() && depth < 6) walk(full, depth + 1)
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const stat = fs.statSync(full)
          results.push({ filePath: full, mtimeSec: stat.mtimeMs / 1000, sizeBytes: stat.size })
        } catch {
          /* 并发删除，跳过 */
        }
      }
    }
  }
  walk(path.join(baseDir, 'projects'), 0)
  return results
}

const MTIME_GRACE_SECONDS = 60

/** 收行的回调。ts 过滤留着当第二道保险：字节游标已经保证只看到新内容。 */
const sink =
  (project: string, sinceTs: number, out: UsageEvent[]) =>
  (line: string): void => {
    if (!EVENT_PREFILTER(line)) return
    const event = parseClaudeEventLine(line, project)
    if (event && event.ts > sinceTs) out.push(event)
  }

async function parseEventsFrom(filePath: string, sinceTs: number): Promise<UsageEvent[]> {
  const events: UsageEvent[] = []
  try {
    // 流式而非整读：这里的文件能到几百 MB，readFileSync + split 峰值内存超 1GB
    await forEachLine(filePath, sink(projectOfPath(filePath), sinceTs, events))
  } catch {
    // 文件可能被并发删除或改权限，跳过这一个，别让整轮采集失败
  }
  return events
}

/**
 * 增量采集用量。
 *
 * 每个文件只读上次之后新增的那几个字节。不传 cursors 就退回整读——不丢数据，
 * 只是把活跃会话从头啃一遍，测试和一次性补采走的就是这条路。
 */
export async function collectClaudeEvents(
  baseDir: string,
  sinceTs: number,
  cursors: FileCursorStore = createMemoryCursorStore(),
): Promise<UsageEvent[]> {
  const plans = planTailScan(
    listClaudeSessionFiles(baseDir),
    cursors,
    sinceTs - MTIME_GRACE_SECONDS,
  )

  const events: UsageEvent[] = []
  for (const { file, cursor } of plans) {
    try {
      const read = await forEachLineFrom(
        file.filePath,
        cursor.offset,
        sink(projectOfPath(file.filePath), sinceTs, events),
      )
      cursors.write(file.filePath, advanceCursor(cursor, read))
    } catch {
      // 并发删除或权限变化。游标原地不动，下一轮从同一处再试
    }
  }
  return events
}

/** 一次性补采用：子代理会话此前从未被扫过，它们的 mtime 早已老于增量游标 */
export function isSubagentSession(filePath: string): boolean {
  return filePath.split(path.sep).includes('subagents')
}

/**
 * 子代理会话的历史用量。
 *
 * 存在的理由是一次性的：增量采集按 mtime 过滤，而这些文件的 mtime 早就落在
 * 游标之前，光把目录列举改成递归它们永远也进不来。补采一次即可，之后新产生的
 * 子代理会话 mtime 是新的，走常规增量。
 */
export async function collectClaudeSubagentBacklog(baseDir: string): Promise<UsageEvent[]> {
  const files = listClaudeSessionFiles(baseDir).filter((f) => isSubagentSession(f.filePath))
  const batches: UsageEvent[][] = []
  for (const { filePath } of files) batches.push(await parseEventsFrom(filePath, 0))
  return batches.flat()
}
