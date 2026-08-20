import fs from 'fs'

const NEWLINE = 0x0a
const CARRIAGE_RETURN = 0x0d
const EMPTY = Buffer.alloc(0)

export interface TailRead {
  /** 下次从这个字节偏移继续。只推进到最后一个换行符之后，半行不算数。 */
  offset: number
  /** 本次消费掉的完整行数（不含结尾那半行） */
  lines: number
  /** 文件比游标还短，本次已从头重读 */
  restarted: boolean
}

/** 按字节切行是安全的：0x0A 不可能出现在 UTF-8 多字节序列的内部 */
function decodeLine(buf: Buffer): string {
  const end = buf.length > 0 && buf[buf.length - 1] === CARRIAGE_RETURN ? buf.length - 1 : buf.length
  return buf.toString('utf8', 0, end)
}

/**
 * 从指定字节偏移往后逐行读。
 *
 * 存在的理由是主循环每 60 秒一拍，而活跃会话文件只在末尾追加：整读一遍才拿到
 * 那几行新内容，代价随文件长度线性增长。重度使用下每轮能重读几十 MB，而其中大头
 * 往往是早就不活跃的旧会话——只因它的 mtime 永远大于事件游标，被无休止地重读。
 *
 * 三条约定是这个函数的全部要点：
 *
 *   1. 偏移只推进到最后一个换行符。文件随时可能正被写到一半，把半行 JSON 当成
 *      一行记进游标，后面所有内容都会错开一个字节。
 *   2. 结尾那半行照样交给调用方解析，只是不推进偏移。否则一个写完最后一行就
 *      再不追加的会话，它的最后一条记录永远采不到。重复解析由入库去重挡掉。
 *   3. 文件比偏移还短就从头重读。会话被截断或换成同名的另一个文件时，按老偏移
 *      续读只会读出一堆错位的垃圾。
 */
export async function forEachLineFrom(
  filePath: string,
  startOffset: number,
  onLine: (line: string) => void,
): Promise<TailRead> {
  const handle = await fs.promises.open(filePath, 'r')
  try {
    const { size } = await handle.stat()
    const restarted = startOffset > size
    const start = restarted ? 0 : startOffset

    let read = 0
    let lines = 0
    let rest = EMPTY

    if (start < size) {
      const stream = handle.createReadStream({ start })
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        read += chunk.length
        const buf = rest.length === 0 ? chunk : Buffer.concat([rest, chunk])
        let from = 0
        let nl = buf.indexOf(NEWLINE)
        while (nl !== -1) {
          onLine(decodeLine(buf.subarray(from, nl)))
          lines += 1
          from = nl + 1
          nl = buf.indexOf(NEWLINE, from)
        }
        // subarray 是视图不是拷贝，会把整个 chunk 钉在内存里。行很短而 chunk
        // 是 64KB，攒下来的都是几万倍于内容的空壳，所以这里必须复制一份。
        rest = from === buf.length ? EMPTY : Buffer.from(buf.subarray(from))
      }
    }

    if (rest.length > 0) onLine(decodeLine(rest))

    return { offset: start + read - rest.length, lines, restarted }
  } finally {
    await handle.close().catch(() => {})
  }
}

/**
 * 整个文件逐行读一遍。
 *
 * 不用 readFileSync + split('\n')：长期使用的会话 jsonl 能长到几百 MB。整读会先把
 * 它变成 JS 字符串（UTF-16 内部表示直接翻倍），再 split 出一个同样量级的数组，
 * 一个 300MB 出头的文件峰值内存就超过 1GB。
 *
 * 先 open 再建流，是为了让「文件不存在」确定地抛出来。挂在流上的 error 事件是
 * 异步的，能不能穿透 for-await 取决于 readline 的转发行为，不该赌。
 */
export async function forEachLine(
  filePath: string,
  onLine: (line: string) => void,
): Promise<void> {
  await forEachLineFrom(filePath, 0, onLine)
}
