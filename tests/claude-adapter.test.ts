import { describe, expect, it } from 'vitest'
import { createServer } from 'http'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { AddressInfo } from 'net'
import {
  createClaudeAdapter,
  createCommandTokenReader,
  parseUsageHeaders,
  parseUsageResponse,
  readUsageConfigFromEnv,
  UsageHttpError,
  __testing,
  type ClaudeAdapterDeps,
} from '@/lib/adapters/claude'

const NOW = 1_784_000_000

// 测试用的假地址。真实额度接口由部署方通过环境变量提供，仓库里不写死。
const FAKE_USAGE_URL = 'https://usage.example.test/quota'

/** 默认按「已配置额度来源」构造，各用例只覆盖自己关心的那几项 */
function makeAdapter(overrides: Partial<ClaudeAdapterDeps> = {}) {
  return createClaudeAdapter({
    readToken: async () => 'tok',
    fetchJson: async () => ({ five_hour: { utilization: 1, resets_at: NOW } }),
    now: () => NOW,
    usageUrl: FAKE_USAGE_URL,
    ...overrides,
  })
}

describe('parseUsageResponse', () => {
  it('解析数字型 resets_at', () => {
    const windows = parseUsageResponse(
      {
        five_hour: { utilization: 42, resets_at: NOW + 3600 },
        seven_day: { utilization: 7, resets_at: NOW + 86400 },
      })
    expect(windows).toEqual([
      { kind: '5h', usedPercent: 42, resetsAt: NOW + 3600 },
      { kind: '7d', usedPercent: 7, resetsAt: NOW + 86400 },
    ])
  })

  it('解析 ISO 字符串型 resets_at', () => {
    const iso = new Date((NOW + 1800) * 1000).toISOString()
    const windows = parseUsageResponse({ five_hour: { utilization: 10, resets_at: iso } })
    expect(windows).toEqual([{ kind: '5h', usedPercent: 10, resetsAt: NOW + 1800 }])
  })

  it('缺 seven_day 时只返回 5h；utilization 缺失的窗口跳过', () => {
    const windows = parseUsageResponse(
      { five_hour: { utilization: 10, resets_at: NOW }, seven_day: { resets_at: NOW } })
    expect(windows).toHaveLength(1)
    expect(windows[0].kind).toBe('5h')
  })

  it('完全无法解析返回 []', () => {
    expect(parseUsageResponse(null)).toEqual([])
    expect(parseUsageResponse('garbage')).toEqual([])
  })
})

describe('parseUsageHeaders', () => {
  it('空值当没配，不是错误', () => {
    expect(parseUsageHeaders(undefined)).toEqual({})
    expect(parseUsageHeaders('   ')).toEqual({})
  })

  it('解析 JSON 对象', () => {
    expect(parseUsageHeaders('{"x-demo":"1"}')).toEqual({ 'x-demo': '1' })
  })

  it('配错要抛错而不是静默当空——静默的话人只会看到额度一直取不到', () => {
    expect(() => parseUsageHeaders('{')).toThrow('不是合法 JSON')
    expect(() => parseUsageHeaders('["a"]')).toThrow('必须是 JSON 对象')
    expect(() => parseUsageHeaders('{"x-demo":1}')).toThrow('x-demo')
  })
})

describe('readUsageConfigFromEnv', () => {
  it('两个必填项缺任一 → 未配置（不报错）', () => {
    expect(readUsageConfigFromEnv({}).usageUrl).toBe('')
    expect(readUsageConfigFromEnv({ AIUSAGE_CLAUDE_USAGE_URL: FAKE_USAGE_URL }).usageUrl).toBe('')
    expect(readUsageConfigFromEnv({ AIUSAGE_CLAUDE_TOKEN_CMD: 'echo t' }).usageUrl).toBe('')
  })

  it('都配齐了就带上请求头', () => {
    const cfg = readUsageConfigFromEnv({
      AIUSAGE_CLAUDE_USAGE_URL: FAKE_USAGE_URL,
      AIUSAGE_CLAUDE_TOKEN_CMD: 'echo t',
      AIUSAGE_CLAUDE_USAGE_HEADERS: '{"x-demo":"1"}',
    })
    expect(cfg).toMatchObject({
      usageUrl: FAKE_USAGE_URL,
      tokenCmd: 'echo t',
      usageHeaders: { 'x-demo': '1' },
    })
  })

  it('请求头配错 → 降级为未配置，但把原因带出来', () => {
    const cfg = readUsageConfigFromEnv({
      AIUSAGE_CLAUDE_USAGE_URL: FAKE_USAGE_URL,
      AIUSAGE_CLAUDE_TOKEN_CMD: 'echo t',
      AIUSAGE_CLAUDE_USAGE_HEADERS: '{',
    })
    expect(cfg.usageUrl).toBe('')
    expect(cfg.configError).toContain('不是合法 JSON')
  })
})

describe('createCommandTokenReader', () => {
  it('取命令的 stdout 作为令牌', async () => {
    await expect(createCommandTokenReader('echo tok-abc')()).resolves.toBe('tok-abc')
  })

  it('命令没输出 / 命令失败都抛出可读错误', async () => {
    await expect(createCommandTokenReader('true')()).rejects.toThrow('没有输出任何内容')
    await expect(createCommandTokenReader('exit 3')()).rejects.toThrow('取令牌失败')
  })
})

describe('claudeAdapter.fetchStatus', () => {
  it('正常路径返回 connected + 窗口，并带上配置的附加请求头', async () => {
    const adapter = makeAdapter({
      readToken: async () => 'tok-123',
      usageHeaders: { 'x-demo': '1' },
      fetchJson: async (url, headers) => {
        expect(url).toBe(FAKE_USAGE_URL)
        expect(headers.Authorization).toBe('Bearer tok-123')
        expect(headers['x-demo']).toBe('1')
        return { five_hour: { utilization: 55, resets_at: NOW + 60 } }
      },
    })
    const status = await adapter.fetchStatus()
    expect(status.connected).toBe(true)
    expect(status.tool).toBe('claude')
    expect(status.windows).toEqual([{ kind: '5h', usedPercent: 55, resetsAt: NOW + 60 }])
    expect(status.capturedAt).toBe(NOW)
  })

  it('Authorization 不会被 usageHeaders 覆盖掉', async () => {
    const adapter = makeAdapter({
      readToken: async () => 'real',
      usageHeaders: { Authorization: 'Bearer 假的' },
      fetchJson: async (_url, headers) => {
        expect(headers.Authorization).toBe('Bearer real')
        return { five_hour: { utilization: 1, resets_at: NOW } }
      },
    })
    expect((await adapter.fetchStatus()).connected).toBe(true)
  })

  describe('未配置额度来源', () => {
    const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-none-'))
    const usedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-used-'))
    fs.mkdirSync(path.join(usedHome, 'projects', '-tmp-demo'), { recursive: true })

    it('不打任何接口，也不报成故障', async () => {
      let called = false
      const adapter = makeAdapter({
        usageUrl: '',
        claudeBaseDir: emptyHome,
        fetchJson: async () => {
          called = true
          return {}
        },
      })
      const status = await adapter.fetchStatus()
      expect(called).toBe(false)
      expect(status.windows).toEqual([])
      // 关键：走 note 而不是 error，否则界面把「没配」显示成红色告警
      expect(status.error).toBeUndefined()
      expect(status.note).toContain('AIUSAGE_CLAUDE_USAGE_URL')
    })

    it('本地有会话就如实说它在用——一律报「停」是在报假状态', async () => {
      const idle = await makeAdapter({ usageUrl: '', claudeBaseDir: emptyHome }).fetchStatus()
      const busy = await makeAdapter({ usageUrl: '', claudeBaseDir: usedHome }).fetchStatus()
      expect(idle.connected).toBe(false)
      expect(busy.connected).toBe(true)
    })

    it('配错时把原因一并写进 note', async () => {
      const status = await makeAdapter({
        usageUrl: '',
        claudeBaseDir: emptyHome,
        configError: 'AIUSAGE_CLAUDE_USAGE_HEADERS 不是合法 JSON',
      }).fetchStatus()
      expect(status.note).toContain('不是合法 JSON')
    })
  })

  it('401 给出可操作的提示，而不是裸的状态码', async () => {
    const adapter = makeAdapter({
      readToken: async () => 'tok-stale',
      fetchJson: async () => {
        throw new UsageHttpError(401)
      },
    })
    const status = await adapter.fetchStatus()
    expect(status.connected).toBe(false)
    // 「HTTP 401」本身不告诉人该干什么；令牌是 Claude Code 刷的，不是这里能修的
    expect(status.error).toContain('登录令牌')
    expect(status.error).toContain('claude')
  })

  it('401 退避期内的提示说的是登录问题，不是限流', async () => {
    let now = NOW
    const adapter = makeAdapter({
      readToken: async () => 'tok-stale',
      fetchJson: async () => {
        throw new UsageHttpError(401)
      },
      now: () => now,
    })
    await adapter.fetchStatus()
    now += 5
    const gated = await adapter.fetchStatus()
    // 回归点：以前这条分支写死「限流中」，401 也照报限流，
    // 菜单栏于是在「HTTP 401」和「限流中」之间来回跳，两个说法还互相矛盾
    expect(gated.error).not.toContain('限流')
    expect(gated.error).toContain('登录令牌')
  })

  it('401 的退避封顶在一分钟——令牌刷新后要尽快自愈', async () => {
    let now = NOW
    let fail = true
    const adapter = makeAdapter({
      fetchJson: async () => {
        if (fail) throw new UsageHttpError(401)
        return { five_hour: { utilization: 5, resets_at: now + 60 } }
      },
      now: () => now,
    })
    // 连续失败十次：旧实现指数退避会爬到 900 秒上限。
    // 每次推进 80 秒而不是 61：退避带 0~14 秒随机抖动，61 秒跨不过 60+抖动，
    // 有些轮次会被闸门挡掉、failCount 涨不上去——这个用例因此会随机失败。
    for (let i = 0; i < 10; i++) {
      await adapter.fetchStatus()
      now += 80
    }
    // Claude Code 此刻刷新了令牌，下一次轮询就该恢复，而不是再等十几分钟
    fail = false
    const recovered = await adapter.fetchStatus()
    expect(recovered.connected).toBe(true)
    expect(recovered.windows).toHaveLength(1)
  })

  it('429 仍然走激进的指数退避，别把限流保护一起改没了', async () => {
    let now = NOW
    const adapter = makeAdapter({
      fetchJson: async () => {
        throw new UsageHttpError(429)
      },
      now: () => now,
    })
    for (let i = 0; i < 4; i++) {
      if (i > 0) now += 1000 // 跨过上一轮退避，让 failCount 真的累加
      await adapter.fetchStatus()
    }
    // 不推进时间，这一次必然落在退避期内，才能读到退避提示
    const gated = await adapter.fetchStatus()
    expect(gated.error).toContain('限流')
    // 第 4 次失败后应为 120 × 2³ = 960 → 封顶 900，远大于 401 的 60 秒
    const seconds = Number(/约 (\d+)s/.exec(gated.error ?? '')?.[1])
    expect(seconds).toBeGreaterThan(300)
  })

  it('凭证读取失败降级为未连接，不抛出', async () => {
    const adapter = makeAdapter({
      readToken: async () => {
        throw new Error('取令牌命令被拒绝')
      },
    })
    const status = await adapter.fetchStatus()
    expect(status.connected).toBe(false)
    expect(status.windows).toEqual([])
    expect(status.error).toContain('取令牌命令被拒绝')
  })
})

describe('fetchUsageJson 超时', () => {
  it('服务端不回包时按时中止，不无限期挂着', async () => {
    // fetch 默认没有超时。采集主循环每 60 秒一拍，一个挂死的连接会让 Claude
    // 的状态永远停在上一次，而且看不出是卡住了还是真没变。
    const server = createServer(() => {
      /* 收下请求，永远不响应 */
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const { port } = server.address() as AddressInfo
    try {
      const started = Date.now()
      await expect(
        __testing.fetchUsageJson(`http://127.0.0.1:${port}/`, {}, 300),
      ).rejects.toThrow()
      expect(Date.now() - started).toBeLessThan(3000)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})
