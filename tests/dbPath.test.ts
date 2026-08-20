import { afterEach, describe, expect, it } from 'vitest'
import path from 'path'
import { resolveDbPath } from '@/lib/db'

const ORIGINAL = process.env.AIUSAGE_DB_PATH

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.AIUSAGE_DB_PATH
  else process.env.AIUSAGE_DB_PATH = ORIGINAL
})

describe('resolveDbPath', () => {
  it('默认落在工作目录下的 data/usage.db', () => {
    delete process.env.AIUSAGE_DB_PATH
    expect(resolveDbPath()).toBe(path.join(process.cwd(), 'data', 'usage.db'))
  })

  it('AIUSAGE_DB_PATH 可以覆盖', () => {
    // 库位置原来只能靠 process.cwd() 推出来。launchd 的 WorkingDirectory 一旦
    // 变了（或换个方式启动），它不会报错，而是安静地新建一个空库——打开页面
    // 看到的是「所有数据都没了」，却没有任何一行错误日志。
    // 有了显式路径，部署和测试都不必再依赖进程的当前目录。
    process.env.AIUSAGE_DB_PATH = '/tmp/aiusage-test/custom.db'
    expect(resolveDbPath()).toBe('/tmp/aiusage-test/custom.db')
  })

  it('空字符串按未设置处理，不至于把库建到当前目录', () => {
    process.env.AIUSAGE_DB_PATH = ''
    expect(resolveDbPath()).toBe(path.join(process.cwd(), 'data', 'usage.db'))
  })
})
