'use client'

import { ThemeProvider as NextThemesProvider } from 'next-themes'

/** next-themes 必须在客户端组件里挂载；attribute="class" 对应 globals.css 的 .dark 变体。 */
export default function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      {children}
    </NextThemesProvider>
  )
}
