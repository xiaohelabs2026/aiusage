import { beforeEach, describe, expect, it } from 'vitest'
import {
  codeEditFilesByProject,
  codeEditTotals,
  codeEditsByDay,
  codeEditsByProject,
  createDb,
  firstCodeEditDate,
  insertCodeEdits,
  readMeta,
  writeMeta,
  type Db,
} from '@/lib/db'
import { buildDailySeries, categoriesFor, dayDiff, groupProjects, startOfDayTs } from '@/lib/codeOutput'
import { dateKeyOf } from '@/lib/detail'
import type { CodeEdit } from '@/lib/types'

const NOW = Math.floor(Date.now() / 1000)
const DAY = 86400

const edit = (over: Partial<CodeEdit> & { dedupeKey: string }): CodeEdit => ({
  tool: 'claude',
  ts: NOW,
  project: 'aiusage',
  filePath: '/repo/a.ts',
  category: 'code',
  added: 10,
  removed: 2,
  ...over,
})

let db: Db
beforeEach(() => {
  db = createDb(':memory:')
})

describe('insertCodeEdits', () => {
  it('同一 dedupe_key 重复写入只算一次', () => {
    // 采集器会反复扫同一个文件（mtime 一变就整份重读），不去重的话
    // 每扫一遍数字就翻一倍，而且没有任何报错
    insertCodeEdits(db, [edit({ dedupeKey: 'k1' })])
    insertCodeEdits(db, [edit({ dedupeKey: 'k1' })])
    expect(codeEditTotals(db, 0, null).added).toBe(10)
  })

  it('空数组不报错', () => {
    insertCodeEdits(db, [])
    expect(codeEditTotals(db, 0, null).added).toBe(0)
  })
})

describe('codeEditsByDay', () => {
  it('按天 × 工具汇总', () => {
    insertCodeEdits(db, [
      edit({ dedupeKey: 'a', tool: 'claude', added: 10, removed: 1 }),
      edit({ dedupeKey: 'b', tool: 'claude', added: 5, removed: 2 }),
      edit({ dedupeKey: 'c', tool: 'codex', added: 7, removed: 0 }),
    ])
    const rows = codeEditsByDay(db, 0, null)
    const today = dateKeyOf(NOW)
    expect(rows).toContainEqual({ date: today, tool: 'claude', added: 15, removed: 3 })
    expect(rows).toContainEqual({ date: today, tool: 'codex', added: 7, removed: 0 })
  })

  it('日界与明细页同口径——用本地时区，不是 UTC', () => {
    // SQL 里若漏了 'localtime'，东八区在 UTC 早八点之前的改动会被记到前一天，
    // 页面上表现为「今天写的代码算到昨天头上」
    insertCodeEdits(db, [edit({ dedupeKey: 'x', ts: NOW })])
    expect(codeEditsByDay(db, 0, null)[0].date).toBe(dateKeyOf(NOW))
  })

  it('sinceTs 之前的不返回', () => {
    insertCodeEdits(db, [
      edit({ dedupeKey: 'old', ts: NOW - 40 * DAY }),
      edit({ dedupeKey: 'new', ts: NOW }),
    ])
    expect(codeEditsByDay(db, NOW - 7 * DAY, null)).toHaveLength(1)
  })
})

describe('分类过滤', () => {
  beforeEach(() => {
    insertCodeEdits(db, [
      edit({ dedupeKey: 'c1', category: 'code', added: 100 }),
      edit({ dedupeKey: 'd1', category: 'docs', added: 30, filePath: '/repo/R.md' }),
      edit({ dedupeKey: 'g1', category: 'config', added: 5, filePath: '/repo/p.json' }),
    ])
  })

  it('只看 code 时文档与配置不计入', () => {
    expect(codeEditTotals(db, 0, ['code']).added).toBe(100)
  })

  it('null 表示全部', () => {
    expect(codeEditTotals(db, 0, null).added).toBe(135)
  })

  it('空数组不能被当成「全部」', () => {
    // 传空数组是调用方的逻辑错误；若拼成 IN () 让 SQL 报错，或悄悄退化成全量，
    // 都比返回 0 更难查。这里明确约定：空集合就是空结果。
    expect(codeEditTotals(db, 0, []).added).toBe(0)
  })
})

describe('codeEditsByProject', () => {
  it('按项目 × 工具汇总，文件数去重', () => {
    insertCodeEdits(db, [
      edit({ dedupeKey: 'p1', project: 'aiusage', filePath: '/a.ts', added: 10 }),
      edit({ dedupeKey: 'p2', project: 'aiusage', filePath: '/a.ts', added: 20 }), // 同一文件改两次
      edit({ dedupeKey: 'p3', project: 'aiusage', filePath: '/b.ts', added: 5 }),
      edit({ dedupeKey: 'p4', project: 'other', filePath: '/c.ts', added: 1 }),
    ])
    const rows = codeEditsByProject(db, 0, null)
    expect(rows).toContainEqual({ project: 'aiusage', tool: 'claude', added: 35, removed: 6, files: 2 })
    expect(rows.find((r) => r.project === 'other')?.files).toBe(1)
  })

  it('按新增行数降序，排行榜第一名在最前', () => {
    insertCodeEdits(db, [
      edit({ dedupeKey: 's1', project: '小', added: 1 }),
      edit({ dedupeKey: 's2', project: '大', added: 999 }),
    ])
    expect(codeEditsByProject(db, 0, null)[0].project).toBe('大')
  })
})

describe('codeEditTotals', () => {
  it('活跃天数按不同日期去重，不是按条数', () => {
    // 日均新增拿它当分母。用条数当分母会把「一天改 50 次」算成 50 天，日均直接失真
    insertCodeEdits(db, [
      edit({ dedupeKey: 't1', ts: NOW }),
      edit({ dedupeKey: 't2', ts: NOW - 60 }),
      edit({ dedupeKey: 't3', ts: NOW - 3 * DAY }),
    ])
    expect(codeEditTotals(db, 0, null).activeDays).toBe(2)
  })

  it('文件数跨项目去重', () => {
    insertCodeEdits(db, [
      edit({ dedupeKey: 'f1', filePath: '/a.ts' }),
      edit({ dedupeKey: 'f2', filePath: '/a.ts' }),
      edit({ dedupeKey: 'f3', filePath: '/b.ts' }),
    ])
    expect(codeEditTotals(db, 0, null).files).toBe(2)
  })

  it('空库返回全 0 而不是 null', () => {
    // SUM 在空表上返回 NULL，直接透出去页面会显示 "null 行"
    expect(codeEditTotals(db, 0, null)).toEqual({ added: 0, removed: 0, files: 0, activeDays: 0 })
  })
})

describe('firstCodeEditDate', () => {
  it('给出最早一条改动的日期，用于 all 区间定起点', () => {
    insertCodeEdits(db, [
      edit({ dedupeKey: 'e1', ts: NOW - 10 * DAY }),
      edit({ dedupeKey: 'e2', ts: NOW }),
    ])
    expect(firstCodeEditDate(db, null)).toBe(dateKeyOf(NOW - 10 * DAY))
  })

  it('空库返回 null', () => {
    expect(firstCodeEditDate(db, null)).toBeNull()
  })
})

describe('meta 读写', () => {
  it('写入后能读回，覆盖写以最后一次为准', () => {
    expect(readMeta(db, 'edits_cursor_ts')).toBeNull()
    writeMeta(db, 'edits_cursor_ts', '100')
    writeMeta(db, 'edits_cursor_ts', '200')
    expect(readMeta(db, 'edits_cursor_ts')).toBe('200')
  })
})

describe('dayDiff', () => {
  it('跨夏令时的日期差仍是整数天', () => {
    // 用本地 Date 相减，跨 DST 的那一天会得到 23 或 25 小时，取整后差一天。
    // 页面表现是柱状图少一根或多一根空柱。
    expect(dayDiff('2026-03-07', '2026-03-09')).toBe(2)
    expect(dayDiff('2026-11-01', '2026-11-02')).toBe(1)
    expect(dayDiff('2026-08-09', '2026-08-09')).toBe(0)
  })
})

describe('buildDailySeries', () => {
  it('没有改动的那天补零，不能跳过', () => {
    // 只画有数据的天会把「周末两天没写代码」压缩掉，剩下的柱子连成假的高位平线
    const rows = [
      { date: '2026-08-07', tool: 'claude' as const, added: 10, removed: 1 },
      { date: '2026-08-09', tool: 'claude' as const, added: 5, removed: 0 },
    ]
    const series = buildDailySeries(rows, '2026-08-09', '2026-08-07')
    expect(series.map((d) => d.date)).toEqual(['2026-08-07', '2026-08-08', '2026-08-09'])
    expect(series[1].byTool).toEqual({})
  })

  it('同一天多个工具并列', () => {
    const rows = [
      { date: '2026-08-09', tool: 'claude' as const, added: 10, removed: 1 },
      { date: '2026-08-09', tool: 'codex' as const, added: 3, removed: 0 },
    ]
    const series = buildDailySeries(rows, '2026-08-09', '2026-08-09')
    expect(series[0].byTool).toEqual({
      claude: { added: 10, removed: 1 },
      codex: { added: 3, removed: 0 },
    })
  })

  it('区间外的行不会混进来', () => {
    const rows = [{ date: '2026-07-01', tool: 'claude' as const, added: 99, removed: 0 }]
    expect(buildDailySeries(rows, '2026-08-09', '2026-08-08')).toEqual([
      { date: '2026-08-08', byTool: {} },
      { date: '2026-08-09', byTool: {} },
    ])
  })
})

describe('codeEditFilesByProject / groupProjects', () => {
  it('同一文件被两个工具都改过时只数一次', () => {
    // 按 (项目,工具) 分组的 files 相加会得到 2。这个偏差不报错，
    // 只让「改了几个文件」悄悄虚高，所以要单独查一次
    insertCodeEdits(db, [
      edit({ dedupeKey: 'm1', tool: 'claude', project: 'p', filePath: '/shared.ts' }),
      edit({ dedupeKey: 'm2', tool: 'codex', project: 'p', filePath: '/shared.ts' }),
    ])
    expect(codeEditsByProject(db, 0, null).reduce((s, r) => s + r.files, 0)).toBe(2) // 相加的错误结果
    expect(codeEditFilesByProject(db, 0, null)).toEqual([{ project: 'p', files: 1 }]) // 正确结果
  })

  it('合并成按项目的排行，工具拆分按新增降序', () => {
    const rows = [
      { project: 'a', tool: 'claude' as const, added: 10, removed: 1, files: 1 },
      { project: 'a', tool: 'codex' as const, added: 50, removed: 0, files: 1 },
      { project: 'b', tool: 'claude' as const, added: 5, removed: 0, files: 1 },
    ]
    const groups = groupProjects(rows, [{ project: 'a', files: 1 }, { project: 'b', files: 1 }])
    expect(groups.map((g) => g.project)).toEqual(['a', 'b'])
    expect(groups[0]).toMatchObject({ added: 60, removed: 1, files: 1 })
    expect(groups[0].byTool.map((t) => t.tool)).toEqual(['codex', 'claude'])
  })

  it('缺文件数的项目按 0 处理，不能是 undefined', () => {
    const groups = groupProjects([{ project: 'x', tool: 'claude', added: 1, removed: 0, files: 9 }], [])
    expect(groups[0].files).toBe(0)
  })
})

describe('startOfDayTs', () => {
  it('落在本地零点，与 dateKeyOf 互为逆运算', () => {
    const key = dateKeyOf(NOW)
    expect(dateKeyOf(startOfDayTs(key))).toBe(key)
    expect(new Date(startOfDayTs(key) * 1000).getHours()).toBe(0)
  })
})

describe('categoriesFor', () => {
  it('code 只放代码，all 返回 null 表示不过滤', () => {
    expect(categoriesFor('code')).toEqual(['code'])
    expect(categoriesFor('all')).toBeNull()
  })
})
