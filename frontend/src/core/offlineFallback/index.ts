/**
 * P1 离线读兜底公共入口（T01）。
 *
 * 所有导出都是纯函数 / 纯类型：调用方注入网络、IDB、内存快照的读取函数，
 * 本目录不会隐式依赖 Pinia、localStorage 或网络客户端。
 */
export type {
  AccountFallbackResult,
  AccountFlowRow,
  AccountSourceResult,
  AccountType,
  DetailLocator,
  DetailSourceState,
  DetailTxnResult,
  LoadAccountsArgs,
  SourceState,
  TxnCacheLookup,
} from './types'

export {
  cachedToAccountViews,
  decideAccountSource,
  findAccountByUuid,
  inferAccountType,
  loadAccountsWithFallback,
  parseDetailLocator,
} from './accountFallback'

export {
  accountViewsForCachedTxn,
  findTxnInIdbByUuid,
  findTxnInWindowCache,
  kindFromAccountName,
  localTxnToTransactionView,
  localTxnsToAccountRows,
} from './txnFallback'
