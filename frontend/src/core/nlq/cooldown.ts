/**
 * 「问一问」划掉冷却阶梯（纯函数，now / today 由调用方注入）
 *
 * product 定稿阶梯（quiet / normal / always 都生效；off 不累积）：
 * - 划掉 1 次        → 3 天内全类型不出；
 * - 连续划掉 2 次（期间无点开）→ 7 天内仅行为型可出；
 * - 累计划掉 5 次    → 14 天完全静默 + 显示「可去设置关闭」提示；
 * - 点开卡片并完成一次有效查询（确认 / 跳转结果页）→ 计数清零回默认档。
 *
 * 档位差异（normal「常提醒」）：冷却天数减半**向上取整**（3→2、7→4、14→7）。
 * always「不豁免划掉冷却」：沿用 quiet 的 3/7/14 全长。
 */
import { dayDiff } from './time'
import type { CooldownStatus, NlTier, NlPrefState } from './types'

/** 阶梯基准天数（quiet / always）。 */
const LADDER = { first: 3, second: 7, fifth: 14 } as const

/** normal（常提醒）档的减半向上取整天数。 */
const LADDER_NORMAL = { first: 2, second: 4, fifth: 7 } as const

/** 划掉冷却相关的状态切片（NlPrefState 的三个字段）。 */
type CooldownRecord = Pick<NlPrefState, 'dismissCount' | 'lastDismissAt' | 'lastValidQueryAt'>

/**
 * 记录一次划掉：计数 +1，最近划掉日 = today。
 * off 档不累积——调用方（store）负责在 off 档跳过本函数。
 */
export function recordDismiss(record: CooldownRecord, today: string): CooldownRecord {
  return {
    dismissCount: record.dismissCount + 1,
    lastDismissAt: today,
    lastValidQueryAt: record.lastValidQueryAt,
  }
}

/**
 * 记录一次有效查询：计数清零，回默认档行为。
 * 「点开卡片并完成一次有效查询（确认 / 跳转结果页）」由 store 在导航成功时调用。
 */
export function recordValidQuery(record: CooldownRecord, today: string): CooldownRecord {
  return {
    dismissCount: 0,
    lastDismissAt: record.lastDismissAt,
    lastValidQueryAt: today,
  }
}

/** 档位对应的阶梯天数。 */
function ladderOf(tier: NlTier): { first: number; second: number; fifth: number } {
  return tier === 'normal' ? LADDER_NORMAL : LADDER
}

/** 截止日：`lastDismissAt + days` 天（`YYYY-MM-DD`）；基准非法返回 null。 */
function untilKey(lastDismissAt: string, days: number): string | null {
  const [year, month, day] = lastDismissAt.split('-').map(Number)
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    !Number.isSafeInteger(year) ||
    !Number.isSafeInteger(month) ||
    !Number.isSafeInteger(day)
  ) {
    return null
  }
  const date = new Date(year, month - 1, day + days)
  const two = (value: number): string => (value < 10 ? `0${value}` : String(value))
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/**
 * 冷却状态判定（纯函数）。
 *
 * - dismissCount ≥ 5 且仍在 14 天静默窗内 → full + showOffHint；
 * - dismissCount ≥ 2 且仍在 7 天窗内 → behaviorOnly；
 * - dismissCount = 1 且仍在 3 天窗内 → full；
 * - 其余 → none。
 *
 * `today` 为 `YYYY-MM-DD`。窗口过期（今天 ≥ 截止日）后等级自然回落 none；
 * 计数保留（累计语义），下次划掉从当前计数继续爬阶梯。
 */
export function cooldownStatus(record: CooldownRecord, today: string, tier: NlTier): CooldownStatus {
  const ladder = ladderOf(tier)
  const count = record.dismissCount
  if (count < 1 || record.lastDismissAt === null) {
    return { level: 'none', silentUntil: null, showOffHint: false }
  }
  const diff = dayDiff(record.lastDismissAt, today)
  if (diff === null || diff < 0) {
    // 时间倒流 / 脏数据：按不受限处理，绝不该出现「永久静默」。
    return { level: 'none', silentUntil: null, showOffHint: false }
  }

  if (count >= 5) {
    const until = untilKey(record.lastDismissAt, ladder.fifth)
    const active = until !== null && today < until
    return {
      level: active ? 'full' : 'none',
      silentUntil: active ? until : null,
      showOffHint: active,
    }
  }
  if (count >= 2) {
    const until = untilKey(record.lastDismissAt, ladder.second)
    const active = until !== null && today < until
    return {
      level: active ? 'behaviorOnly' : 'none',
      silentUntil: null,
      showOffHint: false,
    }
  }
  const until = untilKey(record.lastDismissAt, ladder.first)
  const active = until !== null && today < until
  return {
    level: active ? 'full' : 'none',
    silentUntil: active ? until : null,
    showOffHint: false,
  }
}
