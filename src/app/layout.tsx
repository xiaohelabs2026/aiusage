import type { Metadata } from 'next'
import { Geist, Geist_Mono } from 'next/font/google'
import SiteNav from '@/components/SiteNav'
import ThemeProvider from '@/components/ThemeProvider'
import { TooltipProvider } from '@/components/ui/tooltip'
import './globals.css'

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
})

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
})

export const metadata: Metadata = {
  title: 'AI 用量监控台',
  description: '监控 Claude Code / Codex / Gemini 的额度用量与刷新倒计时',
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    // suppressHydrationWarning：next-themes 会在客户端给 <html> 加 class，服务端渲染时还不知道该加哪个
    <html
      lang="zh-CN"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">
        <ThemeProvider>
          <TooltipProvider>
            <SiteNav />
            {children}
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  )
}
