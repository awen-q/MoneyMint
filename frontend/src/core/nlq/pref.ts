/**
 * 「问一问」偏好持久化（localStorage，key 按 member_id，纯函数）
 *
 * key：`fambean.nlquery.pref.<memberId>`（product 定稿）。
 * JSON 损坏 / 缺失 / 字段非法 → 回退默认档 quiet（绝不抛错、绝不半读）。
 *
 * `exportState` / `importState` 为 P1 云同步的签名占位：P0 只做本地序列化
 * 与校验式反序列化，**不实现任何同步逻辑**。
 */
import { readString, writeString } from '@/core/storage'
import { defaultPrefState, NL_TIERS, type NlPrefState, type NlTier } from './types'

/** 键前缀（按 member_id 命名空间隔离）。 */
export const NL_PREF_KEY_PREFIX = 'fambean.nlquery.pref.'

/** 组合某个成员的偏好键。 */
export function prefKey(memberId: string | number): string {
  return `${NL_PREF_KEY_PREFIX}${String(memberId)}`
}

/** 档位合法值守门。 */
function isNlTier(value: unknown): value is NlTier {
  return NL_TIERS.indexOf(value as NlTier) >= 0
}

/** 日期字段形状：`YYYY-MM-DD`。 */
const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/
/** 窗口键形状：`YYYY-MM`（lastRhythmWindowKey 专用，不是日键）。 */
const MONTH_KEY_RE = /^\d{4}-\d{2}$/

/** revive 的「非法」哨兵：与「缺失（undefined）→ 默认值」区分。 */
const INVALID = Symbol('nlq-pref-invalid')

/** 日键字段：缺失 → null；非法 → INVALID。 */
function reviveDay(record: Record<string, unknown>, key: string): string | null | typeof INVALID {
  const value = record[key]
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value === 'string' && DAY_KEY_RE.test(value)) {
    return value
  }
  return INVALID
}

/** 从任意 JSON 值重建偏好状态；缺失字段回默认，**存在但非法**整体拒绝（null）。 */
function revive(raw: unknown): NlPrefState | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const record = raw as Record<string, unknown>
  const fallback = defaultPrefState()

  // tier：缺失 → 默认 quiet；存在但非法 → 整体拒绝。
  const tierRaw = record['tier']
  if (tierRaw !== undefined && !isNlTier(tierRaw)) {
    return null
  }
  // dismissCount：缺失 → 0；存在但非法 → 整体拒绝。
  const countRaw = record['dismissCount']
  let dismissCount = fallback.dismissCount
  if (countRaw !== undefined) {
    if (typeof countRaw !== 'number' || !Number.isSafeInteger(countRaw) || countRaw < 0) {
      return null
    }
    dismissCount = countRaw
  }
  // lastRhythmWindowKey 是月键，单独守门。
  const windowRaw = record['lastRhythmWindowKey']
  let windowKey: string | null = null
  if (windowRaw !== undefined && windowRaw !== null) {
    if (typeof windowRaw !== 'string' || !MONTH_KEY_RE.test(windowRaw)) {
      return null
    }
    windowKey = windowRaw
  }

  const lastDismissAt = reviveDay(record, 'lastDismissAt')
  const lastValidQueryAt = reviveDay(record, 'lastValidQueryAt')
  const lastOpenAt = reviveDay(record, 'lastOpenAt')
  const lastRhythmShownAt = reviveDay(record, 'lastRhythmShownAt')
  const lastReturnShownAt = reviveDay(record, 'lastReturnShownAt')
  if (
    lastDismissAt === INVALID ||
    lastValidQueryAt === INVALID ||
    lastOpenAt === INVALID ||
    lastRhythmShownAt === INVALID ||
    lastReturnShownAt === INVALID
  ) {
    return null
  }
  return {
    tier: tierRaw === undefined ? fallback.tier : tierRaw,
    dismissCount,
    lastDismissAt,
    lastValidQueryAt,
    lastOpenAt,
    lastRhythmShownAt,
    lastRhythmWindowKey: windowKey,
    lastReturnShownAt,
  }
}

/**
 * 读取成员偏好。键缺失 / JSON 损坏 / 字段非法一律回退默认档 quiet，
 * 不写回存储（避免把「读失败」放大成「覆盖用户数据」）。
 */
export function loadPref(memberId: string | number): NlPrefState {
  const raw = readString(prefKey(memberId))
  if (raw === null || raw === '') {
    return defaultPrefState()
  }
  try {
    const parsed = revive(JSON.parse(raw))
    return parsed === null ? defaultPrefState() : parsed
  } catch {
    return defaultPrefState()
  }
}

/** 写入成员偏好；存储不可用（隐私模式等）静默降级，绝不抛错。 */
export function savePref(memberId: string | number, state: NlPrefState): void {
  writeString(prefKey(memberId), JSON.stringify(state))
}

/** 换档：返回新状态（不可变更新，不原地改）。 */
export function setTier(state: NlPrefState, tier: NlTier): NlPrefState {
  return { ...state, tier }
}

// ---------- P1 云同步占位（P0 不实现同步逻辑） ----------

/** P1 云同步导出（签名占位）：P0 仅返回本地状态的 JSON 串。 */
export function exportState(state: NlPrefState): string {
  return JSON.stringify(state)
}

/** P1 云同步导入（签名占位）：P0 仅做校验式解析，非法返回 null（不落盘）。 */
export function importState(json: string): NlPrefState | null {
  try {
    return revive(JSON.parse(json))
  } catch {
    return null
  }
}
