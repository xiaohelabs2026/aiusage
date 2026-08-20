import {
  defaultClaudeBaseDir,
  listClaudeSessionFiles,
  projectOfPath,
} from '@/lib/adapters/claude-events'
import {
  countLineDiff,
  countLines,
  countStructuredPatch,
  type DiffCount,
  type PatchHunk,
} from '@/lib/diffStats'
import type { EditSource, ParsedEdits } from '@/lib/editsCollector'
import { categorize } from '@/lib/fileCategory'
import type { FileCursor } from '@/lib/fileCursor'
import { forEachLine, forEachLineFrom } from '@/lib/jsonlStream'
import { advanceCursor } from '@/lib/tailScan'
import type { CodeEdit } from '@/lib/types'

/**
 * 从 Claude Code 的会话日志里提取「写进文件的行数」。
 *
 * 两条路径，权威的优先：
 *
 * 1. 主会话：每次成功编辑后，结果行上带一份 toolUseResult.structuredPatch，
 *    就是标准 diff 的 hunk 结构，增删行数现成且权威。
 *      Edit          → 无 type 字段，structuredPatch 有内容
 *      Write 新建    → type: "create"，structuredPatch 恒为 []，改数 content
 *      Write 覆写    → type: "update"，structuredPatch 有内容
 *
 * 2. 子代理：会话日志里 toolUseResult 只是一句文本，不带补丁——嵌套会话里
 *    structuredPatch 恒为空，可 Edit 与 Write 确实发生过，不补就是整段漏掉。
 *    退回到「拿 tool_use 的 old_string/new_string 求行级 LCS」——Edit 本质就是
 *    把前者换成后者、周围上下文不动，所以结果应当与真实 diff 相同。
 *    这一点做过对账：主会话里两种数据都有的编辑，绝大多数逐字段完全一致。
 *
 * 同一个 tool_use_id 只会产出一条：权威路径落过的，回退路径不再补。
 */

interface ToolResultBlock {
  type?: string
  tool_use_id?: string
  is_error?: boolean
  content?: unknown
}

interface EditResult {
  type?: string
  filePath?: string
  content?: string
  structuredPatch?: PatchHunk[]
}

interface ToolUseBlock {
  type?: string
  id?: string
  name?: string
  input?: {
    file_path?: string
    old_string?: string
    new_string?: string
    content?: string
    replace_all?: boolean
  }
}

interface SessionLine {
  type?: string
  timestamp?: string
  message?: { content?: (ToolResultBlock & ToolUseBlock)[] }
  toolUseResult?: EditResult | string
}

const KEY_PREFIX = 'claude:'

/**
 * 权威路径的预筛。三种形态都带 structuredPatch 字段（create 是空数组），
 * 对过账：预筛与不预筛的结果完全一致，没有被它挡掉的记录。
 */
export const CLAUDE_EDIT_PREFILTER = (line: string): boolean => line.includes('structuredPatch')

/**
 * 回退路径的预筛：可能是一次 Edit/Write 的发起。
 *
 * 只可能误放不可能误杀——tool_use 的 JSON 里 name 字段必然字面出现。
 * 不能把整个 tool_result 都放进来：主会话里 Read 的结果动辄整份文件，
 * 无差别 JSON.parse 会让回填慢几倍。真正需要的结果行由待办 id 精确命中。
 */
const FALLBACK_USE_PREFILTER = (line: string): boolean =>
  line.includes('"name":"Edit"') || line.includes('"name":"Write"')

function parseLine(line: string): SessionLine | null {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

const tsOf = (parsed: SessionLine): number | null => {
  const ts = Math.floor(Date.parse(parsed.timestamp ?? '') / 1000)
  return Number.isFinite(ts) ? ts : null
}

/** tool_result 的正文可能是字符串，也可能是 [{type:'text',text}] */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((c) => (typeof c === 'object' && c && 'text' in c ? String(c.text) : '')).join('')
  }
  return ''
}

const toEdit = (
  project: string,
  toolUseId: string,
  ts: number,
  filePath: string,
  counts: DiffCount,
): CodeEdit => ({
  tool: 'claude',
  ts,
  project,
  filePath,
  category: categorize(filePath),
  added: counts.added,
  removed: counts.removed,
  dedupeKey: `${KEY_PREFIX}${toolUseId}`,
})

/** 单行就能定案的权威结果。保留独立导出，便于直接对单行做断言。 */
export function parseClaudeEditLine(line: string, project: string): CodeEdit | null {
  const parsed = parseLine(line)
  if (!parsed || parsed.type !== 'user') return null

  const result = parsed.toolUseResult
  // 编辑失败时 toolUseResult 是一条错误字符串而不是对象，天然被这里挡掉
  if (typeof result !== 'object' || result === null) return null
  if (typeof result.filePath !== 'string' || !result.filePath) return null

  const block = parsed.message?.content?.find((c) => c.type === 'tool_result')
  if (!block?.tool_use_id) return null
  // 不能只靠「形状不对」挡失败编辑：格式一变就会静默多算，所以显式再查一次
  if (block.is_error === true) return null

  const ts = tsOf(parsed)
  if (ts === null) return null

  const counts =
    result.type === 'create'
      ? { added: countLines(result.content ?? ''), removed: 0 }
      : Array.isArray(result.structuredPatch)
        ? countStructuredPatch(result.structuredPatch)
        : null
  if (counts === null) return null

  return toEdit(project, block.tool_use_id, ts, result.filePath, counts)
}

interface PendingUse {
  name: string
  filePath: string
  oldString?: string
  newString?: string
  content?: string
}

/**
 * 没有补丁时，从发起参数反推增删。
 * 返回 null 表示「算不准，宁可不算」——见下面覆写那一支。
 */
function countFromInput(use: PendingUse, text: string): DiffCount | null {
  if (use.name === 'Edit') {
    if (typeof use.oldString !== 'string' || typeof use.newString !== 'string') return null
    // replace_all 命中多处时这里只算一处，是保守的低估。子代理侧至今没见过 true，
    // 且没有文件内容可还原命中次数，不做猜测。
    return countLineDiff(use.oldString, use.newString)
  }
  if (typeof use.content !== 'string') return null
  // 覆写既有文件拿不到原文：删除行算不出来，整份内容也不能全算新增，
  // 否则改一行会被记成写了整个文件。宁可不计，也不要给个偏大的假数。
  if (text.includes('has been updated')) return null
  return { added: countLines(use.content), removed: 0 }
}

export interface ClaudeEditAccumulator {
  push(line: string): void
  drain(): CodeEdit[]
}

export function createClaudeEditAccumulator(project: string): ClaudeEditAccumulator {
  const edits: CodeEdit[] = []
  const pending = new Map<string, PendingUse>()

  return {
    push(line: string): void {
      if (CLAUDE_EDIT_PREFILTER(line)) {
        const edit = parseClaudeEditLine(line, project)
        if (edit) {
          edits.push(edit)
          // 权威结果已落地，对应的发起参数就没用了——及时丢掉，
          // 否则主会话里成千上万条 old/new 字符串会一直压在内存里
          pending.delete(edit.dedupeKey.slice(KEY_PREFIX.length))
          return
        }
      }

      // 两个廉价判断都不中就不解析。主会话里 Read 的结果动辄整份文件，
      // 无差别 JSON.parse 会让回填慢几倍。
      // 待办命中要在收录本行的发起之前算，否则 tool_use 行会命中自己刚存进去的 id。
      const mightBeResult =
        pending.size > 0 && [...pending.keys()].some((id) => line.includes(id))
      if (!FALLBACK_USE_PREFILTER(line) && !mightBeResult) return

      const parsed = parseLine(line)
      if (!parsed) return

      if (parsed.type === 'assistant') {
        for (const b of parsed.message?.content ?? []) {
          if (b.type !== 'tool_use' || !b.id) continue
          if (b.name !== 'Edit' && b.name !== 'Write') continue
          const filePath = b.input?.file_path
          if (typeof filePath !== 'string' || !filePath) continue
          pending.set(b.id, {
            name: b.name,
            filePath,
            oldString: b.input?.old_string,
            newString: b.input?.new_string,
            content: b.input?.content,
          })
        }
        return
      }

      if (parsed.type !== 'user') return
      const ts = tsOf(parsed)
      for (const b of parsed.message?.content ?? []) {
        if (b.type !== 'tool_result' || !b.tool_use_id) continue
        const use = pending.get(b.tool_use_id)
        if (!use) continue
        pending.delete(b.tool_use_id)
        if (b.is_error === true || ts === null) continue
        const counts = countFromInput(use, resultText(b.content))
        if (counts) edits.push(toEdit(project, b.tool_use_id, ts, use.filePath, counts))
      }
    },

    drain: () => edits,
  }
}

export async function collectClaudeEditsFromFile(filePath: string): Promise<CodeEdit[]> {
  const acc = createClaudeEditAccumulator(projectOfPath(filePath))
  await forEachLine(filePath, (line) => acc.push(line))
  return acc.drain()
}

/**
 * 续读时往回退的字节数。
 *
 * 权威路径单行就能定案，本来不需要回退。需要它的是子代理那条回退路径：一次改动
 * 要把 tool_use 和它的 tool_result 凑成一对，而两轮采集的分界线完全可能正好落在
 * 这两行中间——那次改动就此消失，不报错。退一段重读把这对重新凑齐，代价是少量
 * 重复解析，重复出来的改动由 dedupe_key 在入库时挡掉。
 */
const REWIND_BYTES = 256 * 1024

export async function collectClaudeEditsFrom(
  filePath: string,
  cursor: FileCursor,
): Promise<ParsedEdits> {
  const acc = createClaudeEditAccumulator(projectOfPath(filePath))
  const read = await forEachLineFrom(filePath, Math.max(0, cursor.offset - REWIND_BYTES), (line) =>
    acc.push(line),
  )
  return { edits: acc.drain(), cursor: advanceCursor(cursor, read) }
}

export function createClaudeEditSource(baseDir?: string): EditSource {
  const dir = baseDir ?? defaultClaudeBaseDir()
  return {
    tool: 'claude',
    listFiles: () => listClaudeSessionFiles(dir),
    parseFile: collectClaudeEditsFrom,
  }
}
