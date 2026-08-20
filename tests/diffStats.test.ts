import { describe, expect, it } from 'vitest'
import { countLineDiff, countLines, countStructuredPatch, countUnifiedDiff } from '@/lib/diffStats'

// 这三个函数是整个「代码产出」功能的度量原点：页面上每一个数字最终都由它们相加而来。
// 多算或少算一行不会有任何编译错误、也不会报异常，只会让统计安静地偏掉，
// 所以边界情况必须逐个钉死。

describe('countStructuredPatch', () => {
  it('按行首符号区分增删，上下文行不计入', () => {
    const hunks = [
      {
        lines: [
          ' 上下文一',
          '-被删掉的',
          '+新写的甲',
          '+新写的乙',
          ' 上下文二',
        ],
      },
    ]
    expect(countStructuredPatch(hunks)).toEqual({ added: 2, removed: 1 })
  })

  it('多个 hunk 累加', () => {
    const hunks = [
      { lines: ['+a', '-b'] },
      { lines: ['+c', '+d', '-e'] },
    ]
    expect(countStructuredPatch(hunks)).toEqual({ added: 3, removed: 2 })
  })

  it('「\\ No newline at end of file」不能算成增删', () => {
    // diff 里这行以反斜杠开头，是元信息不是内容。实测日志里确实出现过。
    const hunks = [{ lines: ['-旧的末行', '+新的末行', '\\ No newline at end of file'] }]
    expect(countStructuredPatch(hunks)).toEqual({ added: 1, removed: 1 })
  })

  it('空 patch 与缺失 lines 都算 0，不抛异常', () => {
    // type: "create" 的结果行 structuredPatch 就是空数组，走的是另一条路径，
    // 这里只需保证它不炸
    expect(countStructuredPatch([])).toEqual({ added: 0, removed: 0 })
    expect(countStructuredPatch([{}])).toEqual({ added: 0, removed: 0 })
  })
})

describe('countUnifiedDiff', () => {
  it('解析标准 unified diff', () => {
    const diff = [
      '@@ -22,3 +22,2 @@',
      ' \tpage.MustNavigate("x").',
      '-\t\tMustWaitLoad().',
      ' \t\tMustElement(`div#app`)',
    ].join('\n')
    expect(countUnifiedDiff(diff)).toEqual({ added: 0, removed: 1 })
  })

  it('@@ 之前的文件头不能被当成增删行', () => {
    // --- / +++ 是文件头。不排掉的话每个 diff 都会凭空多出一增一删。
    const diff = [
      '--- a/foo.go',
      '+++ b/foo.go',
      '@@ -1,2 +1,2 @@',
      '-旧',
      '+新',
    ].join('\n')
    expect(countUnifiedDiff(diff)).toEqual({ added: 1, removed: 1 })
  })

  it('正文里以 --- / +++ 开头的内容行要照常计入', () => {
    // 进入 hunk 之后，「+++foo」是一行内容为「++foo」的新增行，不是文件头。
    // 用「是否已进入 @@」而不是「行首长得像不像」来判断，才不会误杀。
    const diff = ['@@ -1,1 +1,2 @@', '+++ 这是内容', '--- 这也是内容'].join('\n')
    expect(countUnifiedDiff(diff)).toEqual({ added: 1, removed: 1 })
  })

  it('多个 hunk 累加，空串算 0', () => {
    const diff = ['@@ -1,1 +1,1 @@', '+a', '@@ -9,1 +9,2 @@', '+b', '-c'].join('\n')
    expect(countUnifiedDiff(diff)).toEqual({ added: 2, removed: 1 })
    expect(countUnifiedDiff('')).toEqual({ added: 0, removed: 0 })
  })
})

describe('countLineDiff', () => {
  it('只算真正变了的行，共同的上下文不计入', () => {
    // 这是整个回退路径的立身之本：若退化成「新文本全算新增、旧文本全算删除」，
    // 改一行会被记成改五行，与主会话的真实 diff 口径就对不上了
    const before = '一\n二\n三\n四\n'
    const after = '一\n改过的\n三\n四\n'
    expect(countLineDiff(before, after)).toEqual({ added: 1, removed: 1 })
  })

  it('纯新增与纯删除', () => {
    expect(countLineDiff('a\nb\n', 'a\n新\nb\n')).toEqual({ added: 1, removed: 0 })
    expect(countLineDiff('a\n删\nb\n', 'a\nb\n')).toEqual({ added: 0, removed: 1 })
  })

  it('完全相同则一行都不算', () => {
    expect(countLineDiff('a\nb\n', 'a\nb\n')).toEqual({ added: 0, removed: 0 })
  })

  it('空串两端：新建与清空', () => {
    expect(countLineDiff('', 'a\nb\n')).toEqual({ added: 2, removed: 0 })
    expect(countLineDiff('a\nb\n', '')).toEqual({ added: 0, removed: 2 })
    expect(countLineDiff('', '')).toEqual({ added: 0, removed: 0 })
  })

  it('整段换掉时增删都是全量', () => {
    expect(countLineDiff('a\nb\n', 'x\ny\nz\n')).toEqual({ added: 3, removed: 2 })
  })

  it('行序调换：识别得出更长的公共子序列', () => {
    // LCS 会保留 a、c 两行，只把 b 记成一删一增
    expect(countLineDiff('a\nb\nc\n', 'a\nc\nb\n')).toEqual({ added: 1, removed: 1 })
  })

  it('超大输入退化成整块替换，不能卡死', () => {
    // DP 是 O(n×m)，五千行见方已经两千五百万格。宁可数字偏大也不要让采集卡住。
    const big = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join('\n')
    expect(countLineDiff(big(5001, 'a'), big(5002, 'a'))).toEqual({ added: 5002, removed: 5001 })
  })
})

describe('countLines', () => {
  it('结尾的换行不多算一行', () => {
    // 新建文件时按 content 全算新增。文本几乎都以 \n 结尾，
    // 按 split('\n').length 会给每个文件凭空多加一行。
    expect(countLines('a\nb\n')).toBe(2)
    expect(countLines('a\nb')).toBe(2)
  })

  it('空串是 0 行，单个换行是 1 行', () => {
    expect(countLines('')).toBe(0)
    expect(countLines('\n')).toBe(1)
  })
})
