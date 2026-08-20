/**
 * 数据可信边界。两条都默认关闭，需要时用环境变量开启：
 *
 *   AIUSAGE_CLAUDE_TRUSTED_SINCE  'YYYY-MM-DD'，此日期之前的 claude 事件不参与统计
 *   AIUSAGE_COST_CALIBRATION_AT   ISO 时刻，此刻之前生成的 AI 简报一律作废
 *
 * 为什么默认不设限：这两条描述的是「某一台机器上发生过的数据事故」，不是本项目的
 * 固有逻辑。要是把某个具体日期写死成默认值，别人跑起来就会发现自己那段时间的历史
 * 数据凭空从统计里消失，而原因是别人机器上的事故——查都没法查。宁可默认全量放行，
 * 让真正遇到问题的人显式声明边界。
 *
 * 什么时候该开：采集器的去重键换过、或者某段时间的原始日志被证实重复计数，导致那批
 * 事件的 token 与成本整体虚高。这种脏数据一般无法就地还原（原始 JSONL 通常只保留几十天，
 * 过期即无法重采），按时间线整体排除比估算改写更诚实。
 */

/** 只读取需要的几个键，测试里可以传部分对象进来 */
type EnvLike = Record<string, string | undefined>

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/**
 * 可信起始日，空字符串表示不设限。
 *
 * 格式非法一律按「未设置」处理：这是个可选的过滤器，宁可不生效，
 * 也不该拿一个猜出来的日期去悄悄裁掉用户的数据。
 */
export function claudeTrustedSinceDate(env: EnvLike = process.env): string {
  const raw = env.AIUSAGE_CLAUDE_TRUSTED_SINCE?.trim() ?? ''
  if (!DATE_PATTERN.test(raw)) return ''
  return Number.isFinite(new Date(`${raw}T00:00:00`).getTime()) ? raw : ''
}

/** 可信起始时刻的 unix 秒（本地时区当日零点）；未设置时为 0，等于不过滤。 */
export function claudeTrustedSinceTs(env: EnvLike = process.env): number {
  const date = claudeTrustedSinceDate(env)
  return date ? Math.floor(new Date(`${date}T00:00:00`).getTime() / 1000) : 0
}

/**
 * 统计类查询共用的过滤片段：claude 只取可信区间内的事件，其余工具不受限。
 * 使用时在参数列表末尾追加一个 claudeTrustedSinceTs()。未设置边界时它是 0，
 * 条件恒真，等于没有过滤。
 *
 * 注意不要用在 maxEventTs 上——那是采集器判断「从哪继续读」的依据，
 * 一旦被过滤，采集器会把可信起始日之前的日志无限重读。
 */
export const CLAUDE_TRUST_SQL = "(tool <> 'claude' OR ts >= ?)"

/**
 * 成本口径发生变更的时刻，未设置时为 0（不因口径作废任何简报）。
 *
 * 设了它，此刻之前生成的简报一律作废：那些简报引用的 token 与成本是按旧口径算的，
 * 结论（「某项目占用最多」「建议改用 X」）建立在错数字上，不能只按「新鲜度」判断
 * 它还能不能看——哪怕它是一小时前生成的，只要早于这个时刻就该作废。
 */
export function costCalibrationChangedAt(env: EnvLike = process.env): number {
  const raw = env.AIUSAGE_COST_CALIBRATION_AT?.trim() ?? ''
  if (!raw) return 0
  const ts = Math.floor(new Date(raw).getTime() / 1000)
  return Number.isFinite(ts) ? ts : 0
}
