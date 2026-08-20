import Database from 'better-sqlite3'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { countLineDiff, countLines, type DiffCount } from '@/lib/diffStats'
import type { EditSource } from '@/lib/editsCollector'
import { categorize } from '@/lib/fileCategory'
import type { CodeEdit } from '@/lib/types'

/**
 * 从 Antigravity（Gemini 的 IDE）的会话库里提取代码改动。
 *
 * 它不像另外两个工具那样写 jsonl，而是每个会话一个 SQLite 库
 * （~/.gemini/antigravity-ide/conversations/<uuid>.db）。工具调用记在 steps 表的
 * step_payload 里：外层 protobuf 二进制，中间嵌一段明文 JSON。
 *
 *   替换： {"TargetFile","TargetContent","ReplacementContent","StartLine","EndLine",...}
 *   整写： {"TargetFile","CodeContent",...}
 *
 * 有旧文有新文，所以增删行数算得准，与另外两个工具同口径。
 *
 * 短板只在时间：编辑步骤本身不带时间戳。库里那些 RFC3339 字符串都在发给模型的
 * 提示词正文里（"The current local time is..."、历史会话摘要），不是事件时间。
 * 因此退而用会话库文件的 mtime——行数精确，归日近似，偏差上界就是该会话跨了几天。
 * 页面上有对应说明。
 */

/** 已完成。绝大多数 step 都是这个值，少数停在中途态。 */
const STEP_STATUS_DONE = 3

interface EditPayload {
  TargetFile?: string
  TargetContent?: string
  ReplacementContent?: string
  CodeContent?: string
}

/**
 * 从二进制里抠出完整的 JSON 对象。
 *
 * 不能用正则：JSON 正文里全是转义引号和花括号（改动内容本身就是代码），
 * 贪婪或非贪婪都会切错。这里跟踪字符串状态与括号深度，只认闭合的那一段。
 */
export function extractJsonObjects(text: string): EditPayload[] {
  const found: EditPayload[] = []
  let from = 0
  for (;;) {
    const start = text.indexOf('{"', from)
    if (start < 0) return found
    let depth = 0
    let inString = false
    let escaped = false
    let end = -1
    for (let i = start; i < text.length; i++) {
      const c = text[i]
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = !inString
      else if (!inString && c === '{') depth += 1
      else if (!inString && c === '}') {
        depth -= 1
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    if (end < 0) return found
    try {
      found.push(JSON.parse(text.slice(start, end + 1)))
    } catch {
      /* 二进制噪声里恰好出现的 {" 开头，不是 JSON，跳过 */
    }
    from = end + 1
  }
}

/** 一次工具调用改了多少行。返回 null 表示这条不是编辑（比如只是查看文件）。 */
export function countPayload(p: EditPayload): DiffCount | null {
  if (typeof p.TargetFile !== 'string' || !p.TargetFile) return null
  if (typeof p.TargetContent === 'string' && typeof p.ReplacementContent === 'string') {
    return countLineDiff(p.TargetContent, p.ReplacementContent)
  }
  // 整文件写入拿不到原文，只能全算新增。与 Claude 子代理那条回退路径同样的取舍。
  if (typeof p.CodeContent === 'string') return { added: countLines(p.CodeContent), removed: 0 }
  return null
}

const HOME_PREFIX = '/Users/'
const DIRTY_IN_PATH = /[\s"\\]/

/**
 * 从 protobuf 二进制里取出工作区路径。
 *
 * 不能靠「遇到不像路径的字符就截断」——路径在二进制里没有结束符，紧跟其后的那个
 * 字节完全可能是字母。实测就把 myapp 读成了 myappz，项目排行里会平白多出
 * 一个根本不存在的项目。
 *
 * protobuf 的字符串带长度前缀，按前缀切才有确定答案：路径起点前一个字节就是长度
 * （短于 128 字节时是单字节 varint，绝大多数路径都落在这个范围）。切完再验一次
 * 首尾是否干净，验不过就当没找到，而不是凑合用。
 */
export function readLengthPrefixedPath(buf: Buffer): string | null {
  // 实际存的是 file:///Users/... 这种 URI 形式，长度前缀在 file: 之前。
  // 只盯 /Users/ 找前缀会正好偏出 7 个字节，取到的长度是错的。
  for (const marker of [`file://${HOME_PREFIX}`, HOME_PREFIX]) {
    const found = scanPrefixed(buf, marker)
    if (found) return found.startsWith('file://') ? found.slice('file://'.length) : found
  }
  return null
}

function scanPrefixed(buf: Buffer, marker: string): string | null {
  for (let i = 1; i + marker.length <= buf.length; i++) {
    if (buf.toString('utf8', i, i + marker.length) !== marker) continue
    const len = buf[i - 1]
    if (len < marker.length || len >= 0x80 || i + len > buf.length) continue
    const candidate = buf.toString('utf8', i, i + len)
    if (!candidate.startsWith(marker)) continue
    if (DIRTY_IN_PATH.test(candidate)) continue
    if ([...candidate].some((ch) => ch.charCodeAt(0) < 0x20)) continue
    return candidate
  }
  return null
}

/** 工作区路径存在 trajectory_metadata_blob 里，取 basename 当项目名 */
function projectOf(db: Database.Database): string {
  try {
    const rows = db.prepare('SELECT * FROM trajectory_metadata_blob').all() as Record<
      string,
      unknown
    >[]
    for (const row of rows) {
      for (const value of Object.values(row)) {
        if (!Buffer.isBuffer(value)) continue
        const found = readLengthPrefixedPath(value)
        if (found) return path.basename(found)
      }
    }
  } catch {
    /* 老版本可能没有这张表 */
  }
  return 'antigravity'
}

export function parseAntigravityDb(filePath: string, tsSeconds: number): CodeEdit[] {
  // 只读打开：IDE 很可能正开着这个库，绝不能因为采集去动它
  const db = new Database(filePath, { readonly: true, fileMustExist: true })
  try {
    const project = projectOf(db)
    const conversation = path.basename(filePath, '.db')
    const rows = db
      .prepare('SELECT idx, status, step_payload FROM steps WHERE step_payload IS NOT NULL')
      .all() as { idx: number; status: number; step_payload: Buffer }[]

    return rows.flatMap((row) => {
      if (row.status !== STEP_STATUS_DONE) return []
      const text = row.step_payload.toString('utf8')
      if (!text.includes('"TargetFile"')) return []

      return extractJsonObjects(text).flatMap((payload, seq) => {
        const counts = countPayload(payload)
        if (!counts) return []
        const target = payload.TargetFile as string
        return [
          {
            tool: 'gemini' as const,
            ts: tsSeconds,
            project,
            filePath: target,
            category: categorize(target),
            added: counts.added,
            removed: counts.removed,
            // 一个 step 里可能不止一段 JSON，序号必须进键，否则会被入库去重吃掉
            dedupeKey: `gemini:${conversation}:${row.idx}:${seq}`,
          },
        ]
      })
    })
  } finally {
    db.close()
  }
}

export function conversationsDir(baseDir?: string): string {
  return path.join(baseDir ?? path.join(os.homedir(), '.gemini'), 'antigravity-ide', 'conversations')
}

export function listAntigravityDbs(
  baseDir?: string,
): { filePath: string; mtimeSec: number; sizeBytes: number }[] {
  const dir = conversationsDir(baseDir)
  let names: string[]
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.db'))
  } catch {
    return [] // 没装 Antigravity，或者换了目录
  }
  return names.flatMap((name) => {
    const filePath = path.join(dir, name)
    try {
      const stat = fs.statSync(filePath)
      return [{ filePath, mtimeSec: stat.mtimeMs / 1000, sizeBytes: stat.size }]
    } catch {
      return []
    }
  })
}

export function createGeminiEditSource(baseDir?: string): EditSource {
  return {
    tool: 'gemini',
    listFiles: () => listAntigravityDbs(baseDir),
    // 字节游标原样退回：这是 SQLite 库不是 jsonl，读的是 steps 表而不是文件末尾
    // 追加的字节，「上次读到第几字节」在这里没有意义。整库重解析的代价可以接受
    // ——单个会话库只有几百 KB，比 Claude 那边小三个数量级。
    parseFile: async (filePath, cursor) => {
      // 时间取文件 mtime：编辑步骤本身没有时间戳，见文件头的说明
      const mtimeSec = Math.floor(fs.statSync(filePath).mtimeMs / 1000)
      return { edits: parseAntigravityDb(filePath, mtimeSec), cursor }
    },
  }
}
