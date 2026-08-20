import { describe, expect, it } from 'vitest'
import { briefingPrompt, buildFacts, fallbackSummary } from '@/lib/briefing'
import { formatTokens } from '@/lib/format'
import { createDb, insertCodeEdits, insertEvents, insertSnapshots } from '@/lib/db'

const NOW = 1_784_000_000

function seededDb() {
  const db = createDb(':memory:')
  insertSnapshots(db, [
    {
      tool: 'claude',
      connected: true,
      windows: [
        { kind: '5h', usedPercent: 40, resetsAt: NOW + 3600 },
        { kind: '7d', usedPercent: 30, resetsAt: NOW + 86400 },
      ],
      capturedAt: NOW - 1800,
    },
    {
      tool: 'claude',
      connected: true,
      windows: [
        { kind: '5h', usedPercent: 55, resetsAt: NOW + 3600 },
        { kind: '7d', usedPercent: 31, resetsAt: NOW + 86400 },
      ],
      capturedAt: NOW,
    },
  ])
  insertEvents(db, [
    {
      tool: 'claude',
      ts: NOW - 600,
      model: 'claude-fable-5',
      project: 'aiusage',
      inputTokens: 1000,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 200,
      dedupeKey: 'claude:x1',
    },
    {
      tool: 'codex',
      ts: NOW - 300,
      model: 'gpt-5.5',
      project: 'demo',
      inputTokens: 400,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 100,
      dedupeKey: 'codex:x1',
    },
  ])
  insertCodeEdits(db, [
    { tool: 'claude', ts: NOW - 600, project: 'aiusage', filePath: '/r/a.ts', category: 'code', added: 120, removed: 8, dedupeKey: 'claude:e1' },
    { tool: 'codex', ts: NOW - 300, project: 'demo', filePath: '/d/b.go', category: 'code', added: 30, removed: 0, dedupeKey: 'codex:e1' },
    // 文档不该进简报——「今天写了多少代码」里混进 README 会让这句话失真
    { tool: 'claude', ts: NOW - 400, project: 'aiusage', filePath: '/r/README.md', category: 'docs', added: 999, removed: 0, dedupeKey: 'claude:e2' },
  ])
  return db
}

describe('buildFacts', () => {
  it('汇总窗口现状、预测与 token 分布', () => {
    const facts = buildFacts(seededDb(), NOW)
    const claude5h = facts.windows.find((w) => w.tool === 'claude' && w.kind === '5h')
    expect(claude5h?.usedPercent).toBe(55)
    expect(claude5h?.minutesToReset).toBe(60)
    // 同时给人话时长：只喂分钟数模型会写「距刷新还有 282 分钟」，
    // 而同屏的卡片写的是「4 小时 42 分后刷新」，读者得自己换算
    expect(claude5h?.resetText).toBe('1 小时')
    expect(claude5h?.prediction.ratePerMinute).toBeCloseTo(0.5)
    expect(facts.today.byModel.some((m) => m.key === 'claude-fable-5')).toBe(true)
    expect(facts.today.byTool.some((t) => t.key === 'codex')).toBe(true)
    // token 也给排版好的写法：只喂裸整数，模型实测把 112,504,191 写成「111 亿」，
    // 差 100 倍，还在同一段里说出「总共 26 亿、其中一个项目 111 亿」这种部分大于整体的话
    for (const row of facts.today.byTool) {
      expect(row.inputText).toBe(formatTokens(row.inputTokens))
      expect(row.outputText).toBe(formatTokens(row.outputTokens))
    }
  })

  it('提示词要求照抄 Text 字段、禁止自行换算单位', () => {
    const prompt = briefingPrompt(buildFacts(seededDb(), NOW))
    expect(prompt).toContain('原样照抄')
    expect(prompt).toContain('不要换算成「亿」「万」')
  })
})

describe('代码产出进入事实源', () => {
  it('按工具与项目给出写入行数，只算代码文件', () => {
    // 999 行的 README 必须被挡在外面，否则简报会说「今天写了一千多行代码」
    const { code } = buildFacts(seededDb(), NOW)
    expect(code.today.added).toBe(150)
    expect(code.today.addedText).toBe('150')
    expect(code.today.removedText).toBe('8')
    expect(code.today.byTool.map((t) => t.tool)).toEqual(['claude', 'codex'])
    expect(code.today.topProjects[0].project).toBe('aiusage')
  })

  it('提示词里必须写明「不是最终留在仓库的行数」', () => {
    // 不点破这层，模型会把它写成「今天产出了 N 行代码」，读起来像净产出
    const prompt = briefingPrompt(buildFacts(seededDb(), NOW))
    expect(prompt).toContain('不等于最终留在仓库里的行数')
    expect(prompt).toContain('addedText')
  })

  it('兜底摘要也带上代码产出', () => {
    const text = fallbackSummary(buildFacts(seededDb(), NOW))
    expect(text).toContain('150')
    expect(text).toContain('aiusage')
  })

  it('没有改动时兜底摘要说「没有采集到」，不说 0 行', () => {
    const db = createDb(':memory:')
    expect(fallbackSummary(buildFacts(db, NOW))).toContain('没有采集到代码改动')
  })
})

describe('briefingPrompt', () => {
  it('包含只解读不计算的指令与 facts JSON', () => {
    const facts = buildFacts(seededDb(), NOW)
    const prompt = briefingPrompt(facts)
    expect(prompt).toContain('只解读以下数字')
    expect(prompt).toContain('不要自行计算或编造数字')
    expect(prompt).toContain('"usedPercent": 55')
  })
})

describe('fallbackSummary', () => {
  it('AI 不可用时产出纯文本摘要', () => {
    const facts = buildFacts(seededDb(), NOW)
    const text = fallbackSummary(facts)
    expect(text).toContain('[AI 不可用，以下为自动摘要]')
    expect(text).toContain('55%')
  })
})
