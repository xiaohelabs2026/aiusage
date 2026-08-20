import fs from 'fs'
import os from 'os'
import path from 'path'
import { listAntigravityDbs } from '@/lib/adapters/gemini-edits'
import { formatRelativeTime } from '@/lib/format'
import type { Adapter, ToolStatus } from '@/lib/types'

/**
 * Gemini 状态适配器。
 *
 * Antigravity 与经典 Gemini CLI 的落盘方式完全不同。Antigravity 这边
 * 没有 rate_limits、没有 token 计数，`~/.gemini` 下不存在任何用量字段
 * （用 strings 全盘搜过，命中的 token/usage 都是会话正文里的误命中）。
 *
 * 但「查不到额度」不等于「没在用」。之前一律返回未连接，菜单栏就写成「Gemini 停」——
 * 用户明明正在用它，看到的却是停了，这是在报假状态。
 * 现在按会话库的存在与最后活动时间如实区分这两种情况：额度依旧空着，
 * 但至少不再说它停了。代码改动由 gemini-edits 单独采集，不走这里。
 */
export function createGeminiAdapter(geminiBaseDir?: string): Adapter {
  const baseDir = geminiBaseDir ?? path.join(os.homedir(), '.gemini')
  return {
    tool: 'gemini',
    async fetchStatus(): Promise<ToolStatus> {
      const capturedAt = Math.floor(Date.now() / 1000)
      const dbs = listAntigravityDbs(baseDir)

      if (dbs.length > 0) {
        const lastActive = Math.floor(Math.max(...dbs.map((d) => d.mtimeSec)))
        return {
          tool: 'gemini',
          connected: true,
          windows: [], // Antigravity 不暴露额度窗口，这里只能留空
          note: `Antigravity 不记录额度与 token，最近活动 ${formatRelativeTime(lastActive, capturedAt)}`,
          capturedAt,
        }
      }

      // 经典 Gemini CLI 会在 ~/.gemini/tmp/<hash>/logs.json 留会话数据
      const hasClassicSession = (() => {
        try {
          return fs
            .readdirSync(path.join(baseDir, 'tmp'), { withFileTypes: true })
            .some((e) => e.isDirectory() && fs.existsSync(path.join(baseDir, 'tmp', e.name, 'logs.json')))
        } catch {
          return false
        }
      })()

      return {
        tool: 'gemini',
        connected: false,
        windows: [],
        error: hasClassicSession
          ? 'Gemini CLI 会话数据存在但暂不支持解析'
          : '未找到 Gemini 用量数据',
        capturedAt,
      }
    },
    async collectEvents() {
      return []
    },
  }
}

export const geminiAdapter: Adapter = createGeminiAdapter()
