/**
 * 本地存储安全封装（批 1）
 *
 * D-7：会话凭据只走 httpOnly Cookie，**禁止**把 token 写入 localStorage。
 * 本模块只持久化账本 id / 记账草稿 / 隐私开关等非凭据数据，并在启动时
 * 清理旧版 Flutter 前端遗留的 `fl_token`（§13 D-7 实施清单 #7）。
 *
 * 所有访问都带 typeof 守卫与 try/catch，保证在 Node（Vitest）环境、
 * Safari 隐私模式、配额耗尽等场景下静默降级而不抛错。
 */
import { t } from '../i18n'
import type { MessageKey } from '../i18n/zh-CN'

/** 旧版 Flutter 前端把 token 存在这个键里，Cookie 化后必须清理。 */
const LEGACY_TOKEN_KEY = 'fl_token'
/** 当前账本 id（仅数字，不含任何凭据）。 */
export const LEDGER_ID_KEY = 'fambean.ledger_id'
/** 金额隐私遮挡开关。 */
export const PRIVACY_KEY = 'fambean.privacy'
/** 记账草稿键前缀，按账本命名空间隔离。 */
export const DRAFT_KEY_PREFIX = 'fambean.record_draft.'

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') {
      return null
    }
    return localStorage
  } catch {
    return null
  }
}

/** 读取字符串键；不存在或不可用时返回 null。 */
export function readString(key: string): string | null {
  const store = getStorage()
  if (store === null) {
    return null
  }
  try {
    return store.getItem(key)
  } catch {
    return null
  }
}

/** 写入字符串键；失败时静默降级（草稿丢失不影响在线记账主流程）。 */
export function writeString(key: string, value: string): void {
  const store = getStorage()
  if (store === null) {
    return
  }
  try {
    store.setItem(key, value)
  } catch {
    // 隐私模式 / 配额耗尽：静默降级。
  }
}

/** 删除指定键。 */
export function removeKey(key: string): void {
  const store = getStorage()
  if (store === null) {
    return
  }
  try {
    store.removeItem(key)
  } catch {
    // 静默降级。
  }
}

/**
 * 按前缀列出所有键（缓存回收 / 批量清理用）。
 *
 * 只读遍历、不删除，调用方可以放心在拿到完整列表后再动手。
 * localStorage 不可用 / 抛错一律返回空数组。
 */
export function keysWithPrefix(prefix: string): string[] {
  const store = getStorage()
  if (store === null) {
    return []
  }
  try {
    const keys: string[] = []
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i)
      if (key !== null && key.startsWith(prefix)) {
        keys.push(key)
      }
    }
    return keys
  } catch {
    return []
  }
}

/**
 * 按前缀批量删除键（登出清账本数据用）。
 *
 * **先收集再删除**：边遍历 `store.key(i)` 边 removeItem 会漏键——每删一个键，
 * 后面的索引全部前移，`i += 1` 会跳过紧邻的下一个匹配键。
 *
 * localStorage 不可用 / 抛错一律静默：清缓存失败不能阻塞登出流程。
 */
export function removeKeysWithPrefix(prefix: string): void {
  const store = getStorage()
  if (store === null) {
    return
  }
  try {
    for (const key of keysWithPrefix(prefix)) {
      store.removeItem(key)
    }
  } catch {
    // 静默降级。
  }
}

/** 清理旧版 localStorage token，Cookie 化后不再需要。 */
export function clearLegacyToken(): void {
  removeKey(LEGACY_TOKEN_KEY)
}

/** 读取持久化的账本 id；非法值一律视为未选择（绝不回退默认账本 id=1）。 */
export function readLedgerId(): number | null {
  const raw = readString(LEDGER_ID_KEY)
  if (raw === null || raw === '' || !/^\d+$/.test(raw)) {
    return null
  }
  const id = Number(raw)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** 持久化账本 id；null 表示清除。 */
export function writeLedgerId(id: number | null): void {
  if (id === null) {
    removeKey(LEDGER_ID_KEY)
  } else {
    writeString(LEDGER_ID_KEY, String(id))
  }
}

/** 读取金额隐私开关。 */
export function readPrivacy(): boolean {
  return readString(PRIVACY_KEY) === '1'
}

/** 持久化金额隐私开关。 */
export function writePrivacy(enabled: boolean): void {
  writeString(PRIVACY_KEY, enabled ? '1' : '0')
}

/** 按账本命名空间生成草稿键。 */
export function draftKey(ledgerId: number): string {
  return `${DRAFT_KEY_PREFIX}${ledgerId}`
}

/** 读取指定账本的草稿；解析失败或不存在返回 null。 */
export function readDraft<T>(ledgerId: number): T | null {
  const raw = readString(draftKey(ledgerId))
  if (raw === null || raw === '') {
    return null
  }
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/** 写入指定账本的草稿（不含任何凭据）。 */
export function writeDraft<T>(ledgerId: number, draft: T): void {
  writeString(draftKey(ledgerId), JSON.stringify(draft))
}

/** 提交成功后清除草稿。 */
export function clearDraft(ledgerId: number): void {
  removeKey(draftKey(ledgerId))
}

/** 分类拖拽顺序键前缀（按账本命名空间），值为 `{ Expenses: [uuid…], Income: [uuid…] }`（P0 起）。 */
export const CATEGORY_ORDER_KEY_PREFIX = 'fambean.category_order.'

export function categoryOrderKey(ledgerId: number): string {
  return `${CATEGORY_ORDER_KEY_PREFIX}${ledgerId}`
}

/**
 * 读取分类拖拽顺序（P0 起存 uuid；仅作本地草稿，真相源是服务端 sort_order）。
 *
 * 旧格式是 `Record<string, number[]>`（账户 id）。若继续读进来，`indexOf(uuid)`
 * 会全为 -1，排序静默失效且 UI 看起来「保存成功但没生效」——因此整组丢弃并清理
 * 存储，回落到服务端 sort_order。损坏 JSON / 非对象形状同样容错为空对象。
 */
export function readCategoryOrder(ledgerId: number): Record<string, string[]> {
  const key = categoryOrderKey(ledgerId)
  const raw = readString(key)
  if (raw === null || raw === '') {
    return {}
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {}
    }
    const out: Record<string, string[]> = {}
    const record = parsed as Record<string, unknown>
    let dropped = false
    for (const group of Object.keys(record)) {
      const list = record[group]
      if (!Array.isArray(list)) {
        dropped = true
        continue
      }
      const uuids: string[] = []
      let legacy = false
      for (const item of list) {
        if (typeof item === 'string' && item.trim() !== '') {
          uuids.push(item)
        } else {
          // number[] 旧格式或混合脏数据：整组丢弃，绝不把数字当 uuid。
          legacy = true
        }
      }
      if (legacy) {
        dropped = true
        continue
      }
      out[group] = uuids
    }
    if (dropped) {
      // 就地清理脏数据，避免每次读都重复降级。
      if (Object.keys(out).length === 0) {
        removeKey(key)
      } else {
        writeString(key, JSON.stringify(out))
      }
    }
    return out
  } catch {
    return {}
  }
}

/** 写回分类拖拽顺序草稿（按账本命名空间；只存 uuid 序列，不含任何凭据）。 */
export function writeCategoryOrder(
  ledgerId: number,
  order: Record<string, string[]>,
): void {
  writeString(categoryOrderKey(ledgerId), JSON.stringify(order))
}

// ---------- 默认账户记忆（§14.5 #5，批 3） ----------

/**
 * 记一笔的「上次选择」：四类与旧版 local_store.dart 同款，
 * P0 起追加 `fund`（支出 / 收入共用的资金账户位，不按分类拆分）。
 */
export type DefaultAccountKind = 'expense' | 'income' | 'transferOut' | 'transferIn' | 'fund'

export const DEFAULT_ACCOUNT_KINDS: readonly DefaultAccountKind[] = [
  'expense',
  'income',
  'transferOut',
  'transferIn',
  'fund',
]

/** 默认账户各类位的显示名消息键（顶层只存键，不存译文）。 */
const DEFAULT_ACCOUNT_LABEL_KEYS: Record<DefaultAccountKind, MessageKey> = {
  expense: 'core.storage.defaultExpense',
  income: 'core.storage.defaultIncome',
  transferOut: 'core.storage.defaultTransferOut',
  transferIn: 'core.storage.defaultTransferIn',
  fund: 'core.storage.defaultFund',
}

/**
 * 默认账户位显示名（唯一字符串源，设置页直接渲染）。
 *
 * 这些文案**仅用于 UI 展示**，从不写入账本数据 / 导出（持久化的是账户 uuid），
 * 因此可以随语言切换。刻意做成访问时求值的函数：若保持模块顶层常量，
 * 切语言后设置页仍显示旧语言（模块快照陷阱）。
 */
export function defaultAccountLabel(kind: DefaultAccountKind): string {
  return t(DEFAULT_ACCOUNT_LABEL_KEYS[kind])
}

const DEFAULT_ACCOUNT_KEY_PREFIX = 'fambean.default_accounts.'

export function defaultAccountKey(ledgerId: number): string {
  return `${DEFAULT_ACCOUNT_KEY_PREFIX}${ledgerId}`
}

export type DefaultAccountMap = Partial<Record<DefaultAccountKind, string>>

/**
 * 读取默认账户；只接受白名单 kind 与非空字符串 uuid。
 * 损坏 JSON / 非法形状一律容错为空对象，绝不抛错。
 */
export function readDefaultAccounts(ledgerId: number): DefaultAccountMap {
  const raw = readString(defaultAccountKey(ledgerId))
  if (raw === null || raw === '') {
    return {}
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {}
    }
    const record = parsed as Record<string, unknown>
    const out: DefaultAccountMap = {}
    for (const kind of DEFAULT_ACCOUNT_KINDS) {
      const value = record[kind]
      if (typeof value === 'string' && value !== '') {
        out[kind] = value
      }
    }
    return out
  } catch {
    return {}
  }
}

/** 覆盖写入默认账户映射。 */
export function writeDefaultAccounts(ledgerId: number, map: DefaultAccountMap): void {
  writeString(defaultAccountKey(ledgerId), JSON.stringify(map))
}

/** 记一笔成功后回写某一类的「上次选择」。 */
export function setDefaultAccount(ledgerId: number, kind: DefaultAccountKind, uuid: string): void {
  if (uuid === '') {
    return
  }
  const map = readDefaultAccounts(ledgerId)
  map[kind] = uuid
  writeDefaultAccounts(ledgerId, map)
}

/** 设置页「清除全部默认」。 */
export function clearDefaultAccounts(ledgerId: number): void {
  removeKey(defaultAccountKey(ledgerId))
}

// ---------- 会话快照（批 1a：离线续用，P0-1） ----------

/**
 * 会话快照键。断网冷启时用它恢复登录态与账本清单，避免被踢回登录页。
 * **绝不存 token / cookie / password**——凭据仍只走 httpOnly Cookie；本快照
 * 只含渲染离线壳所需的非凭据字段。快照超时（7 天）或 401 即作废。
 */
export const SESSION_SNAPSHOT_KEY = 'fambean.session_snapshot'
/** 快照有效期：7 天（毫秒）。超过即视为过期，必须重新在线校验。 */
export const SESSION_SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** 快照里的用户（不含 role：role 是账本级，从 ledgers 派生，Me() 恒空串）。 */
export interface SessionSnapshotUser {
  id: number
  username: string
  display_name?: string
  is_admin: boolean
  must_change_password: boolean
}

/** 快照里的账本角色（与 api/types 的 LedgerRole 同值，刻意不 import 以保持本模块零耦合）。 */
export type SessionSnapshotRole = 'owner' | 'editor' | 'viewer'

/** 快照里的账本（只保留离线渲染必需字段）。 */
export interface SessionSnapshotLedger {
  id: number
  name: string
  role: SessionSnapshotRole
  default_commodity?: string
  opening_date: string
}

/** 会话快照结构：白名单字段，不含任何凭据。 */
export interface SessionSnapshot {
  user: SessionSnapshotUser
  ledgers: SessionSnapshotLedger[]
  /** 快照写入时刻（毫秒），用于 7 天有效期判定。 */
  authedAt: number
}

/**
 * 读取会话快照；不存在 / 损坏 / localStorage 不可用一律返回 null（绝不抛错）。
 * 严格按白名单校验，任何必需字段缺失或类型不符都视为损坏，退化为纯在线行为。
 */
export function readSessionSnapshot(): SessionSnapshot | null {
  const raw = readString(SESSION_SNAPSHOT_KEY)
  if (raw === null || raw === '') {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    const record = parsed as Record<string, unknown>
    if (typeof record.authedAt !== 'number') {
      return null
    }
    const userRaw = record.user
    if (typeof userRaw !== 'object' || userRaw === null || Array.isArray(userRaw)) {
      return null
    }
    const userRecord = userRaw as Record<string, unknown>
    if (
      typeof userRecord.id !== 'number' ||
      typeof userRecord.username !== 'string' ||
      typeof userRecord.is_admin !== 'boolean' ||
      typeof userRecord.must_change_password !== 'boolean'
    ) {
      return null
    }
    const user: SessionSnapshotUser = {
      id: userRecord.id,
      username: userRecord.username,
      is_admin: userRecord.is_admin,
      must_change_password: userRecord.must_change_password,
    }
    if (typeof userRecord.display_name === 'string') {
      user.display_name = userRecord.display_name
    }
    const ledgers: SessionSnapshotLedger[] = []
    if (Array.isArray(record.ledgers)) {
      for (const item of record.ledgers) {
        if (typeof item !== 'object' || item === null || Array.isArray(item)) {
          continue
        }
        const ledgerRecord = item as Record<string, unknown>
        if (
          typeof ledgerRecord.id !== 'number' ||
          typeof ledgerRecord.name !== 'string' ||
          typeof ledgerRecord.opening_date !== 'string'
        ) {
          continue
        }
        const role = ledgerRecord.role
        if (role !== 'owner' && role !== 'editor' && role !== 'viewer') {
          continue
        }
        const ledger: SessionSnapshotLedger = {
          id: ledgerRecord.id,
          name: ledgerRecord.name,
          role,
          opening_date: ledgerRecord.opening_date,
        }
        if (typeof ledgerRecord.default_commodity === 'string') {
          ledger.default_commodity = ledgerRecord.default_commodity
        }
        ledgers.push(ledger)
      }
    }
    return { user, ledgers, authedAt: record.authedAt }
  } catch {
    return null
  }
}

/** 写入会话快照（只写白名单字段；localStorage 不可用时静默降级为纯在线）。 */
export function writeSessionSnapshot(snapshot: SessionSnapshot): void {
  writeString(SESSION_SNAPSHOT_KEY, JSON.stringify(snapshot))
}

/** 清除会话快照（登出 / 401 / 过期）。 */
export function clearSessionSnapshot(): void {
  removeKey(SESSION_SNAPSHOT_KEY)
}
