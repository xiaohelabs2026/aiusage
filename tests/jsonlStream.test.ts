import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { forEachLine, forEachLineFrom } from '@/lib/jsonlStream'

// 这个模块存在的唯一理由是内存和增量：会话 jsonl 能长到几百 MB，
// readFileSync + split('\n') 峰值内存会超过 1GB；而主循环每 60 秒一拍，
// 整读一遍才拿到末尾那几行新内容。行为上它必须和整读完全等价，否则换过去会
// 静默地少算数据。

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiusage-stream-'))
const write = (name: string, content: string) => {
  const p = path.join(dir, name)
  fs.writeFileSync(p, content)
  return p
}
const append = (p: string, content: string) => {
  fs.appendFileSync(p, content)
  return p
}

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const collect = async (filePath: string): Promise<string[]> => {
  const lines: string[] = []
  await forEachLine(filePath, (line) => lines.push(line))
  return lines
}

/** out = 读出来的行；lines = 计数（TailRead 自带），两者刻意不同名 */
const collectFrom = async (filePath: string, offset: number) => {
  const out: string[] = []
  const read = await forEachLineFrom(filePath, offset, (line) => out.push(line))
  return { out, ...read }
}

describe('forEachLine', () => {
  it('逐行读出，与 split(\'\\n\') 的可见行一致', async () => {
    expect(await collect(write('a.jsonl', '{"a":1}\n{"b":2}\n'))).toEqual(['{"a":1}', '{"b":2}'])
  })

  it('结尾没有换行时最后一行不能丢', async () => {
    expect(await collect(write('b.jsonl', '{"a":1}\n{"b":2}'))).toEqual(['{"a":1}', '{"b":2}'])
  })

  it('空文件读出零行', async () => {
    expect(await collect(write('c.jsonl', ''))).toEqual([])
  })

  it('空行照样交出去，不能被吞掉', async () => {
    expect(await collect(write('c2.jsonl', 'a\n\nb\n'))).toEqual(['a', '', 'b'])
  })

  it('超长单行不会被截断', async () => {
    // 真实日志里单行能到几 MB（一次 Write 的整份文件内容）
    const huge = `{"x":"${'z'.repeat(2_000_000)}"}`
    const lines = await collect(write('d.jsonl', `${huge}\n{"y":1}\n`))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toHaveLength(huge.length)
  })

  it('文件不存在时抛错，由调用方决定怎么兜', async () => {
    await expect(collect(path.join(dir, '不存在.jsonl'))).rejects.toThrow()
  })
})

describe('forEachLineFrom', () => {
  it('末行带换行时偏移停在文件末尾', async () => {
    const p = write('t1.jsonl', 'a\nb\n')
    expect(await collectFrom(p, 0)).toMatchObject({ out: ['a', 'b'], offset: 4, lines: 2 })
  })

  it('从上次的偏移继续，只读到新追加的那部分', async () => {
    const p = write('t2.jsonl', 'a\nb\n')
    const first = await collectFrom(p, 0)
    append(p, 'c\nd\n')
    const second = await collectFrom(p, first.offset)
    expect(second.out).toEqual(['c', 'd'])
    expect(second.offset).toBe(8)
  })

  it('偏移已到末尾时一行都不读', async () => {
    const p = write('t3.jsonl', 'a\nb\n')
    expect(await collectFrom(p, 4)).toMatchObject({ out: [], offset: 4 })
  })

  it('结尾那半行交出去解析，但偏移不推过它', async () => {
    // 不交出去的话，一个写完就不再追加的会话，最后一条记录永远采不到；
    // 推过去的话，下一轮从半行中间续读，后面全部错开
    const p = write('t4.jsonl', 'a\nhalf')
    const r = await collectFrom(p, 0)
    expect(r.out).toEqual(['a', 'half'])
    expect(r.offset).toBe(2)
    expect(r.lines).toBe(1) // 只数完整行
  })

  it('半行补全后重读一次，重复由入库去重挡掉', async () => {
    const p = write('t5.jsonl', 'a\nhal')
    const first = await collectFrom(p, 0)
    expect(first.out).toEqual(['a', 'hal'])
    append(p, 'f\n')
    const second = await collectFrom(p, first.offset)
    expect(second.out).toEqual(['half']) // 'hal' 被重读，这次是完整的
    expect(second.offset).toBe(7)
  })

  it('文件被截断时从头重读并标记 restarted', async () => {
    const p = write('t6.jsonl', 'aaaa\nbbbb\n')
    write('t6.jsonl', 'x\n')
    const r = await collectFrom(p, 10)
    expect(r).toMatchObject({ out: ['x'], offset: 2, restarted: true })
  })

  it('偏移正好等于新长度时不算截断', async () => {
    const p = write('t7.jsonl', 'ab\n')
    expect(await collectFrom(p, 3)).toMatchObject({ out: [], restarted: false })
  })

  it('偏移是字节不是字符，跨 chunk 的多字节汉字不能被切坏', async () => {
    // 读流按 64KB 分块，UTF-8 汉字三字节，边界必然落在某个字符中间。
    // 按字符算偏移的话，下一轮的起点会整体偏移，读出来全是乱码。
    const line = `{"t":"${'中文内容'.repeat(400)}"}` // 单行约 4.8KB
    const content =
      Array.from({ length: 40 }, (_, i) => line.replace('"t"', `"t${i}"`)).join('\n') + '\n'
    const p = write('t9.jsonl', content)

    const r = await collectFrom(p, 0)
    expect(r.out).toHaveLength(40)
    expect(r.out.every((l) => l.includes('中文内容') && !l.includes('\uFFFD'))).toBe(true)
    expect(r.offset).toBe(Buffer.byteLength(content))
    expect(r.offset).toBeGreaterThan(64 * 1024)

    // 接着往下读应当什么都没有
    expect((await collectFrom(p, r.offset)).out).toEqual([])
  })

  it('CRLF 行尾的 \\r 被剥掉，偏移仍按真实字节算', async () => {
    const p = write('t10.jsonl', 'a\r\nb\r\n')
    const r = await collectFrom(p, 0)
    expect(r.out).toEqual(['a', 'b'])
    expect(r.offset).toBe(6)
  })
})
