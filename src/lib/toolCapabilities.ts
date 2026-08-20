import type { ToolId } from '@/lib/types'

/**
 * 本身就不提供 token 用量的工具。
 *
 * 这不是「采集器还没支持」，而是数据压根不存在：Antigravity 不把额度和 token
 * 落到本地任何地方（全盘搜过），应用包里也没有可查的额度接口，只有一个
 * antigravity.google/g1-credits 网页。
 *
 * 单独列出来是因为「查不到用量」和「没在用」是两回事，而账单页原来把两者混为
 * 一谈：没有 token 事件就断言「订阅白烧」。对 Gemini 这个结论是错的——它一直
 * 在用，代码改动就是证据，只是无法折算成等价 API 成本。
 *
 * 哪天某个工具能采到 token 了，把它从这里删掉即可。
 */
export const TOOLS_WITHOUT_TOKEN_USAGE: ToolId[] = ['gemini']

export function tokenUsageIsCollectable(tool: ToolId): boolean {
  return !TOOLS_WITHOUT_TOKEN_USAGE.includes(tool)
}
