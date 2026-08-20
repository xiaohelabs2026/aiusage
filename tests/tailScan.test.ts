import { describe, expect, it } from 'vitest'
import { createMemoryCursorStore, EMPTY_CURSOR } from '@/lib/fileCursor'
import { advanceCursor, planTailScan, type ScanTarget } from '@/lib/tailScan'

// 这里守的是「哪些文件这一轮要读、从哪个字节读起」。三条分支各自对应一种线上
// 已经发生过或必然发生的情况，判错了都不报错，只是安静地少数据或白烧 CPU。

const target = (name: string, mtimeSec: number, sizeBytes: number): ScanTarget => ({
  filePath: `/log/${name}`,
  mtimeSec,
  sizeBytes,
})

const paths = (plans: { file: ScanTarget }[]) => plans.map((p) => p.file.filePath)

describe('planTailScan', () => {
  it('没长新字节的文件整个跳过', () => {
    // 收益全在这一条：不这么做每轮要重读几十 MB，大头是早就不活跃的旧会话，
    // 只因它的 mtime 永远大于事件游标就被无休止地重读
    const store = createMemoryCursorStore()
    store.write('/log/a', { ...EMPTY_CURSOR, offset: 100 })
    expect(planTailScan([target('a', 999, 100)], store, 0)).toEqual([])
  })

  it('长了新字节就从上次的位置接着读', () => {
    const store = createMemoryCursorStore()
    store.write('/log/a', { ...EMPTY_CURSOR, offset: 100 })
    const plans = planTailScan([target('a', 999, 180)], store, 0)
    expect(plans).toHaveLength(1)
    expect(plans[0].cursor.offset).toBe(100)
  })

  it('头一次见到、且 mtime 早于冷线的文件记在末尾但不读', () => {
    // 否则启用增量的第一轮要把全部历史重跑一遍——积累久了就是上 GB、几百个文件。
    // 这些文件按老规矩本来就被 mtime 过滤掉了，行为没变。
    const store = createMemoryCursorStore()
    expect(planTailScan([target('old', 50, 4096)], store, 100)).toEqual([])
    expect(store.read('/log/old')).toEqual({ ...EMPTY_CURSOR, offset: 4096 })
  })

  it('头一次见到、mtime 晚于冷线的文件整读', () => {
    const store = createMemoryCursorStore()
    const plans = planTailScan([target('new', 200, 4096)], store, 100)
    expect(plans).toHaveLength(1)
    expect(plans[0].cursor).toEqual(EMPTY_CURSOR)
  })

  it('文件比游标还短说明被截断，游标作废从头重读', () => {
    // 续读只会读出一堆错位的垃圾，而且不报错
    const store = createMemoryCursorStore()
    store.write('/log/a', { offset: 5000, lineIndex: 42, context: '{"project":"x"}' })
    const plans = planTailScan([target('a', 999, 80)], store, 0)
    expect(plans).toHaveLength(1)
    expect(plans[0].cursor).toEqual(EMPTY_CURSOR) // 行号和上下文一并作废
  })

  it('截断判定优先于冷线：老 mtime 也要重读，不能记成已采过', () => {
    const store = createMemoryCursorStore()
    store.write('/log/a', { ...EMPTY_CURSOR, offset: 5000 })
    const plans = planTailScan([target('a', 50, 80)], store, 100)
    expect(paths(plans)).toEqual(['/log/a'])
  })

  it('顺带清掉已经不存在的文件的游标', () => {
    // Claude Code 有 30 天保留期，会话文件会被清掉
    const store = createMemoryCursorStore()
    store.write('/log/gone', { ...EMPTY_CURSOR, offset: 1 })
    store.write('/log/a', { ...EMPTY_CURSOR, offset: 1 })
    planTailScan([target('a', 999, 9)], store, 0)
    expect(store.read('/log/gone')).toBeNull()
    expect(store.read('/log/a')).not.toBeNull()
  })
})

describe('advanceCursor', () => {
  it('行号在原有基础上累加', () => {
    const next = advanceCursor(
      { offset: 100, lineIndex: 7, context: 'ctx' },
      { offset: 260, lines: 3, restarted: false },
    )
    expect(next).toEqual({ offset: 260, lineIndex: 10, context: 'ctx' })
  })

  it('从头重读时行号归零，否则去重键会整体错位', () => {
    // Codex 的去重键是 codex:<文件名>:<行号>，行号接着老的往上加，
    // 新文件的第 0 行会顶着老文件某一行的身份入库
    const next = advanceCursor(
      { offset: 5000, lineIndex: 42, context: '' },
      { offset: 30, lines: 2, restarted: true },
    )
    expect(next.lineIndex).toBe(2)
  })

  it('不传 context 就沿用旧的', () => {
    const next = advanceCursor(
      { offset: 0, lineIndex: 0, context: '{"project":"demo"}' },
      { offset: 10, lines: 1, restarted: false },
    )
    expect(next.context).toBe('{"project":"demo"}')
  })
})
