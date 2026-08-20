'use client'

import { Zap } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import ThemeToggle from '@/components/ThemeToggle'
import { cn } from '@/lib/utils'

const LINKS = [
  { href: '/', label: '总览' },
  { href: '/trends', label: '趋势' },
  { href: '/code', label: '代码产出' },
  { href: '/costs', label: '成本' },
  { href: '/detail', label: '明细' },
  { href: '/billing', label: '账单' },
] as const

export default function SiteNav() {
  const pathname = usePathname()

  return (
    <nav className="sticky top-0 z-10 border-b bg-background/80 backdrop-blur">
      <div className="mx-auto flex w-full max-w-[1800px] items-center gap-1 px-6 py-2.5">
        <span className="mr-4 flex items-center gap-2 text-sm font-semibold">
          <Zap className="size-4" />
          AI 用量监控台
        </span>
        {LINKS.map(({ href, label }) => (
          <Link
            key={href}
            href={href}
            aria-current={pathname === href ? 'page' : undefined}
            className={cn(
              'rounded-md px-2.5 py-1.5 text-sm transition-colors',
              pathname === href
                ? 'bg-accent text-accent-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {label}
          </Link>
        ))}
        <div className="ml-auto">
          <ThemeToggle />
        </div>
      </div>
    </nav>
  )
}
