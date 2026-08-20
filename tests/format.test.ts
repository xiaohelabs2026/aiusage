import { describe, expect, it } from 'vitest'
import { formatDuration, formatLines, formatRelativeTime } from '@/lib/format'

describe('formatDuration', () => {
  it('分档给出人话时长', () => {
    expect(formatDuration(30)).toBe('不到 1 分钟')
    expect(formatDuration(24 * 60)).toBe('24 分钟')
    expect(formatDuration(3600)).toBe('1 小时')
    expect(formatDuration(119 * 60)).toBe('1 小时 59 分')
    expect(formatDuration(6 * 86400)).toBe('6 天')
    expect(formatDuration(6 * 86400 + 16 * 3600)).toBe('6 天 16 小时')
  })

  it('线上那个读不懂的 4586 分钟现在是 3 天 4 小时', () => {
    expect(formatDuration(4586 * 60)).toBe('3 天 4 小时')
  })

  it('负数与 0 不产生奇怪输出', () => {
    expect(formatDuration(0)).toBe('不到 1 分钟')
    expect(formatDuration(-100)).toBe('不到 1 分钟')
  })
})

describe('formatLines', () => {
  it('一万以下给准确值，带千分位', () => {
    // 行数是能对着 git diff 数出来的，缩写会让人以为统计错了
    expect(formatLines(0)).toBe('0')
    expect(formatLines(842)).toBe('842')
    expect(formatLines(6999)).toBe('6,999')
    expect(formatLines(9999)).toBe('9,999')
  })

  it('上万之后才缩写', () => {
    expect(formatLines(10_000)).toBe('10.0K')
    expect(formatLines(16_323)).toBe('16.3K')
    expect(formatLines(2_400_000)).toBe('2.4M')
  })
})

describe('formatRelativeTime', () => {
  const NOW = 1_785_000_000

  it('刚生成的显示「刚刚」', () => {
    expect(formatRelativeTime(NOW - 10, NOW)).toBe('刚刚')
  })

  it('几天前的一眼能看出是几天前', () => {
    // 这正是踩过的坑：只显示 14:15:33 会让 5 天前的简报看着像今天下午的
    expect(formatRelativeTime(NOW - 5 * 86400 - 3600, NOW)).toBe('5 天 1 小时前')
    expect(formatRelativeTime(NOW - 3 * 3600, NOW)).toBe('3 小时前')
  })
})
