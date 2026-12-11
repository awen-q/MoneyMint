/**
 * 账户来源判定与本地镜像适配（P1 离线读兜底 / T01）
 *
 * 核心防线：`networkAccounts = []` 是网络权威的**真空态**，而
 * `networkAccounts = null` 加上空缓存是**兜底失败**。后者绝不能返回空数组冒充
 * 空态——IndexedDB 打开失败时 MemorySyncStore 里根本没有账户，
 * `getCachedAccounts()` 又把异常吞成 `[]`，一旦混淆就会把「数据丢了」误报成
 * 「账本本来就是空的」，用户不会再点重试。
 *
 * 本模块全部为纯函数；store / IDB / 网络通过参数注入，不隐式依赖任何全局状态。
 */
import type { AccountType, AccountView } from '@/api/types'
import { localToAccountView, syntheticId } from '@/core/sync/accountAdapter'
import type { LocalAccount } from '@/core/sync/models'

import type { AccountSourceResult, DetailLocator, LoadAccountsArgs } from './types'

/** Beancount 五大类白名单（与 `core/sync/accountAdapter` 同口径）。 */
const ACCOUNT_TYPE_WHITELIST: readonly AccountType[] = [
  'Assets',
  'Liabilities',
  'Equity',
  'Income',
  'Expenses',
]

/** 数组防御：脏数据 / 旧调用方传入 undefined 时按空数组处理。 */
function asArray<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : []
}

/**
 * 判定账户数据来源。
 *
 * 判定表（严格）：
 * | network | cache | memory | state        | trusted | localOnly | balancesTrusted |
 * | 数组    | 任意  | 任意   | network      | true    | false     | true            |
 * | null    | 非空  | 任意   | cache_local  | false   | true      | false           |
 * | null    | 空    | 非空   | stale        | false   | true      | false           |
 * | null    | 空    | 空     | unavailable  | false   | false     | false           |
 *
 * `isOffline` 参与入参契约但不改变判定：离线只是解释原因，不制造数据。
 */
export function decideAccountSource(args: LoadAccountsArgs): AccountSourceResult {
  if (Array.isArray(args.networkAccounts)) {
    return {
      accounts: args.networkAccounts,
      state: 'network',
      trusted: true,
      localOnly: false,
      balancesTrusted: true,
    }
  }

  const cached = asArray(args.cachedAccounts)
  if (cached.length > 0) {
    return {
      accounts: cachedToAccountViews(cached),
      state: 'cache_local',
      trusted: false,
      localOnly: true,
      balancesTrusted: false,
    }
  }

  const memory = asArray(args.memoryAccounts)
  if (memory.length > 0) {
    return {
      accounts: memory,
      state: 'stale',
      trusted: false,
      localOnly: true,
      balancesTrusted: false,
    }
  }

  return {
    accounts: [],
    state: 'unavailable',
    trusted: false,
    localOnly: false,
    balancesTrusted: false,
  }
}

/**
 * 带注入的账户加载流程：先网络，失败再读 IDB 镜像，都失败返回 `unavailable`。
 *
 * 任何异常（网络、缓存、内存快照、离线判定）都被吞掉，绝不抛给调用方；否则
 * 离线兜底自身会把页面打挂。`fetchNetwork()` 成功时即使返回空数组也立即定案，
 * 不会再去读缓存——200 空数组就是权威空态。
 */
export async function loadAccountsWithFallback(
  fetchNetwork: () => Promise<AccountView[]>,
  readCache: () => Promise<LocalAccount[]>,
  getMemory: () => AccountView[],
  isOffline: () => boolean,
): Promise<AccountSourceResult> {
  const safeIsOffline = (): boolean => {
    try {
      return isOffline() === true
    } catch {
      return false
    }
  }

  try {
    const rows = await fetchNetwork()
    return decideAccountSource({
      networkAccounts: rows,
      cachedAccounts: [],
      memoryAccounts: [],
      isOffline: safeIsOffline(),
    })
  } catch {
    // 网络腿失败：只有这时才允许本地数据说话。
  }

  try {
    const cache = await readCache()
    return decideAccountSource({
      networkAccounts: null,
      cachedAccounts: cache,
      memoryAccounts: getMemory(),
      isOffline: safeIsOffline(),
    })
  } catch {
    return decideAccountSource({
      networkAccounts: null,
      cachedAccounts: [],
      memoryAccounts: [],
      isOffline: safeIsOffline(),
    })
  }
}

/** 从 query / 路由参数中提取正整数 id；0、负数、非数字串一律无效。 */
function positiveId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

/** 非空字符串 uuid（去首尾空白）；空白串视为缺失。`loc-*` 与 UUID 形都接受。 */
function normalizedUuid(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const text = value.trim()
  return text === '' ? null : text
}

/**
 * 两个详情页共用的定位器解析（含保留的 `/accounts/u/:uuid` 路由）。
 *
 * 判定顺序：
 * 1. `queryId` 或 `routeParamId` 为正安全整数 → `{kind:'id'}`（数字优先，现有链接行为不变）；
 * 2. 否则 `queryUuid` 或 `routeParamUuid` 非空字符串 → `{kind:'uuid'}`；
 * 3. 否则 → `null`。
 *
 * 负数 id（含 `syntheticId(uuid)` 合成负数）**绝不**返回 `{kind:'id'}`，只可作
 * 内部行标识，禁止进路由 / 写请求；有可用 uuid 时走 uuid，否则 null。
 */
export function parseDetailLocator(
  queryId: unknown,
  queryUuid: unknown,
  routeParamId: unknown,
  routeParamUuid?: unknown,
): DetailLocator {
  const id = positiveId(queryId) ?? positiveId(routeParamId)
  if (id !== null) {
    return { kind: 'id', value: id }
  }
  const uuid = normalizedUuid(queryUuid) ?? normalizedUuid(routeParamUuid)
  return uuid === null ? null : { kind: 'uuid', value: uuid }
}

/**
 * `LocalAccount[]` → `AccountView[]`。
 *
 * 字段映射只调用 `localToAccountView`（不复制映射逻辑），额外按 `uuid` 与
 * `syntheticId(uuid)` 双去重：脏数据可能出现同 uuid 两行，或不同 uuid 恰好
 * 派生出同一个负数 id（后者会让表单选中态串号），都必须只保留第一行。
 */
export function cachedToAccountViews(locals: LocalAccount[]): AccountView[] {
  const seenUuid = new Set<string>()
  const seenId = new Set<number>()
  const views: AccountView[] = []
  for (const local of asArray(locals)) {
    if (local === null || local === undefined) {
      continue
    }
    const uuid = typeof local.uuid === 'string' ? local.uuid : ''
    const id = syntheticId(uuid)
    if (seenUuid.has(uuid) || seenId.has(id)) {
      continue
    }
    seenUuid.add(uuid)
    seenId.add(id)
    views.push(localToAccountView(local))
  }
  return views
}

/** 按 uuid 找账户；找不到返回 null（调用方据此区分「本地没有」与「网络说没有」）。 */
export function findAccountByUuid(views: AccountView[], uuid: string): AccountView | null {
  if (typeof uuid !== 'string' || uuid === '') {
    return null
  }
  const found = asArray(views).find(
    (view) => view !== null && view !== undefined && view.uuid === uuid,
  )
  return found === undefined ? null : found
}

/**
 * 从 Beancount 全名推断账户大类：只认首个 `:` 前的白名单段，否则回退 Assets。
 *
 * 与 `localToAccountView` 的收窄口径一致：未知账户按 Assets 处理，避免误入
 * 支出 / 收入分类造成错账。
 */
export function inferAccountType(name: string): AccountType {
  const text = typeof name === 'string' ? name : ''
  const colon = text.indexOf(':')
  const prefix = (colon < 0 ? text : text.slice(0, colon)).trim()
  const found = ACCOUNT_TYPE_WHITELIST.find((item) => item === prefix)
  return found === undefined ? 'Assets' : found
}
