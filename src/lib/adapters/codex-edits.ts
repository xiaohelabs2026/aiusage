import path from 'path'
import { codexSessionsDir, listSessionFiles } from '@/lib/adapters/codex'
import { countLines, countUnifiedDiff, type DiffCount } from '@/lib/diffStats'
import type { EditSource, ParsedEdits } from '@/lib/editsCollector'
import { categorize } from '@/lib/fileCategory'
import type { FileCursor } from '@/lib/fileCursor'
import { forEachLine, forEachLineFrom } from '@/lib/jsonlStream'
import { advanceCursor } from '@/lib/tailScan'
import type { CodeEdit } from '@/lib/types'

/**
 * 从 Codex 的会话日志里提取「写进文件的行数」。
 *
 * 改动记在 patch_apply_end 事件的 changes 映射里，一次事件可以同时动多个文件，
 * 三种形态各走各的算法。项目名来自 session_meta 的 cwd——它在另一行上，
 * 所以解析必须能跨行攒状态，这就是用累加器而不是纯函数的原因。
 */

interface Change {
  type?: string
  content?: string
  unified_diff?: string
}

interface CodexLine {
  timestamp?: string
  type?: string
  payload?: {
    type?: string
    cwd?: string
    call_id?: string
    success?: boolean
    changes?: Record<string, Change>
  }
}

/**
 * 预筛。除了 patch 事件，还必须放行 session_meta——漏掉它不会报任何错，
 * 只会让所有项目名退化成兜底值，「按项目看」这一半功能安静失效。
 */
export const CODEX_EDIT_PREFILTER = (line: string): boolean =>
  line.includes('patch_apply_end') || line.includes('session_meta')

function countChange(change: Change): DiffCount {
  if (change.type === 'add') return { added: countLines(change.content ?? ''), removed: 0 }
  if (change.type === 'delete') return { added: 0, removed: countLines(change.content ?? '') }
  return countUnifiedDiff(change.unified_diff ?? '')
}

export interface CodexEditAccumulator {
  push(line: string): void
  /** 已经认出来的项目名；分片续读时要把它存进游标带到下一段 */
  project(): string | null
  drain(): CodeEdit[]
}

/**
 * seedProject 是给增量续读用的。项目名只在第一行的 session_meta 里出现，从文件
 * 中间接着读的那些分片一个都看不到——不带着走的话，这些改动会全部落到兜底项目名
 * 下面，不报错，只是「按项目看」这一半功能安静失效。
 */
export function createCodexEditAccumulator(
  fallbackProject: string,
  seedProject: string | null = null,
): CodexEditAccumulator {
  // 项目名可能在 patch 之后才出现，所以先攒不带 project 的部分，最后统一补上
  const pending: Omit<CodeEdit, 'project'>[] = []
  let project: string | null = seedProject

  return {
    project: () => project,

    push(line: string): void {
      let parsed: CodexLine
      try {
        parsed = JSON.parse(line)
      } catch {
        return
      }

      if (parsed.type === 'session_meta') {
        const cwd = parsed.payload?.cwd
        if (typeof cwd === 'string' && cwd) project = path.basename(cwd)
        return
      }

      const payload = parsed.payload
      if (payload?.type !== 'patch_apply_end' || payload.success !== true) return
      if (!payload.call_id) return

      const ts = Math.floor(Date.parse(parsed.timestamp ?? '') / 1000)
      if (!Number.isFinite(ts)) return

      for (const [filePath, change] of Object.entries(payload.changes ?? {})) {
        const { added, removed } = countChange(change)
        pending.push({
          tool: 'codex',
          ts,
          filePath,
          category: categorize(filePath),
          added,
          removed,
          // 一次 patch 可能动多个文件，键里必须带上文件名，
          // 否则除第一个之外全会被入库去重吃掉
          dedupeKey: `codex:${payload.call_id}:${filePath}`,
        })
      }
    },

    drain(): CodeEdit[] {
      const resolved = project ?? fallbackProject
      return pending.map((e) => ({ ...e, project: resolved }))
    },
  }
}

export async function collectCodexEditsFromFile(filePath: string): Promise<CodeEdit[]> {
  const acc = createCodexEditAccumulator('codex')
  await forEachLine(filePath, (line) => {
    if (CODEX_EDIT_PREFILTER(line)) acc.push(line)
  })
  return acc.drain()
}

export async function collectCodexEditsFrom(
  filePath: string,
  cursor: FileCursor,
): Promise<ParsedEdits> {
  // 一次 patch_apply_end 就是完整一行，不像 Claude 那条回退路径要跨行凑对，
  // 所以这里不需要回退重读，只要把项目名带过来
  const acc = createCodexEditAccumulator('codex', cursor.context || null)
  const read = await forEachLineFrom(filePath, cursor.offset, (line) => {
    if (CODEX_EDIT_PREFILTER(line)) acc.push(line)
  })
  return { edits: acc.drain(), cursor: advanceCursor(cursor, read, acc.project() ?? '') }
}

export function createCodexEditSource(baseDir?: string): EditSource {
  const sessionsDir = codexSessionsDir(baseDir)
  return {
    tool: 'codex',
    listFiles: () => listSessionFiles(sessionsDir),
    parseFile: collectCodexEditsFrom,
  }
}
