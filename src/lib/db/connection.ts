import Database from 'better-sqlite3'
import fs from 'fs'
import path from 'path'

export type Db = Database.Database

const SCHEMA = `
CREATE TABLE IF NOT EXISTS snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool TEXT NOT NULL, window_kind TEXT NOT NULL,
  used_percent REAL NOT NULL, resets_at INTEGER,
  captured_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_snap ON snapshots(tool, window_kind, captured_at);
CREATE TABLE IF NOT EXISTS events (
  dedupe_key TEXT PRIMARY KEY,
  tool TEXT NOT NULL, ts INTEGER NOT NULL,
  model TEXT NOT NULL, project TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ev ON events(tool, ts);
CREATE TABLE IF NOT EXISTS briefings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  generated_at INTEGER NOT NULL, facts_json TEXT NOT NULL, content TEXT NOT NULL,
  from_ai INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  cycle TEXT NOT NULL DEFAULT 'monthly',
  started_on TEXT NOT NULL,
  ended_on TEXT
);
CREATE INDEX IF NOT EXISTS idx_sub ON subscriptions(tool, started_on);
CREATE TABLE IF NOT EXISTS code_edits (
  dedupe_key TEXT PRIMARY KEY,
  tool TEXT NOT NULL, ts INTEGER NOT NULL,
  project TEXT NOT NULL, file_path TEXT NOT NULL,
  category TEXT NOT NULL,
  added INTEGER NOT NULL, removed INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_code_edits ON code_edits(ts, tool);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS file_cursors (
  scope TEXT NOT NULL,
  file_path TEXT NOT NULL,
  byte_offset INTEGER NOT NULL,
  line_index INTEGER NOT NULL DEFAULT 0,
  context TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope, file_path)
);
`

/**
 * 补建新增字段。SCHEMA 用的是 CREATE TABLE IF NOT EXISTS，对已存在的表不会生效，
 * 所以加列必须在这里显式做一次。幂等：列已存在就跳过。
 */
function migrate(db: Db): void {
  const columns = (table: string): string[] =>
    (db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name)

  if (!columns('briefings').includes('from_ai')) {
    // 旧记录一律当成 AI 生成——那时失败根本不入库，能留下来的都是成功的
    db.exec('ALTER TABLE briefings ADD COLUMN from_ai INTEGER NOT NULL DEFAULT 1')
  }
}

export function createDb(dbPath: string): Db {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.exec(SCHEMA)
  migrate(db)
  return db
}

const globalForDb = globalThis as unknown as { __aiusageDb?: Db }

/**
 * 数据库落地位置。
 *
 * 默认仍是工作目录下的 data/usage.db，但允许用 AIUSAGE_DB_PATH 显式指定。
 * 只靠 process.cwd() 推的问题是：launchd 的 WorkingDirectory 一旦变了，
 * 它不会报错，而是安静地新建一个空库——页面上看到的是「数据全没了」，
 * 日志里却一行异常都没有。
 */
export function resolveDbPath(): string {
  return process.env.AIUSAGE_DB_PATH || path.join(process.cwd(), 'data', 'usage.db')
}

export function getDb(): Db {
  if (!globalForDb.__aiusageDb) {
    globalForDb.__aiusageDb = createDb(resolveDbPath())
  }
  return globalForDb.__aiusageDb
}
