import { describe, expect, it } from 'vitest'
import { ratioColor, severityOf, SEVERITY_COLOR } from '@/lib/severity'

// 这些阈值决定卡片什么时候变橙、什么时候变红，也决定 ToolCard 会不会升级成
// 跨列大卡（CRITICAL_PERCENT 同为 80）。都是裸数字，改动不会有任何编译错误，
// 只会让告警提前或延后触发——这类漂移只能靠边界用例钉住。

describe('severityOf', () => {
  it('三档分界正好落在 60 与 80', () => {
    expect(severityOf(59.9)).toBe('ok')
    expect(severityOf(60)).toBe('warn')
    expect(severityOf(79.9)).toBe('warn')
    expect(severityOf(80)).toBe('danger')
  })

  it('两端不产生意外档位', () => {
    expect(severityOf(0)).toBe('ok')
    expect(severityOf(100)).toBe('danger')
    // 接口偶尔会给出略超 100 的值，不能掉档
    expect(severityOf(120)).toBe('danger')
  })
})

describe('ratioColor', () => {
  it('回本倍数分界落在 2× 与 1×', () => {
    expect(ratioColor(2)).toBe(SEVERITY_COLOR.ok)
    expect(ratioColor(1.99)).toBe(SEVERITY_COLOR.warn)
    expect(ratioColor(1)).toBe(SEVERITY_COLOR.warn)
    expect(ratioColor(0.99)).toBe(SEVERITY_COLOR.danger)
  })

  it('null 是「没有订阅/数据不可用」，不能显示成亏本的红色', () => {
    // 账单页用 null 表示这个月数据不可采集；渲染成红色会让人以为钱白烧了
    expect(ratioColor(null)).toBe('var(--muted)')
    expect(ratioColor(null)).not.toBe(SEVERITY_COLOR.danger)
  })

  it('0 倍是真的一分钱没回本，该红', () => {
    expect(ratioColor(0)).toBe(SEVERITY_COLOR.danger)
  })
})
