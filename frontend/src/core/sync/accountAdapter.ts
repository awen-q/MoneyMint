/**
 * 账户本地兜底适配器（批 1b / P0-2）
 *
 * 记账页在断网时改用 IndexedDB 缓存的账户快照渲染选择器。`LocalAccount` 的主键是
 * uuid，而记账表单的四个账户字段（`categoryAccountId` / `fundAccountId` /
 * `transferFromAccountId` / `transferToAccountId`）在全站契约里都是 `number`
 * （服务端自增 id），两者不能混用，也不允许为了离线兜底去改表单字段类型。
 *
 * 做法：由 uuid 派生一个**稳定的合成负数 id**
 * `syntheticId(uuid) = -(1 + fnv1a32(uuid) % 0x7fffffff)`：
 * - 恒为负整数，与服务端自增 id（恒 ≥ 1）天然不冲突，`isSyntheticId` 一眼可辨；
 * - 同一 uuid 任何时候派生值完全一致（跨刷新、跨 tab、跨设备），因此草稿与
 *   「默认账户记忆」里存的 id 在离线期间依然命中；
 * - 绝对值 ≤ 0x7fffffff，远在 `Number.MAX_SAFE_INTEGER` 之内。
 *
 * 本模块是**纯函数集合**：不读写 localStorage / IndexedDB，不发网络请求，
 * 不依赖 store，也不修改入参。任何副作用都不属于这里。
 */
import type { AccountType, AccountView } from '@/api/types'
import type { LocalAccount } from '@/core/sync/models'

/** FNV-1a 32 位偏移基（标准实现口径，空串哈希即此值）。 */
const FNV_OFFSET_BASIS = 0x811c9dc5
/** FNV-1a 32 位质数。 */
const FNV_PRIME = 0x01000193
/** 合成 id 取模上界：保证 `|id| ≤ 0x7fffffff`，且 `id` 永不为 0。 */
const SYNTHETIC_ID_MODULUS = 0x7fffffff

/** Beancount 五大类白名单，用于把 `LocalAccount.type`（string）安全收窄。 */
const ACCOUNT_TYPES: readonly AccountType[] = [
  'Assets',
  'Liabilities',
  'Equity',
  'Income',
  'Expenses',
]

/**
 * FNV-1a 32 位哈希，返回无符号整数（`>>> 0` 归一，永不出现负数）。
 *
 * 逐 UTF-16 码元参与运算：被哈希的只有账户 uuid（`loc-*` / 服务端 UUID，全部
 * ASCII），此时与「按 UTF-8 字节哈希」结果一致；非 ASCII 输入同样确定。
 */
export function fnv1a32(input: string): number {
  const text = typeof input === 'string' ? input : String(input)
  let hash = FNV_OFFSET_BASIS
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    // Math.imul 做 32 位乘法，避免 2^53 精度丢失；>>> 0 转回无符号。
    hash = Math.imul(hash, FNV_PRIME) >>> 0
  }
  return hash >>> 0
}

/**
 * 由 uuid 派生合成负数 id（纯函数、确定性）。
 *
 * `-(1 + hash % 0x7fffffff)`：`1 +` 保证不会产生 `-0`（`-0` 在 `=== 0` 与
 * `Object.is` 下语义混乱，且 JSON 往返会变成 0）。
 */
export function syntheticId(uuid: string): number {
  return -(1 + (fnv1a32(uuid) % SYNTHETIC_ID_MODULUS))
}

/** 是否为合成 id（离线兜底账户）。只认「安全负整数」，`-0` 不算。 */
export function isSyntheticId(id: number): boolean {
  return Number.isSafeInteger(id) && id < 0
}

/** 把任意字符串收窄成 `AccountType`；未知取值回退 Assets（不入分类，避免误记账）。 */
function normalizeAccountType(value: string): AccountType {
  const found = ACCOUNT_TYPES.find((item) => item === value)
  return found === undefined ? 'Assets' : found
}

/** 可选字段归一：非字符串 / 空串视为「未设置」，避免 `undefined` 与 `''` 两套语义。 */
function optionalText(value: string | undefined): string | undefined {
  if (typeof value !== 'string' || value === '') {
    return undefined
  }
  return value
}

/** sort_order 归一：非有限数字按 0（与服务端缺省一致）。 */
function normalizeSortOrder(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * `LocalAccount`（IndexedDB 快照）→ `AccountView`（记账页消费的视图模型）。
 *
 * 字段一一对应，不做任何业务推断：
 * - `id` 走 `syntheticId(uuid)`，负数即「本机兜底账户」；
 * - `balances` 给空对象：离线没有余额快照，`balanceOf` 会按 0.00 展示；
 * - 可选字段缺省即不写键（不用 `as any`，也不用 `undefined` 占位）。
 */
export function localToAccountView(local: LocalAccount): AccountView {
  const uuid = typeof local.uuid === 'string' ? local.uuid : ''
  const view: AccountView = {
    id: syntheticId(uuid),
    uuid,
    name: typeof local.name === 'string' && local.name !== '' ? local.name : uuid,
    type: normalizeAccountType(typeof local.type === 'string' ? local.type : ''),
    open_date: typeof local.open_date === 'string' ? local.open_date : '',
    sort_order: normalizeSortOrder(local.sort_order),
    balances: {},
  }
  const displayName = optionalText(local.display_name)
  if (displayName !== undefined) {
    view.display_name = displayName
  }
  const closeDate = optionalText(local.close_date)
  if (closeDate !== undefined) {
    view.close_date = closeDate
  }
  const restriction = optionalText(local.commodity_restriction)
  if (restriction !== undefined) {
    view.commodity_restriction = restriction
  }
  const icon = optionalText(local.icon)
  if (icon !== undefined) {
    view.icon = icon
  }
  const color = optionalText(local.color)
  if (color !== undefined) {
    view.color = color
  }
  const parentUuid = optionalText(local.parent_uuid)
  if (parentUuid !== undefined) {
    view.parent_uuid = parentUuid
  }
  const subType = optionalText(local.sub_type)
  if (subType !== undefined) {
    view.sub_type = subType
  }
  return view
}
