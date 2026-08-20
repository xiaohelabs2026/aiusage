// 用量分级 → 颜色。三档：健康(绿) / 偏高(橙) / 告急(红)。
export type Severity = 'ok' | 'warn' | 'danger'

export function severityOf(percent: number): Severity {
  if (percent >= 80) return 'danger'
  if (percent >= 60) return 'warn'
  return 'ok'
}

export const SEVERITY_COLOR: Record<Severity, string> = {
  ok: 'var(--ok)',
  warn: 'var(--warn)',
  danger: 'var(--danger)',
}

/** 回本倍数 → 颜色：>=2× 绿、>=1× 橙、<1× 红、无订阅灰 */
export function ratioColor(ratio: number | null): string {
  if (ratio === null) return 'var(--muted)'
  if (ratio >= 2) return SEVERITY_COLOR.ok
  if (ratio >= 1) return SEVERITY_COLOR.warn
  return SEVERITY_COLOR.danger
}
