import type { ToolId } from '@/lib/types'

export interface ToolMeta {
  label: string
  glyph: string // 卡片图标瓷砖里的字符
  accent: string // 品牌强调色（CSS 颜色）
}

// 每个工具的展示元信息：名字、图标字符、品牌色。
export const TOOL_META: Record<ToolId, ToolMeta> = {
  claude: { label: 'Claude Code', glyph: '✳', accent: '#d97757' }, // Anthropic 陶土橙
  codex: { label: 'Codex', glyph: '◎', accent: '#10a37f' }, // OpenAI 绿
  gemini: { label: 'Gemini', glyph: '◆', accent: '#4285f4' }, // Google 蓝
}

export function toolMeta(tool: ToolId): ToolMeta {
  return TOOL_META[tool] ?? { label: tool, glyph: '●', accent: '#7d8ca1' }
}
