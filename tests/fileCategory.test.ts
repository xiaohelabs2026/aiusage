import { describe, expect, it } from 'vitest'
import { categorize } from '@/lib/fileCategory'

// 页面默认只看「代码」这一类，所以归类错一个后缀，对应的行数就整个从默认视图里消失了。
// 归类是纯查表，唯一的风险是路径解析本身出错（多级后缀、dotfile、无后缀）。

describe('categorize', () => {
  it('常见源码后缀归 code', () => {
    expect(categorize('/x/src/app/page.tsx')).toBe('code')
    expect(categorize('/x/lib/db.ts')).toBe('code')
    expect(categorize('/x/scripts/run.sh')).toBe('code')
    expect(categorize('/x/main.py')).toBe('code')
    expect(categorize('/x/server.go')).toBe('code')
  })

  it('样式与模板也算 code——它们同样是手写源文件', () => {
    expect(categorize('/x/globals.css')).toBe('code')
    expect(categorize('/x/index.html')).toBe('code')
  })

  it('文档归 docs', () => {
    expect(categorize('/x/README.md')).toBe('docs')
    expect(categorize('/x/notes.txt')).toBe('docs')
  })

  it('配置归 config', () => {
    expect(categorize('/x/package.json')).toBe('config')
    expect(categorize('/x/compose.yaml')).toBe('config')
    expect(categorize('/x/Cargo.toml')).toBe('config')
  })

  it('多级后缀按最后一段判定', () => {
    // .d.ts 是 TypeScript 声明文件，是代码；按第一个点切会得到 "d"，归类就错了
    expect(categorize('/x/types/global.d.ts')).toBe('code')
    expect(categorize('/x/app.config.json')).toBe('config')
  })

  it('dotfile 用文件名本身判定，不能被当成后缀', () => {
    // '.gitignore'.split('.') 会得到 ['', 'gitignore']，
    // 天真地取最后一段会把它当成一个叫 gitignore 的后缀
    expect(categorize('/x/.gitignore')).toBe('config')
    expect(categorize('/x/.env')).toBe('config')
  })

  it('无后缀：认得的按名字归类，其余归 other', () => {
    expect(categorize('/x/Dockerfile')).toBe('code')
    expect(categorize('/x/Makefile')).toBe('code')
    expect(categorize('/x/LICENSE')).toBe('other')
  })

  it('二进制与数据文件归 other', () => {
    expect(categorize('/x/logo.png')).toBe('other')
    expect(categorize('/x/data.csv')).toBe('other')
  })

  it('大小写不敏感', () => {
    expect(categorize('/x/README.MD')).toBe('docs')
    expect(categorize('/x/Main.PY')).toBe('code')
  })
})
