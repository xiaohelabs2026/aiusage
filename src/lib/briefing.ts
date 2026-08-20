import { execFile } from 'child_process'
import os from 'os'
import { promisify } from 'util'
import { categoriesFor, groupProjects } from '@/lib/codeOutput'
import {
  codeEditFilesByProject,
  codeEditTotals,
  codeEditsByProject,
  eventTotals,
  latestSnapshots,
  saveBriefing,
  snapshotHistory,
  type Db,
  type TotalRow,
} from '@/lib/db'
import { costCalibrationChangedAt } from '@/lib/dataTrust'
import { formatDuration, formatLines, formatTokens } from '@/lib/format'
import { historyStartFor, predictDepletion, type Prediction } from '@/lib/predict'
import type { ToolId, WindowKind } from '@/lib/types'

const execFileAsync = promisify(execFile)

/** 超过这个岁数就该重算。6 小时 ≈ 每天 4 次 haiku 调用。 */
export const BRIEFING_MAX_AGE_SECONDS = 6 * 3600

export type BriefingStaleness =
  | { stale: false }
  | { stale: true; reason: 'age' | 'calibration' }

/**
 * 简报还能不能看。两条独立的作废理由：
 *   age         —— 太旧了，里面的百分比早就和卡片对不上
 *   calibration —— 成本口径变过，里面的 token/金额是按旧口径算的，再新也不能信
 * 只判断新鲜度是不够的：去重修复当天生成的简报只有几小时大，数字却全是错的。
 */
export function briefingStaleness(generatedAt: number, now: number): BriefingStaleness {
  const calibratedAt = costCalibrationChangedAt()
  if (calibratedAt > 0 && generatedAt < calibratedAt) return { stale: true, reason: 'calibration' }
  if (now - generatedAt > BRIEFING_MAX_AGE_SECONDS) return { stale: true, reason: 'age' }
  return { stale: false }
}

export interface FactsWindow {
  tool: ToolId
  kind: WindowKind
  usedPercent: number
  minutesToReset: number | null
  /**
   * 给模型抄的人话时长。只喂 minutesToReset 的话它会照抄「距刷新还有 282 分钟」，
   * 而同一屏的卡片写的是「4 小时 40 分后刷新」——同一个数两种说法，还得读者自己换算。
   */
  resetText: string | null
  prediction: Prediction
}

export interface FactsTotal extends TotalRow {
  /**
   * 给模型抄的 token 写法。只喂裸整数它会算错量级——实测把 112,504,191
   * 写成「111 亿」（差 100 倍），而且同一段里「总共 26 亿、其中一个项目 111 亿」
   * 部分大于整体。换算本身就是计算，而提示词里已经要求它不要计算。
   */
  inputText: string
  outputText: string
}

/** 给每行补上格式化好的 token 文本，和页面上的写法（1.1B / 112.5M）保持一致 */
const withTokenText = (rows: TotalRow[]): FactsTotal[] =>
  rows.map((r) => ({
    ...r,
    inputText: formatTokens(r.inputTokens),
    outputText: formatTokens(r.outputTokens),
  }))

export interface FactsCodeSlice {
  tool?: ToolId
  project?: string
  /** 与页面同一套写法（842 / 16.3K），模型原样照抄即可 */
  addedText: string
  added: number
}

export interface FactsCode {
  addedText: string
  removedText: string
  added: number
  files: number
  byTool: FactsCodeSlice[]
  topProjects: FactsCodeSlice[]
}

/**
 * 代码产出的事实。只取代码文件——简报里说「写了多少代码」时，
 * 把 README 和 package.json 算进去会让这句话失真。
 */
function codeFacts(db: Db, sinceTs: number): FactsCode {
  const categories = categoriesFor('code')
  const rows = codeEditsByProject(db, sinceTs, categories)
  const totals = codeEditTotals(db, sinceTs, categories)

  const perTool = rows.reduce<Map<ToolId, number>>(
    (acc, r) => acc.set(r.tool, (acc.get(r.tool) ?? 0) + r.added),
    new Map(),
  )

  return {
    addedText: formatLines(totals.added),
    removedText: formatLines(totals.removed),
    added: totals.added,
    files: totals.files,
    byTool: [...perTool.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([tool, added]) => ({ tool, addedText: formatLines(added), added })),
    topProjects: groupProjects(rows, codeEditFilesByProject(db, sinceTs, categories))
      .slice(0, 5)
      .map((g) => ({ project: g.project, addedText: formatLines(g.added), added: g.added })),
  }
}

export interface Facts {
  generatedAt: number
  windows: FactsWindow[]
  today: { byTool: FactsTotal[]; byModel: FactsTotal[]; byProject: FactsTotal[] }
  week: { byTool: FactsTotal[] }
  code: { today: FactsCode; week: FactsCode }
}

export function buildFacts(db: Db, now: number): Facts {
  const windows = latestSnapshots(db).map((row) => ({
    tool: row.tool,
    kind: row.windowKind,
    usedPercent: row.usedPercent,
    minutesToReset: row.resetsAt === null ? null : Math.round((row.resetsAt - now) / 60),
    resetText: row.resetsAt === null ? null : formatDuration(row.resetsAt - now),
    prediction: predictDepletion(
      snapshotHistory(db, row.tool, row.windowKind, historyStartFor(row.windowKind, now)),
      row.resetsAt,
      now,
      row.windowKind,
    ),
  }))
  const todayStart = now - 86400
  const weekStart = now - 7 * 86400
  return {
    generatedAt: now,
    windows,
    today: {
      byTool: withTokenText(eventTotals(db, todayStart, 'tool')),
      byModel: withTokenText(eventTotals(db, todayStart, 'model')),
      byProject: withTokenText(eventTotals(db, todayStart, 'project').slice(0, 10)),
    },
    week: { byTool: withTokenText(eventTotals(db, weekStart, 'tool')) },
    code: { today: codeFacts(db, todayStart), week: codeFacts(db, weekStart) },
  }
}

export function briefingPrompt(facts: Facts): string {
  return [
    '你是一个 AI 工具用量分析助手。下面是我本机 AI 编程工具（Claude Code / Codex / Gemini）的用量事实数据（JSON）。',
    '请写一段 180-280 字的中文简报，只解读以下数字，不要自行计算或编造数字。覆盖五点：',
    '1) 当前各额度窗口状态（用量百分比、多久后刷新）；',
    '2) 最近 24 小时消耗大头（哪个工具/模型/项目）；',
    '3) 最近 24 小时的代码产出（写了多少行、集中在哪个项目）；',
    '4) 按预测数据给出风险提示（是否会在刷新前耗尽）；',
    '5) 一条具体的使用建议。',
    '直接输出简报正文，不要标题、不要 markdown 格式。',
    '写数字的规矩：JSON 里凡是带 Text 后缀的字段都是已经排版好的写法，正文里一律原样照抄，不要换算成「亿」「万」或任何其他单位。裸数字字段（minutesToReset、inputTokens、outputTokens、added）只供你判断量级和比较大小，不要直接写进正文。',
    '数据说明：usedPercent 为已用百分比；resetText 是距刷新的时长；inputText / outputText 是 token 数；ratePerMinute 为每分钟消耗的百分比；willDepleteBeforeReset 为 true 表示按当前速度会在刷新前耗尽；token 数中 input 含缓存读写。',
    // 不点破这一层的话，模型会把它写成「今天产出了 N 行代码」，读起来像净产出
    'code 字段是代码产出，addedText / removedText 为行数。它统计的是 AI 敲进文件的行数，不等于最终留在仓库里的行数——反复改写、写完又删都会计入。提到它时用「写入」「改动」这类说法，不要说成「产出」「新增了多少代码量」。只统计代码文件，不含文档与配置。',
    '',
    JSON.stringify(facts, null, 2),
  ].join('\n')
}

export function fallbackSummary(facts: Facts): string {
  const lines = facts.windows.map((w) => {
    const reset = w.resetText === null ? '刷新时间未知' : `${w.resetText}后刷新`
    const risk = w.prediction.willDepleteBeforeReset ? '，按当前速度会在刷新前耗尽 ⚠️' : ''
    return `${w.tool} ${w.kind === '5h' ? '5小时窗口' : '周限额'}已用 ${w.usedPercent}%（${reset}）${risk}`
  })
  const code = facts.code.today
  const codeLine =
    code.added > 0
      ? `近 24 小时写入 ${code.addedText} 行代码、删除 ${code.removedText} 行，涉及 ${code.files} 个文件` +
        (code.topProjects[0] ? `，最多的是 ${code.topProjects[0].project}` : '')
      : '近 24 小时没有采集到代码改动'
  return ['[AI 不可用，以下为自动摘要]', ...lines, codeLine].join('\n')
}

export interface BriefingResult {
  content: string
  fromAi: boolean
}

/**
 * 走 CLI 的 claude 可执行文件。默认就叫 claude，用 AIUSAGE_CLAUDE_BIN 指绝对路径。
 * launchd 起的服务只有 PATH=/usr/bin:/bin:/usr/sbin:/sbin，装在 homebrew 或 nvm 下的
 * claude 一律找不到——这正是简报静默失败了 5 天的原因。
 */
const CLAUDE_BIN = process.env.AIUSAGE_CLAUDE_BIN ?? 'claude'

async function runClaude(prompt: string): Promise<string> {
  const { stdout } = await execFileAsync(CLAUDE_BIN, ['-p', prompt, '--model', 'haiku'], {
    timeout: 120_000,
    maxBuffer: 10 * 1024 * 1024,
    cwd: os.tmpdir(),
  })
  const text = stdout.trim()
  if (!text) throw new Error('claude -p 返回空内容')
  return text
}

export async function generateBriefing(db: Db, now: number): Promise<BriefingResult> {
  const facts = buildFacts(db, now)
  const factsJson = JSON.stringify(facts)
  try {
    const content = await runClaude(briefingPrompt(facts))
    saveBriefing(db, factsJson, content, now, true)
    return { content, fromAi: true }
  } catch (error) {
    // 兜底摘要同样入库。以前失败就什么都不写，结果页面继续展示上一份成功的简报，
    // 而那份可能已经是几天前的了——数字全对不上，还看不出它是旧的。
    // 宁可显示一段"没那么好看但是当下真实"的确定性摘要。
    console.error('AI 简报生成失败，改用兜底摘要:', error)
    const content = fallbackSummary(facts)
    saveBriefing(db, factsJson, content, now, false)
    return { content, fromAi: false }
  }
}
