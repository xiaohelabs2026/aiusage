/**
 * 增删行数的计数原语。
 *
 * 两个 AI 工具的会话日志里都已经存了结构化的改动记录，不需要自己算 diff：
 * Claude 存 structuredPatch（hunk 数组），Codex 存 unified_diff（文本）。
 * 这里只负责把它们数成行数。
 */

export interface DiffCount {
  added: number
  removed: number
}

export interface PatchHunk {
  lines?: string[]
}

const ZERO: DiffCount = { added: 0, removed: 0 }

/** 一行 diff 内容对增删的贡献。'\' 开头的是「文件末尾无换行」这类元信息，不算。 */
function tally(line: string, acc: DiffCount): DiffCount {
  if (line.startsWith('+')) return { added: acc.added + 1, removed: acc.removed }
  if (line.startsWith('-')) return { added: acc.added, removed: acc.removed + 1 }
  return acc
}

/** Claude 的 toolUseResult.structuredPatch：已经切好 hunk，行首符号语义与 diff 一致 */
export function countStructuredPatch(hunks: PatchHunk[]): DiffCount {
  return hunks.reduce(
    (acc, hunk) => (hunk.lines ?? []).reduce((inner, line) => tally(line, inner), acc),
    ZERO,
  )
}

/**
 * Codex 的 unified_diff 文本。
 *
 * 只统计 '@@' 之后的行。文件头 '--- a/x' 与 '+++ b/x' 同样以 -/+ 开头，
 * 不排掉的话每个 diff 都会凭空多出一增一删。用「是否已进入 hunk」判断，
 * 而不是看行首长得像不像文件头——正文里完全可能出现以 --- 开头的内容行。
 */
export function countUnifiedDiff(diff: string): DiffCount {
  if (!diff) return ZERO
  const result = diff.split('\n').reduce(
    (acc, line) => {
      if (line.startsWith('@@')) return { ...acc, inHunk: true }
      if (!acc.inHunk) return acc
      return { ...acc, ...tally(line, acc) }
    },
    { added: 0, removed: 0, inHunk: false },
  )
  return { added: result.added, removed: result.removed }
}

/**
 * 纯文本的行数，用于新建文件（全部算新增）。
 *
 * 不能用 split('\n').length：绝大多数文本以换行结尾，那样会给每个文件
 * 凭空多加一行——单看没人会发现，累计到几万行就是实打实的虚高。
 */
export function countLines(text: string): number {
  return splitLines(text).length
}

/**
 * 切成行。结尾的换行不产生额外的空行——绝大多数文本都以换行结尾，
 * 按 split('\n') 的长度算会给每个文件凭空多加一行。
 */
function splitLines(text: string): string[] {
  if (text === '') return []
  const parts = text.split('\n')
  return parts[parts.length - 1] === '' ? parts.slice(0, -1) : parts
}

/**
 * 超过这个行数就不做 LCS 了。DP 是 O(n×m)，五千行见方已经是两千五百万格，
 * 再大不值得——退化成整块替换，宁可数字偏大也不要卡住采集。
 */
const MAX_DIFF_LINES = 5000

/**
 * 两段文本之间的增删行数，走行级 LCS。
 *
 * 用途是补上那些没有 structuredPatch 的记录（子代理会话只留一句文本结果）。
 * Edit 工具本质就是把 old_string 换成 new_string、周围上下文不动，所以对这两段
 * 求 LCS 得到的增删数应当与真实 diff 相同。
 *
 * 这不是拍脑袋：拿主会话里同时存在 oldString/newString 和 structuredPatch 的
 * 真实编辑对过账，绝大多数完全一致。已知的唯一系统性偏差在「文件末尾无换行」
 * 这个边界上，恒为增删各多一行。
 */
export function countLineDiff(oldText: string, newText: string): DiffCount {
  const a = splitLines(oldText)
  const b = splitLines(newText)
  if (a.length === 0) return { added: b.length, removed: 0 }
  if (b.length === 0) return { added: 0, removed: a.length }
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) {
    return { added: b.length, removed: a.length }
  }

  // 滚动一维数组：完整矩阵在五千行见方要占几百 MB，这里只留两行
  let prev = new Array<number>(b.length + 1).fill(0)
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0)
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1])
    }
    prev = cur
  }
  const lcs = prev[b.length]
  return { added: b.length - lcs, removed: a.length - lcs }
}
