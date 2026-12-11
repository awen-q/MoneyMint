/**
 * 交易离线读兜底（P1 / T01）
 *
 * 两个数据源严格分开，绝不混用：
 * 1. **当月窗口缓存**（localStorage，`core/txnWindowCache`）：行里带服务端数字
 *    id 与 Beancount 全名分录，适合「交易详情按数字 id 定位」；
 * 2. **IDB 全量交易镜像**（`LocalTxn`）：只有 uuid，用 `account_uuid` 过滤出
 *    某账户的流水，适合「账户详情只读列表」。
 *
 * 关键防线：按数字 id 精确查找，命中不到就是 `not_cached`，**禁止用第一条交易
 * 兜底**——那会把别的交易详情当成用户点的那笔展示，属于静默错数据。
 */
import type { AccountView, TransactionView } from '@/api/types'
import type { TransactionKind } from '@/core/record'
import { syntheticId } from '@/core/sync/accountAdapter'
import type { LocalTxn } from '@/core/sync/models'
import { readTxnWindowCache, type TxnWindowCache } from '@/core/txnWindowCache'

import { inferAccountType } from './accountFallback'
import type { AccountFlowRow, TxnCacheLookup } from './types'

/** 数组防御：脏数据 / 旧调用方传入 undefined 时按空数组处理。 */
function asArray<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : []
}

/**
 * 在当月窗口缓存里按**服务端数字 id**找一笔交易。
 *
 * - `readTxnWindowCache()` 返回 null（无缓存 / TTL 过期 / 月份不匹配 / 脏数据）→ `no_source`；
 * - 合法空月（`txns: []`）有缓存源但查不到 id → `not_cached`，不能误报成无源；
 * - 有缓存但 id 不在（更早月 / 400 行裁剪 / 已删除）→ `not_cached`；
 * - 命中行的 `date` 不属于 `cache.month` → `not_cached`：缓存是「最近一次成功
 *   加载的那个月」，不是自然当月，跨月命中会把 A 月的交易填进 B 月详情页。
 */
export function findTxnInWindowCache(ledgerId: number, id: number): TxnCacheLookup {
  let cache: TxnWindowCache | null = null
  try {
    cache = readTxnWindowCache(ledgerId)
  } catch {
    return { state: 'no_source' }
  }
  if (cache === null) {
    return { state: 'no_source' }
  }
  const found = asArray(cache.txns).find(
    (txn) => txn !== null && txn !== undefined && txn.id === id,
  )
  if (found === undefined || !found.date.startsWith(cache.month)) {
    return { state: 'not_cached' }
  }
  return { state: 'hit', txn: found }
}

/** 在 IDB 全量交易镜像里按 uuid 精确查找（跨全月）；找不到返回 null。 */
export function findTxnInIdbByUuid(locals: LocalTxn[], uuid: string): LocalTxn | null {
  if (typeof uuid !== 'string' || uuid === '') {
    return null
  }
  const found = asArray(locals).find(
    (txn) => txn !== null && txn !== undefined && txn.uuid === uuid,
  )
  return found === undefined ? null : found
}

/** 可选文本归一：非字符串 / 空串视为未设置。 */
function optionalText(value: string | undefined): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * `LocalTxn`（IDB 全量镜像）→ 只读 `TransactionView`。
 *
 * 五类缺口：
 * - 无服务端数字 id → `syntheticId(uuid)`，调用方据 `id < 0` 自行置
 *   `internalOnlyId = true`；只作内部行标识，禁止进路由 / 写请求；
 * - `posting.account_id` 同样为 `syntheticId(account_uuid)`；
 * - `posting.account` 取 `uuidToName` 的规范全名（如 `Expenses:Food`），查不到时用
 *   uuid 原值占位，**不伪造 `Expenses:` 前缀**；
 * - IDB 的 `reversed_of` 映射到 UI 字段 `reversal_of`，`reversed_by` 透传；
 * - 不写 `can_edit`（视图侧走离线编辑态，不解释成无权限）；
 * - `created_by_name` 缺失补空串；`tags/date/flag/description` 透传，`flag` 归一。
 */
export function localTxnToTransactionView(
  local: LocalTxn,
  uuidToName: Map<string, string>,
): TransactionView {
  const uuid = typeof local.uuid === 'string' ? local.uuid : ''
  const view: TransactionView = {
    id: syntheticId(uuid),
    uuid,
    date: local.date,
    flag: local.flag === '!' ? '!' : '*',
    description: local.description,
    created_by_name: typeof local.created_by_name === 'string' ? local.created_by_name : '',
    tags: Array.isArray(local.tags) ? local.tags.slice() : [],
    postings: [],
  }

  for (const posting of asArray(local.postings)) {
    const accountUuid = typeof posting.account_uuid === 'string' ? posting.account_uuid : ''
    const mapped = uuidToName.get(accountUuid)
    view.postings.push({
      account_id: syntheticId(accountUuid),
      account: typeof mapped === 'string' && mapped !== '' ? mapped : accountUuid,
      commodity: posting.commodity,
      amount: posting.amount,
    })
  }

  const reversalOf = optionalText(local.reversed_of)
  if (reversalOf !== undefined) {
    view.reversal_of = reversalOf
  }
  const reversedBy = optionalText(local.reversed_by)
  if (reversedBy !== undefined) {
    view.reversed_by = reversedBy
  }
  return view
}

/**
 * 从窗口缓存行的分录构造只读 `AccountView`。
 *
 * `id` 必须保留 `posting.account_id`（服务端真实正数），`name` 用 Beancount
 * 全名，`balances = {}` 表示余额不可信。uuid 在窗口缓存里不存在，留空串；
 * 按 account_id 去重，避免同一账户在复合交易中重复出现在筛选器里。
 */
export function accountViewsForCachedTxn(txn: TransactionView): AccountView[] {
  const seen = new Set<number>()
  const views: AccountView[] = []
  for (const posting of asArray(txn === null || txn === undefined ? [] : txn.postings)) {
    if (seen.has(posting.account_id)) {
      continue
    }
    seen.add(posting.account_id)
    views.push({
      id: posting.account_id,
      uuid: '',
      name: posting.account,
      type: inferAccountType(posting.account),
      open_date: '',
      sort_order: 0,
      balances: {},
    })
  }
  return views
}

/**
 * 从 IDB 全量交易里投影某账户的只读流水。
 *
 * 只取 `posting.account_uuid === targetUuid` 的分录；金额是**分录金额**而不是
 * 整笔交易金额，因此账户详情页能正确显示该账户这一腿的增减。`uuidToName`
 * 存 uuid → 规范全名（或显示名），缺失时用 uuid 本身（此时类型回退 expense）。
 */
export function localTxnsToAccountRows(
  locals: LocalTxn[],
  uuidToName: Map<string, string>,
  targetUuid: string,
): AccountFlowRow[] {
  const rows: AccountFlowRow[] = []
  for (const txn of asArray(locals)) {
    if (txn === null || txn === undefined) {
      continue
    }
    for (const posting of asArray(txn.postings)) {
      if (posting.account_uuid !== targetUuid) {
        continue
      }
      const mapped = uuidToName.get(posting.account_uuid)
      const name = typeof mapped === 'string' && mapped !== '' ? mapped : posting.account_uuid
      rows.push({
        uuid: txn.uuid,
        date: txn.date,
        description: txn.description,
        kind: kindFromAccountName(name),
        amount: posting.amount,
        commodity: posting.commodity,
      })
    }
  }
  return rows
}

/**
 * 按账户全名前缀判定流水类型，与 `core/record.transactionKind` 的口径一致：
 * Equity 优先视作期初，纯资金账户之间视作转账，未知前缀回退 expense。
 */
export function kindFromAccountName(name: string): TransactionKind {
  const text = typeof name === 'string' ? name : ''
  const colon = text.indexOf(':')
  const prefix = (colon < 0 ? text : text.slice(0, colon)).trim()
  switch (prefix) {
    case 'Income':
      return 'income'
    case 'Equity':
      return 'opening'
    case 'Assets':
    case 'Liabilities':
      return 'transfer'
    case 'Expenses':
    default:
      return 'expense'
  }
}
