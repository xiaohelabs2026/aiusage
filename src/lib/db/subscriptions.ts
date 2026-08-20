import type { Db } from '@/lib/db/connection'
import type { Subscription, SubscriptionInput, ToolId } from '@/lib/types'

interface RawSubscription {
  id: number
  tool: ToolId
  plan: string
  amount: number
  currency: string
  cycle: string
  started_on: string
  ended_on: string | null
}

const COLUMNS = 'id, tool, plan, amount, currency, cycle, started_on, ended_on'

const toSubscription = (r: RawSubscription): Subscription => ({
  id: r.id,
  tool: r.tool,
  plan: r.plan,
  amount: r.amount,
  currency: r.currency,
  cycle: r.cycle === 'yearly' ? 'yearly' : 'monthly',
  startedOn: r.started_on,
  endedOn: r.ended_on,
})

export function listSubscriptions(db: Db): Subscription[] {
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM subscriptions ORDER BY tool ASC, started_on ASC`)
    .all() as RawSubscription[]
  return rows.map(toSubscription)
}

export function getSubscription(db: Db, id: number): Subscription | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM subscriptions WHERE id = ?`).get(id) as
    | RawSubscription
    | undefined
  return row ? toSubscription(row) : null
}

export function insertSubscription(db: Db, input: SubscriptionInput): Subscription {
  const info = db
    .prepare(
      `INSERT INTO subscriptions (tool, plan, amount, currency, cycle, started_on, ended_on)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.tool,
      input.plan,
      input.amount,
      input.currency,
      input.cycle,
      input.startedOn,
      input.endedOn,
    )
  return { id: Number(info.lastInsertRowid), ...input }
}

/** patch 里缺省的字段保持原值；显式传 endedOn: null 表示恢复为「仍在订阅」 */
export function updateSubscription(
  db: Db,
  id: number,
  patch: Partial<SubscriptionInput>,
): Subscription | null {
  const current = getSubscription(db, id)
  if (!current) return null
  const next: Subscription = { ...current, ...patch }
  db.prepare(
    `UPDATE subscriptions
     SET tool = ?, plan = ?, amount = ?, currency = ?, cycle = ?, started_on = ?, ended_on = ?
     WHERE id = ?`,
  ).run(
    next.tool,
    next.plan,
    next.amount,
    next.currency,
    next.cycle,
    next.startedOn,
    next.endedOn,
    id,
  )
  return next
}

export function deleteSubscription(db: Db, id: number): boolean {
  return db.prepare('DELETE FROM subscriptions WHERE id = ?').run(id).changes > 0
}

/** 本地时区的当前月 'YYYY-MM'。用 toISOString 会按 UTC 算，月初月末会差一个月。 */
function currentMonth(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

/**
 * 首次运行的种子数据：三个工具各占一行，金额一律 0，等着用户自己填。
 *
 * 金额不预填任何数字——预填等于替用户断言他买的是哪一档套餐，而回本倍数
 * 直接由它做分母：填错了页面照样算得有鼻子有眼，用户不会想到是默认值的锅。
 * 0 的时候 ratio 为 null，页面显示「先登记月费」，这才是诚实的空状态。
 * 生效月取「首次启动的当月」，金额、套餐名、生效月都在账单页上直接改。
 *
 * 是否已播种由 meta 表里的标记决定，而不是表是否为空——
 * 否则用户把订阅全删光后，下次重启会被静默地重新种回去。
 */
const seedSubscriptionList = (): SubscriptionInput[] => {
  const startedOn = currentMonth()
  const blank = { plan: '', amount: 0, currency: 'USD', cycle: 'monthly' as const, startedOn, endedOn: null }
  return [
    { tool: 'claude', ...blank },
    { tool: 'codex', ...blank },
    { tool: 'gemini', ...blank },
  ]
}

export function seedSubscriptions(db: Db): void {
  const seeded = db.prepare("SELECT 1 FROM meta WHERE key = 'subscriptions_seeded'").get()
  if (seeded) return
  const row = db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get() as { n: number }
  if (row.n === 0) {
    for (const s of seedSubscriptionList()) insertSubscription(db, s)
  }
  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('subscriptions_seeded', '1')").run()
}
