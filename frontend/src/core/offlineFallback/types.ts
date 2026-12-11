/**
 * P1 离线读兜底：共享契约（T01）
 *
 * 这里只放纯数据类型，不引用 store、不发请求。四个视图（记账页 / 账户详情 /
 * 交易详情 / 设置页）通过注入函数把数据来源交给本批的纯函数，判定结果统一用
 * `AccountSourceResult` / `TxnCacheLookup` 表达。
 */
import type { AccountType, AccountView, TransactionView } from '@/api/types'
import type { TransactionKind } from '@/core/record'
import type { LocalAccount } from '@/core/sync/models'

/**
 * 数据来源状态。
 *
 * - `network`：网络权威，包括 200 空数组（真正的空态）；
 * - `cache_local`：网络腿失败，但 IndexedDB 账户镜像语义等价；
 * - `stale`：在线刷新失败，只有内存旧快照（可能已过期）；
 * - `unavailable`：没有任何等价数据，是可重试的失败态，**不是空态**。
 */
export type SourceState = 'network' | 'cache_local' | 'stale' | 'unavailable'

/** 账户来源判定结果：数据 + 三条可信度标记。 */
export interface AccountSourceResult {
  accounts: AccountView[]
  state: SourceState
  /** 只有 network 为 true；可信到足以判定「账户不存在 / 已删除」。 */
  trusted: boolean
  /** 来自本地镜像或旧快照。 */
  localOnly: boolean
  /** 只有 network 为 true；false 时所有余额位显示「—」。 */
  balancesTrusted: boolean
}

/** v2 新名字（别名，不改 v1 调用方）：供 T02~T07 使用。 */
export type AccountFallbackResult = AccountSourceResult

/** 判定输入；`networkAccounts = null` 明确表示网络腿失败（区别于 `[]` 空态）。 */
export interface LoadAccountsArgs {
  networkAccounts: AccountView[] | null
  cachedAccounts: LocalAccount[]
  memoryAccounts: AccountView[]
  isOffline: boolean
}

/** 单笔交易在「当月窗口缓存」里的查找结果。 */
export type TxnCacheLookup =
  | { state: 'hit'; txn: TransactionView }
  /** 有缓存，但数字 id 不在（更早月 / 400 行裁剪 / 已删除）。 */
  | { state: 'not_cached' }
  /** 无缓存 / TTL 过期 / 脏数据 / 无账本。 */
  | { state: 'no_source' }

/** 账户流水行（本地全量交易投影，供详情页只读渲染）。 */
export interface AccountFlowRow {
  uuid: string
  date: string
  description: string
  kind: TransactionKind
  amount: string
  commodity: string
}

/** 详情页来源状态：窗口缓存与 IDB 全量镜像必须区分，便于给出正确提示。 */
export type DetailSourceState = 'network' | 'window_cache' | 'idb_full' | 'stale' | 'unavailable'

/** 详情页定位器：数字 id 优先，uuid 兜底；两者都没有时按不可定位处理。 */
export type DetailLocator =
  | { kind: 'id'; value: number }
  | { kind: 'uuid'; value: string }
  | null

/** 交易详情的本地兜底结果。 */
export interface DetailTxnResult {
  txn: TransactionView | null
  source: DetailSourceState
  /** true = id 为 syntheticId(uuid)，只作内部行标识，禁止进路由 / 写请求 */
  internalOnlyId: boolean
  noteKey: 'offline.localOnly' | 'common.staleNotice' | null
}

/** Beancount 五大类，供本目录纯函数共享（类型来自 api 契约）。 */
export type { AccountType }
