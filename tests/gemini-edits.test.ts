import Database from 'better-sqlite3'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  countPayload,
  extractJsonObjects,
  listAntigravityDbs,
  parseAntigravityDb,
  readLengthPrefixedPath,
} from '@/lib/adapters/gemini-edits'
import { createGeminiAdapter } from '@/lib/adapters/gemini'

// Antigravity 每个会话存一个 SQLite 库，工具调用记在 steps.step_payload 里：
// 外层 protobuf 二进制，中间嵌一段明文 JSON。这里守两件事——
// 从二进制里把 JSON 完整抠出来，以及只把真正改了文件的那些算进去。

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiusage-gemini-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

/** 造一段像真实 payload 的二进制：前后都是噪声，中间夹 JSON */
const wrap = (json: unknown): Buffer =>
  Buffer.concat([
    Buffer.from([0x0a, 0x8f, 0x01, 0x12, 0x00, 0xff, 0xfe]),
    Buffer.from('4kxihsx5replace_file_content', 'utf8'),
    Buffer.from(JSON.stringify(json), 'utf8'),
    Buffer.from([0x3a, 0x80, 0x4d, 0x32]),
  ])

/**
 * 造一段 protobuf 风格的长度前缀字符串，末尾故意接一个字母。
 * 真实数据就是这样紧挨着的——正是它把 myapp 读成了 myappz。
 */
const protoString = (s: string): Buffer =>
  Buffer.concat([
    Buffer.from([0x22, Buffer.byteLength(s, 'utf8')]),
    Buffer.from(s, 'utf8'),
    Buffer.from('z', 'utf8'),
  ])

function makeDb(
  name: string,
  steps: { idx: number; status: number; payload: Buffer }[],
  workspace = '/Users/me/Desktop/myapp',
): string {
  const filePath = path.join(dir, `${name}.db`)
  const db = new Database(filePath)
  db.exec(`
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB);
    CREATE TABLE trajectory_metadata_blob (idx INTEGER PRIMARY KEY, data BLOB);
  `)
  const ins = db.prepare('INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?,?,?,?)')
  for (const s of steps) ins.run(s.idx, 15, s.status, s.payload)
  db.prepare('INSERT INTO trajectory_metadata_blob (idx, data) VALUES (0, ?)').run(
    protoString(workspace),
  )
  db.close()
  return filePath
}

describe('extractJsonObjects', () => {
  it('从二进制噪声里抠出完整的 JSON', () => {
    const buf = wrap({ TargetFile: '/a/b.ts', CodeContent: 'x\n' })
    const found = extractJsonObjects(buf.toString('utf8'))
    expect(found).toHaveLength(1)
    expect(found[0].TargetFile).toBe('/a/b.ts')
  })

  it('正文里的花括号与转义引号不能把它切断', () => {
    // 改动内容本身就是代码，里面全是花括号和引号。用正则一定会切错，
    // 所以必须跟踪字符串状态和括号深度。
    const code = 'function f() {\n  return { a: "he said \\"hi\\"", b: {c: 1} }\n}\n'
    const found = extractJsonObjects(wrap({ TargetFile: '/a/b.ts', CodeContent: code }).toString('utf8'))
    expect(found).toHaveLength(1)
    expect(found[0].CodeContent).toBe(code)
  })

  it('一段里有多个 JSON 时都要取到', () => {
    const text =
      wrap({ TargetFile: '/a.ts', CodeContent: 'a\n' }).toString('utf8') +
      wrap({ TargetFile: '/b.ts', CodeContent: 'b\n' }).toString('utf8')
    expect(extractJsonObjects(text).map((o) => o.TargetFile)).toEqual(['/a.ts', '/b.ts'])
  })

  it('残缺或非 JSON 的片段安静跳过', () => {
    expect(extractJsonObjects('纯噪声没有大括号')).toEqual([])
    expect(extractJsonObjects('{"TargetFile":"/a.ts"')).toEqual([]) // 没闭合
    expect(extractJsonObjects('{"这不是合法 json,,,}')).toEqual([])
  })
})

describe('readLengthPrefixedPath', () => {
  it('紧跟其后的字母不能被吃进路径里', () => {
    // 这是真实踩到的：路径在二进制里没有结束符，靠字符规则截断会把
    // myapp 读成 myappz，项目排行里多出一个不存在的项目。
    // 必须按 protobuf 的长度前缀切。
    expect(readLengthPrefixedPath(protoString('/Users/me/Desktop/myapp'))).toBe(
      '/Users/me/Desktop/myapp',
    )
  })

  it('实际存的是 file:// URI 形式，要剥掉 scheme 再取', () => {
    // 真实数据里字段是 file:///Users/...，长度前缀在 file: 之前。
    // 只盯 /Users/ 找前缀会偏出 7 个字节，读到的长度是错的，项目名直接退化成兜底值。
    expect(readLengthPrefixedPath(protoString('file:///Users/me/Desktop/myapp'))).toBe(
      '/Users/me/Desktop/myapp',
    )
  })

  it('长度前缀对不上就当没找到，而不是凑合截一段', () => {
    const p = '/Users/me/proj'
    const wrongLen = Buffer.concat([
      Buffer.from([0x22, 0x03]), // 长度写成 3，框不住整条路径
      Buffer.from(p, 'utf8'),
    ])
    expect(readLengthPrefixedPath(wrongLen)).toBeNull()
  })

  it('框出来的内容带空白或控制字符时不采信', () => {
    const bad = Buffer.concat([Buffer.from([0x22, 0x0e]), Buffer.from('/Users/a b/cx', 'utf8')])
    expect(readLengthPrefixedPath(bad)).toBeNull()
  })

  it('没有路径时返回 null', () => {
    expect(readLengthPrefixedPath(Buffer.from([0x01, 0x02, 0x03]))).toBeNull()
    expect(readLengthPrefixedPath(Buffer.from('没有任何路径', 'utf8'))).toBeNull()
  })
})

describe('countPayload', () => {
  it('替换：按 LCS 只算真正变了的行', () => {
    expect(
      countPayload({ TargetFile: '/a.ts', TargetContent: '一\n二\n三\n', ReplacementContent: '一\n改\n三\n' }),
    ).toEqual({ added: 1, removed: 1 })
  })

  it('整文件写入：全算新增', () => {
    expect(countPayload({ TargetFile: '/a.ts', CodeContent: 'a\nb\n' })).toEqual({ added: 2, removed: 0 })
  })

  it('只有 TargetFile 的（查看文件之类）不算编辑', () => {
    expect(countPayload({ TargetFile: '/a.ts' })).toBeNull()
  })

  it('没有 TargetFile 的一律不算', () => {
    expect(countPayload({ CodeContent: 'a\n' })).toBeNull()
    expect(countPayload({})).toBeNull()
  })
})

describe('parseAntigravityDb', () => {
  const TS = 1_786_000_000

  it('解析出改动，项目名取工作区目录，时间用传入的 mtime', () => {
    const p = makeDb('one', [
      {
        idx: 7,
        status: 3,
        payload: wrap({
          TargetFile: '/Users/me/Desktop/myapp/src/a.ts',
          TargetContent: '一\n二\n',
          ReplacementContent: '一\n二\n三\n',
        }),
      },
    ])
    expect(parseAntigravityDb(p, TS)).toEqual([
      {
        tool: 'gemini',
        ts: TS,
        project: 'myapp',
        filePath: '/Users/me/Desktop/myapp/src/a.ts',
        category: 'code',
        added: 1,
        removed: 0,
        dedupeKey: 'gemini:one:7:0',
      },
    ])
  })

  it('未完成的 step 不算', () => {
    // 绝大多数 step 都是 status=3。中途态的改动可能根本没落盘
    const p = makeDb('two', [
      { idx: 1, status: 2, payload: wrap({ TargetFile: '/x/a.ts', CodeContent: 'a\n' }) },
    ])
    expect(parseAntigravityDb(p, TS)).toEqual([])
  })

  it('同一个 step 里多段 JSON 时去重键带序号', () => {
    // 只用 step 序号做键的话，除第一段外全会被入库去重吃掉
    const payload = Buffer.concat([
      wrap({ TargetFile: '/x/a.ts', CodeContent: 'a\n' }),
      wrap({ TargetFile: '/x/b.ts', CodeContent: 'b\n' }),
    ])
    const edits = parseAntigravityDb(makeDb('three', [{ idx: 4, status: 3, payload }]), TS)
    expect(edits.map((e) => e.dedupeKey)).toEqual(['gemini:three:4:0', 'gemini:three:4:1'])
  })

  it('查看文件之类的 step 不产生记录', () => {
    const p = makeDb('four', [{ idx: 1, status: 3, payload: wrap({ TargetFile: '/x/a.ts' }) }])
    expect(parseAntigravityDb(p, TS)).toEqual([])
  })

  it('拿不到工作区时退回兜底名，不能留空', () => {
    const p = makeDb('five', [
      { idx: 1, status: 3, payload: wrap({ TargetFile: '/x/a.ts', CodeContent: 'a\n' }) },
    ], '没有路径')
    expect(parseAntigravityDb(p, TS)[0].project).toBe('antigravity')
  })

  it('只读打开，不会给正开着这个库的 IDE 添乱', () => {
    // 采集绝不能干扰用户正在用的编辑器
    const p = makeDb('six', [
      { idx: 1, status: 3, payload: wrap({ TargetFile: '/x/a.ts', CodeContent: 'a\n' }) },
    ])
    const before = fs.statSync(p).mtimeMs
    parseAntigravityDb(p, TS)
    expect(fs.statSync(p).mtimeMs).toBe(before)
  })
})

describe('Gemini 状态：不能把「在用」说成「停」', () => {
  const base = (name: string) => {
    const root = path.join(dir, `home-${name}`)
    fs.mkdirSync(path.join(root, 'antigravity-ide', 'conversations'), { recursive: true })
    return root
  }

  it('有会话库时报「在用」，额度留空但不算未连接', async () => {
    // 之前一律返回 connected:false，菜单栏于是写成「Gemini 停」——
    // 人正用着它，看到的却是停了，这是在报假状态
    const root = base('active')
    fs.writeFileSync(path.join(root, 'antigravity-ide', 'conversations', 'x.db'), 'not-a-real-db')
    const status = await createGeminiAdapter(root).fetchStatus()
    expect(status.connected).toBe(true)
    expect(status.windows).toEqual([])
    expect(status.error).toBeUndefined() // 这不是故障，不该走 error
    expect(status.note).toContain('最近活动')
  })

  it('什么都没有时才算未连接', async () => {
    const status = await createGeminiAdapter(base('empty')).fetchStatus()
    expect(status.connected).toBe(false)
    expect(status.error).toBeTruthy()
  })

  it('经典 Gemini CLI 的会话数据单独给出提示', async () => {
    const root = path.join(dir, 'home-classic')
    fs.mkdirSync(path.join(root, 'tmp', 'abc'), { recursive: true })
    fs.writeFileSync(path.join(root, 'tmp', 'abc', 'logs.json'), '{}')
    const status = await createGeminiAdapter(root).fetchStatus()
    expect(status.connected).toBe(false)
    expect(status.error).toContain('暂不支持解析')
  })
})

describe('listAntigravityDbs', () => {
  it('目录不存在时返回空，不抛异常', () => {
    // 没装 Antigravity 的机器上这条路径根本不存在
    expect(listAntigravityDbs(path.join(dir, '不存在'))).toEqual([])
  })
})
