'use client'

import type { ProjectGroup } from '@/lib/codeOutput'
import { formatLines } from '@/lib/format'
import { toolMeta } from '@/lib/toolMeta'

/**
 * 项目排行。分布条按「本页最大项目」归一化而不是各行自适应，
 * 否则每行都被拉满，条形就只剩装饰作用、比不出大小。
 */
export default function CodeProjectTable({ projects }: { projects: ProjectGroup[] }) {
  const max = Math.max(1, ...projects.map((p) => p.added))

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-xs text-muted-foreground">
            <th className="px-5 py-3 text-left font-normal">项目</th>
            <th className="px-3 py-3 text-right font-normal">新增</th>
            <th className="px-3 py-3 text-right font-normal">删除</th>
            <th className="px-3 py-3 text-right font-normal">文件</th>
            <th className="w-[38%] px-5 py-3 text-left font-normal">工具分布</th>
          </tr>
        </thead>
        <tbody>
          {projects.map((p) => (
            <tr key={p.project} className="border-b border-border/50 last:border-0">
              <td className="max-w-[22ch] truncate px-5 py-2.5" title={p.project}>
                {p.project}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                {formatLines(p.added)}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums text-muted-foreground">
                {p.removed > 0 ? `−${formatLines(p.removed)}` : '—'}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums text-muted-foreground">
                {p.files}
              </td>
              <td className="px-5 py-2.5">
                <div className="flex items-center gap-2">
                  <div className="flex h-2 flex-1 overflow-hidden rounded-full bg-border/60">
                    {p.byTool.map((t) => (
                      <div
                        key={t.tool}
                        style={{
                          width: `${(t.added / max) * 100}%`,
                          background: toolMeta(t.tool).accent,
                        }}
                        title={`${toolMeta(t.tool).label} ${formatLines(t.added)} 行`}
                      />
                    ))}
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {p.byTool.map((t) => toolMeta(t.tool).label).join(' · ')}
                  </span>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
