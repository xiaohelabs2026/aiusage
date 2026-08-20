/**
 * 把被编辑的文件归到四类里。
 *
 * 存在的理由：AI 写的 .md 文档、改的 package.json 和敲的 .ts 源码，
 * 混在一起算「写了多少代码」会失真——一篇长 README 能顶掉半天真实编码量。
 * 入库时打标签，页面上默认只看 code，需要时能切到全部。
 */

export type FileCategory = 'code' | 'docs' | 'config' | 'other'

const BY_EXTENSION: Record<string, FileCategory> = {
  // 源码
  ts: 'code', tsx: 'code', js: 'code', jsx: 'code', mjs: 'code', cjs: 'code',
  py: 'code', go: 'code', rs: 'code', rb: 'code', php: 'code', lua: 'code',
  java: 'code', kt: 'code', scala: 'code', swift: 'code', dart: 'code',
  c: 'code', h: 'code', cpp: 'code', cxx: 'code', cc: 'code', hpp: 'code',
  cs: 'code', m: 'code', mm: 'code', ex: 'code', exs: 'code', erl: 'code',
  clj: 'code', pl: 'code', r: 'code', sql: 'code', vue: 'code', svelte: 'code',
  sh: 'code', bash: 'code', zsh: 'code', fish: 'code', ps1: 'code',
  // 样式与模板同样是手写源文件
  css: 'code', scss: 'code', sass: 'code', less: 'code', html: 'code', htm: 'code',
  // 文档
  md: 'docs', mdx: 'docs', txt: 'docs', rst: 'docs', adoc: 'docs',
  // 配置
  json: 'config', jsonc: 'config', yaml: 'config', yml: 'config', toml: 'config',
  ini: 'config', cfg: 'config', conf: 'config', env: 'config', xml: 'config',
  plist: 'config', properties: 'config', lock: 'config', gradle: 'config',
}

/** 没有后缀但确实是源文件的少数几个 */
const BY_FILENAME: Record<string, FileCategory> = {
  dockerfile: 'code',
  makefile: 'code',
  jenkinsfile: 'code',
  rakefile: 'code',
  gemfile: 'config',
  procfile: 'config',
}

/**
 * dotfile（.gitignore、.env）没有后缀，整个名字就是标识。
 * 天真地取「最后一个点之后」会把 '.gitignore' 当成一个叫 gitignore 的后缀，
 * 恰好查不到表就掉进 other，看起来「能跑」但归类是错的。
 */
export function categorize(filePath: string): FileCategory {
  const base = (filePath.split('/').pop() ?? '').toLowerCase()
  if (!base) return 'other'

  const isDotfile = base.startsWith('.') && base.indexOf('.', 1) === -1
  if (isDotfile) return BY_EXTENSION[base.slice(1)] ?? 'config'

  const dot = base.lastIndexOf('.')
  if (dot <= 0) return BY_FILENAME[base] ?? 'other'

  return BY_EXTENSION[base.slice(dot + 1)] ?? 'other'
}
