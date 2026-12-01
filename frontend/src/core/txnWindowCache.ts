/**
 * 账单页「当月窗口」本地缓存（P0-3 / B）
 *
 * 断网冷启时 `ledgerData` 的 `txns` 只来自网络，一旦 `accountApi.list()` /
 * `transactionApi.listPage()` 失败就只剩一个 `error`，账单页变成「加载失败」。
 * 这里把**最近一次成功拉到的那个月窗口**落到 localStorage，作为离线兜底数据源。
 *
 * 三条设计约束（勿放宽）：
 *
 * 1. **只存一个月、只存 400 条**。不走 IndexedDB（避免 schema 迁移风险），
 *    localStorage 配额有限（通常 5MB），账单页只需要「当前关注月」能看即可。
 *    超出 400 条按「日期倒序 + 同日 id 倒序」裁掉较旧的，保住最近的数据。
 * 2. **白名单裁剪字段**。行渲染只需要这些；`created_at` / `tags_updated_at` /
 *    `can_edit` 一个字节都不写，白占配额。
 * 3. **缓存层绝不抛错**。任何异常（隐私模式、配额耗尽、脏 JSON、脏行）
 *    都降级成 null / 静默失败——缓存坏了顶多回到「加载失败」，不能让账单页崩。
 *
 * 脏数据策略：**整份作废，逐行丢弃**。外层结构（month / savedAt / txns 数组）
 * 不合法 → 整份作废并清键；单行不合法 → 只丢那一行，其余照用；行非空但全被
 * 丢光 → 返回 null 并清键，避免脏数据反复占配额。
 * 例外：`txns: []` 本身是合法缓存（该月确实没有交易），必须原样返回，
 * 不能和「脏数据」混为一谈——否则离线冷启会把「本月无交易」误报成「加载失败」。
 */
import type { PostingView, TransactionView, TxnFlag } from '@/api/types'
import {
  keysWithPrefix,
  readString,
  removeKey,
  removeKeysWithPrefix,
  writeString,
} from '@/core/storage'

/** 缓存有效期：7 天，与 `SESSION_SNAPSHOT_TTL_MS` 同口径（过期即视为不可用）。 */
export const TXN_WINDOW_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** 单月最多缓存多少行（按日期倒序 + 同日 id 倒序保留最近的）。 */
export const MAX_CACHED_ROWS = 400

/**
 * 最多为几个账本保留窗口缓存（按 `savedAt` 最近优先）。
 *
 * 键集合 `fambean.txn_window.{ledgerId}` **只增不减**（清除只有登出 / quarantine /
 * 空月 authoritative 三处），长期使用多账本的账号会把它堆到 N 倍。真正的危害不是
 * 窗口缓存自己写失败（静默 catch），而是**配额被它吃满后 `fambean.record_draft.*`
 * 的草稿写入也静默失败**——用户离线记一笔、切走、回来发现草稿没了。
 * 这是跨特性降级，所以写入后就地回收，只留最近 3 个账本。
 */
export const MAX_CACHED_LEDGERS = 3

/** 键前缀；按账本隔离，切账本互不污染。 */
const KEY_PREFIX = 'fambean.txn_window.'

/** 月份前缀形状：`YYYY-MM`。 */
const MONTH_RE = /^\d{4}-\d{2}$/
/** 日期形状：`YYYY-MM-DD`。 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 缓存载荷（写入时已裁剪为白名单字段）。 */
export interface TxnWindowCache {
  /** `YYYY-MM`：这一份缓存属于哪个月。 */
  month: string
  /** 已裁剪白名单字段的交易行。 */
  txns: TransactionView[]
  /** 写入时刻（ms），用于 TTL 判定。 */
  savedAt: number
}

/** 账本 → 缓存键（导出以便测试与运维排查）。 */
export function txnWindowKey(ledgerId: number): string {
  return `${KEY_PREFIX}${ledgerId}`
}

/** 宽松对象判定（排除 null / 数组）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 非空字符串判定。 */
function isText(value: unknown): value is string {
  return typeof value === 'string'
}

/** 有限数字判定。 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 单条分录白名单裁剪（`account_id` / `account` / `commodity` / `amount`）。
 * 任一项不合法即判该分录脏 → 返回 null。
 */
function sanitizePosting(raw: unknown): PostingView | null {
  if (!isRecord(raw)) {
    return null
  }
  if (!isFiniteNumber(raw['account_id']) || !isText(raw['account'])) {
    return null
  }
  if (!isText(raw['commodity']) || !isText(raw['amount'])) {
    return null
  }
  return {
    account_id: raw['account_id'],
    account: raw['account'],
    commodity: raw['commodity'],
    amount: raw['amount'],
  }
}

/** 标签数组白名单：只留字符串项（顺序保留），非数组视为空。 */
function sanitizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const out: string[] = []
  for (const item of raw) {
    if (isText(item)) {
      out.push(item)
    }
  }
  return out
}

/**
 * 单行白名单裁剪。脏行返回 null（由调用方逐条丢弃，不连坐整份缓存）。
 *
 * 只产出渲染需要的字段：`id` / `uuid` / `date` / `flag` / `description` /
 * `created_by_name` / `tags` / `reversed_by` / `reversal_of` / `postings`。
 */
function sanitizeRow(raw: unknown): TransactionView | null {
  if (!isRecord(raw)) {
    return null
  }
  if (!isFiniteNumber(raw['id']) || !isText(raw['uuid'])) {
    return null
  }
  const date = raw['date']
  if (!isText(date) || !DATE_RE.test(date)) {
    return null
  }
  const rawPostings = raw['postings']
  if (!Array.isArray(rawPostings)) {
    return null
  }
  const postings: PostingView[] = []
  for (const item of rawPostings) {
    const posting = sanitizePosting(item)
    if (posting === null) {
      return null
    }
    postings.push(posting)
  }
  const flag: TxnFlag = raw['flag'] === '!' ? '!' : '*'
  const row: TransactionView = {
    id: raw['id'],
    uuid: raw['uuid'],
    date,
    flag,
    description: isText(raw['description']) ? raw['description'] : '',
    created_by_name: isText(raw['created_by_name']) ? raw['created_by_name'] : '',
    tags: sanitizeTags(raw['tags']),
    postings,
  }
  const reversedBy = raw['reversed_by']
  if (isText(reversedBy) && reversedBy !== '') {
    row.reversed_by = reversedBy
  }
  const reversalOf = raw['reversal_of']
  if (isText(reversalOf) && reversalOf !== '') {
    row.reversal_of = reversalOf
  }
  return row
}

/** 倒序比较：日期新的在前；同日期 id 大的在前（与服务端倒序口径一致）。 */
function compareNewestFirst(left: TransactionView, right: TransactionView): number {
  if (left.date !== right.date) {
    return left.date < right.date ? 1 : -1
  }
  return right.id - left.id
}

/**
 * 写入「某账本某月」的窗口缓存（覆盖写）。
 *
 * - `month` 形状不合法、`ledgerId` 非有限数字 → 静默 noop；
 * - 超过 `MAX_CACHED_ROWS` 时按日期 / id 倒序保留最近的行；
 * - 任何异常静默（配额耗尽等）。
 */
export function writeTxnWindowCache(
  ledgerId: number,
  month: string,
  rows: TransactionView[],
): void {
  try {
    if (!isFiniteNumber(ledgerId) || !MONTH_RE.test(month)) {
      return
    }
    const source = Array.isArray(rows) ? rows : []
    const cleaned: TransactionView[] = []
    for (const row of source) {
      const safe = sanitizeRow(row)
      if (safe !== null) {
        cleaned.push(safe)
      }
    }
    cleaned.sort(compareNewestFirst)
    const payload: TxnWindowCache = {
      month,
      txns: cleaned.slice(0, MAX_CACHED_ROWS),
      savedAt: Date.now(),
    }
    writeString(txnWindowKey(ledgerId), JSON.stringify(payload))
    // 写成功后就地回收（同一个 try 内，失败静默）：过期键清掉、只留最近 N 个账本。
    // 把刚写的键护住：同一毫秒内多次写入时 `savedAt` 会打平，不护的话有可能
    // 把**刚写好的这份**当「最旧」删掉（离线兜底数据源就这么没了）。
    pruneTxnWindowCaches(txnWindowKey(ledgerId))
  } catch {
    // 缓存层失败绝不影响页面主流程。
  }
}

/**
 * 惰性回收：清过期键 + 只保留最近 `MAX_CACHED_LEDGERS` 个账本的键。
 *
 * 由 `writeTxnWindowCache` 在**写入成功之后**调用（不是定时器：PWA 里没有可靠的
 * 后台时机，跟着写入顺带回收最简单）。解析不了 `savedAt` 的键直接删——脏数据留着
 * 只会继续占配额。
 *
 * @param protectKey 本次刚写入的键，恒保留（`savedAt` 打平时避免误删自己）。
 *
 * **不要**用「写 `txns: []`」来表达回收，也不要在遍历中删除（索引会前移漏键）。
 */
export function pruneTxnWindowCaches(protectKey?: string): void {
  try {
    const keys = keysWithPrefix(KEY_PREFIX)
    if (keys.length === 0) {
      return
    }
    const now = Date.now()
    const alive: Array<{ key: string; savedAt: number; protected: boolean }> = []
    for (const key of keys) {
      const raw = readString(key)
      if (raw === null || raw === '') {
        removeKey(key)
        continue
      }
      let savedAt = Number.NaN
      try {
        const parsed: unknown = JSON.parse(raw)
        // 只读 savedAt / month 做存活判定，不重建成完整对象（省 CPU）。
        if (isRecord(parsed) && isText(parsed['month']) && isFiniteNumber(parsed['savedAt'])) {
          savedAt = parsed['savedAt']
        }
      } catch {
        savedAt = Number.NaN
      }
      if (!Number.isFinite(savedAt)) {
        removeKey(key)
        continue
      }
      if (now - savedAt > TXN_WINDOW_TTL_MS) {
        removeKey(key)
        continue
      }
      alive.push({ key, savedAt, protected: key === protectKey })
    }
    if (alive.length <= MAX_CACHED_LEDGERS) {
      return
    }
    // 受保护的键排最前，其余按 savedAt 倒序（最近写入的优先保留）。
    alive.sort((left, right) => {
      if (left.protected !== right.protected) {
        return left.protected ? -1 : 1
      }
      return right.savedAt - left.savedAt
    })
    for (const item of alive.slice(MAX_CACHED_LEDGERS)) {
      removeKey(item.key)
    }
  } catch {
    // 静默：回收失败不影响主流程。
  }
}

/** 清除某账本的窗口缓存。 */
export function clearTxnWindowCache(ledgerId: number): void {
  try {
    if (!isFiniteNumber(ledgerId)) {
      return
    }
    removeKey(txnWindowKey(ledgerId))
  } catch {
    // 静默。
  }
}

/**
 * 清掉**所有账本**的窗口缓存（登出用：登出即无痕，不按账本逐个清）。
 *
 * 为什么必须清：缓存里是交易**明文**（日期 / 备注 / 金额 / 账户名）。
 * 家庭共享设备上换个用户登录时，任何人都能用 DevTools 读到上一个用户的账单。
 * 按前缀一次清干净，比逐个 `clearTxnWindowCache(ledgerId)` 更稳（后者要求
 * 登出时还知道所有账本 id，而那时 `ledgers` 已被清空）。
 */
export function clearAllTxnWindowCaches(): void {
  try {
    removeKeysWithPrefix(KEY_PREFIX)
  } catch {
    // 静默：清缓存失败不能阻塞登出。
  }
}

/**
 * 读取某账本的窗口缓存。
 *
 * 返回 null 的三种情形：没有缓存 / 结构不合法 / 已过期 / 脏行丢完为空。
 * 后两种顺手清键，避免脏数据反复占配额。**永不抛错**。
 */
export function readTxnWindowCache(ledgerId: number): TxnWindowCache | null {
  try {
    if (!isFiniteNumber(ledgerId)) {
      return null
    }
    const raw = readString(txnWindowKey(ledgerId))
    if (raw === null || raw === '') {
      return null
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      clearTxnWindowCache(ledgerId)
      return null
    }
    if (!isRecord(parsed)) {
      clearTxnWindowCache(ledgerId)
      return null
    }
    const month = parsed['month']
    const savedAt = parsed['savedAt']
    const rawRows = parsed['txns']
    if (!isText(month) || !MONTH_RE.test(month) || !isFiniteNumber(savedAt) || !Array.isArray(rawRows)) {
      clearTxnWindowCache(ledgerId)
      return null
    }
    // TTL：只拒绝「过旧」。savedAt 在未来（设备时钟回拨 / 校准）按可用处理，
    // 否则一次时钟跳变就会让离线兜底彻底失效。
    if (Date.now() - savedAt > TXN_WINDOW_TTL_MS) {
      clearTxnWindowCache(ledgerId)
      return null
    }
    const txns: TransactionView[] = []
    for (const item of rawRows) {
      const row = sanitizeRow(item)
      if (row !== null) {
        txns.push(row)
      }
    }
    // 「脏行丢完」才作废并清键；`rawRows` 本来就是空数组是合法状态
    // （该月确实没有交易），必须原样返回 —— 否则离线冷启会把「本月无交易」
    // 误报成「加载失败」，用户以为数据丢了。
    if (txns.length === 0 && rawRows.length > 0) {
      clearTxnWindowCache(ledgerId)
      return null
    }
    txns.sort(compareNewestFirst)
    return { month, txns, savedAt }
  } catch {
    return null
  }
}
