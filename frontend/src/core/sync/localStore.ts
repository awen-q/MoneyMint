/**
 * LocalStore —— 离线真相源（批 5，§6.6）
 *
 * 旧版 `local_store.dart`（370 行，sembast_web）的 TypeScript 重写：
 * 五张表（accounts / txns / pending / meta / uuid_map），实体按账本命名空间
 * `key = `${ledgerId}:${uuid}`` 隔离（多账本不串库）。
 *
 * §6.6.1 #2 三原子操作（各自单个 readwrite 事务，跨多 store，崩溃只能落在
 * 事务外、重放幂等）：
 *   - recordEntry      本地写入 + 入队（记一笔不再分三次独立写）
 *   - applyPushResults push 结果落地：uuid_map 落库 + 删 pending + 改引用 + 推水位
 *     （uuid_map 与删 pending 同事务——§6.6.1 #3 崩溃回放的前提）
 *   - applyPullChanges pull 变更应用 + 推水位（同事务）
 *
 * P0 补充：pending 行带 `ledger_id`，所有账本作用域读写都严格按归属过滤；
 * `applyPushOutcome` 把 push 结果的四类处置（删除 / 合并 / 死信 / 重试）
 * 合并进同一个事务；`markDead` 按条目保存各自的 code/error。
 *
 * 双实现：IndexedDB（生产，`typeof indexedDB !== 'undefined'`）与内存
 * （jsdom 单测 / 无 IndexedDB 环境降级）。两者行为由同一组测试约束。
 */
import { describePendingChange } from './models'
import type {
  LocalAccount,
  LocalTxn,
  PendingChange,
  PendingEntry,
  TagEventBatch,
} from './models'
import type { SyncChange } from '@/api/types'
import { replayTagEvents } from '@/core/tagEvents/merge'
import { notifyMergeSuccess } from '@/core/tagEvents/notice'
// 库世代重置要一并作废 localStorage 里的窗口缓存（P0-3 / B）。
import { clearTxnWindowCache } from '@/core/txnWindowCache'

export const PENDING_BACKOFF_BASE_MS = 30_000
export const PENDING_BACKOFF_MAX_MS = 60 * 60_000

/** 计算退避：指数 30s、60s、120s…封顶 1h（§6.6.1 #1 网络与 5xx）。 */
export function backoffMs(attempts: number): number {
  const ms = PENDING_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1)
  return Math.min(ms, PENDING_BACKOFF_MAX_MS)
}

/**
 * 账本归属判定（P0）：只有显式写入的 `ledger_id === ledgerId` 才算归属。
 *
 * 兼容口径：升级前落库、没有 `ledger_id` 的旧行视为「未知归属」——
 * 它们既不会被任何账本读出，也不会被删除 / 改状态 / 重试（不静默丢数据），
 * 保留在原 store 中等人工迁移；新写入的行一律带归属。
 */
export function ownsPendingRow<T extends { ledger_id?: number }>(
  row: T | undefined | null,
  ledgerId: number,
): row is T {
  return row !== undefined && row !== null && row.ledger_id === ledgerId
}

export interface RecordEntryInput {
  account?: LocalAccount
  txn?: LocalTxn
  pending: PendingChange
}

export interface ApplyPushResultsInput {
  /** 自然键合并：本地 uuid → 服务端 uuid。 */
  uuidMap: Record<string, string>
  /** push 成功、可移除的 pending id。 */
  removedIds: number[]
  /** 需重写实体引用的 pending（合并后修正 postings）。 */
  updates: Array<{ id: number; change: PendingChange }>
  /** 服务端 checkpoint（水位单调推进，空值/回退由引擎判断后传入）。 */
  checkpoint: number
}

/** 单条死信：code/error 必须逐条保存，不能共享同一组变量（P0 修复）。 */
export interface DeadOutcome {
  id: number
  code: string
  error: string
}

/** 单条重试：attempts / 下次重试时间 / 失败码也逐条保存。 */
export interface RetryOutcome {
  id: number
  attempts: number
  nextRetryAt: number
  code: string
  error: string
}

/** push 结果一次性落地的完整输入（四路处置同事务，P0 修复）。 */
export interface ApplyPushOutcomeInput extends ApplyPushResultsInput {
  dead: DeadOutcome[]
  retries: RetryOutcome[]
}

export interface SyncStore {
  /** 是否为持久实现（IndexedDB）；内存实现用于测试。 */
  readonly persistent: boolean

  getAllAccounts(ledgerId: number): Promise<LocalAccount[]>
  getAllTxns(ledgerId: number): Promise<LocalTxn[]>
  getAccount(ledgerId: number, uuid: string): Promise<LocalAccount | null>

  getClientId(): Promise<string>
  getLastSeq(ledgerId: number): Promise<number>
  getInstanceId(ledgerId: number): Promise<string | null>
  setInstanceId(ledgerId: number, id: string): Promise<void>

  recordEntry(ledgerId: number, input: RecordEntryInput): Promise<number>
  applyPushResults(ledgerId: number, input: ApplyPushResultsInput): Promise<void>
  /** 引擎主路径：四类处置合并为单事务，重复应用同批结果无副作用。 */
  applyPushOutcome(ledgerId: number, input: ApplyPushOutcomeInput): Promise<void>
  applyPullChanges(ledgerId: number, changes: SyncChange[], checkpoint: number): Promise<void>

  getPending(ledgerId: number, state?: 'pending' | 'dead'): Promise<PendingEntry[]>
  countPending(ledgerId: number, state?: 'pending' | 'dead'): Promise<number>
  markDead(ledgerId: number, items: DeadOutcome[]): Promise<void>
  scheduleRetry(
    ledgerId: number,
    id: number,
    attempts: number,
    nextRetryAt: number,
    code: string,
    error: string,
  ): Promise<void>
  reviveDead(ledgerId: number, ids: number[]): Promise<void>
  /**
   * 立即重试（P1）：单事务把指定 pending 项 next_retry_at 归零，保留 attempts；
   * 同时清掉逐条错误，使其回到「正常排队」。幂等，严格按账本 + state 守卫。
   */
  retryNow(ledgerId: number, ids: number[]): Promise<void>
  discardPending(ledgerId: number, ids: number[]): Promise<void>

  /**
   * 库世代不匹配（restore 发生）：清该账本实体与水位 → 全量重拉前的落点；
   * pending **转隔离区（state=dead，code=instance_rotated）不静默删**（§6.6.1 #5）。
   */
  quarantineAndReset(ledgerId: number, newInstanceId: string): Promise<void>

  /**
   * 标签离线事件（P1）：独立 store，与 `pending` 物理隔离。
   * 任何代码路径都不得把 TagEvent 塞进 PendingChange / sync/push。
   */
  getTagBatch(ledgerId: number, uuid: string): Promise<TagEventBatch | null>
  putTagBatch(ledgerId: number, batch: TagEventBatch): Promise<void>
  allTagBatchUuids(ledgerId: number): Promise<string[]>
  deleteTagBatch(ledgerId: number, uuid: string): Promise<void>
  /** meta `tagOpSeq.<ledger>` 原子 +1，生成固定 client_op_id 的本地批次号。 */
  nextTagOpSeq(ledgerId: number): Promise<number>

  /** uuid_map 回放：返回待重映射表（§6.6.1 #3，push 前与启动时调用）。 */
  getUuidMap(ledgerId: number): Promise<Record<string, string>>

  /**
   * 多标签页租约（§6.6.1 #4）：单记录 CAS。Safari 14.1 无 navigator.locks /
   * BroadcastChannel，用 IndexedDB 单记录比较写入；非 leader 只读本地。
   */
  tryAcquireLease(holder: string, now: number, ttlMs: number): Promise<boolean>
  releaseLease(holder: string): Promise<void>
}

// ---------------------------------------------------------------------------
// 内存实现（测试 / 无 IndexedDB 环境）
// ---------------------------------------------------------------------------

export class MemorySyncStore implements SyncStore {
  readonly persistent = false
  private accounts = new Map<string, LocalAccount>()
  private txns = new Map<string, LocalTxn>()
  private pendings = new Map<number, PendingEntry>()
  /** P1：标签意图独立命名空间，绝不进 pendings。 */
  private tagBatches = new Map<string, TagEventBatch>()
  private meta = new Map<string, unknown>()
  private uuidMaps = new Map<string, Record<string, string>>()
  private nextId = 1
  private clientId: string | null = null
  private lease: { holder: string; expiresAt: number } | null = null

  private k(ledgerId: number, uuid: string): string {
    return `${ledgerId}:${uuid}`
  }

  async getAllAccounts(ledgerId: number): Promise<LocalAccount[]> {
    const prefix = `${ledgerId}:`
    const out: LocalAccount[] = []
    for (const [key, value] of this.accounts) {
      if (key.startsWith(prefix)) out.push(value)
    }
    return out
  }

  async getAllTxns(ledgerId: number): Promise<LocalTxn[]> {
    const prefix = `${ledgerId}:`
    const out: LocalTxn[] = []
    for (const [key, value] of this.txns) {
      if (key.startsWith(prefix)) out.push(value)
    }
    return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  }

  async getAccount(ledgerId: number, uuid: string): Promise<LocalAccount | null> {
    return this.accounts.get(this.k(ledgerId, uuid)) ?? null
  }

  async getClientId(): Promise<string> {
    if (this.clientId === null) {
      this.clientId = `web-${Date.now()}`
    }
    return this.clientId
  }

  async getLastSeq(ledgerId: number): Promise<number> {
    const v = this.meta.get(`seq.${ledgerId}`)
    return typeof v === 'number' ? v : 0
  }

  async getInstanceId(ledgerId: number): Promise<string | null> {
    const v = this.meta.get(`instance.${ledgerId}`)
    return typeof v === 'string' ? v : null
  }

  async setInstanceId(ledgerId: number, id: string): Promise<void> {
    this.meta.set(`instance.${ledgerId}`, id)
  }

  async recordEntry(ledgerId: number, input: RecordEntryInput): Promise<number> {
    if (input.account !== undefined) {
      this.accounts.set(this.k(ledgerId, input.account.uuid), input.account)
    }
    if (input.txn !== undefined) {
      this.txns.set(this.k(ledgerId, input.txn.uuid), input.txn)
    }
    const id = this.nextId
    this.nextId += 1
    const now = Date.now()
    this.pendings.set(id, {
      id,
      ledger_id: ledgerId,
      state: 'pending',
      attempts: 0,
      next_retry_at: 0,
      created_at: now,
      state_changed_at: now,
      ...describePendingChange(input.pending),
      change: input.pending,
    })
    return id
  }

  /** 兼容公开 API：不带死信/重试输入，等价于空处置的 applyPushOutcome。 */
  async applyPushResults(ledgerId: number, input: ApplyPushResultsInput): Promise<void> {
    await this.applyPushOutcome(ledgerId, { ...input, dead: [], retries: [] })
  }

  async applyPushOutcome(ledgerId: number, input: ApplyPushOutcomeInput): Promise<void> {
    const map = this.uuidMaps.get(String(ledgerId)) ?? {}
    for (const [localUuid, serverUuid] of Object.entries(input.uuidMap)) {
      map[localUuid] = serverUuid
      // 实体重映射：账户 key 换成 server uuid，交易 postings 引用改写。
      const acc = this.accounts.get(this.k(ledgerId, localUuid))
      if (acc !== undefined) {
        this.accounts.delete(this.k(ledgerId, localUuid))
        this.accounts.set(this.k(ledgerId, serverUuid), { ...acc, uuid: serverUuid })
      }
      for (const [key, txn] of this.txns) {
        if (!key.startsWith(`${ledgerId}:`)) continue
        if (!txn.postings.some((p) => p.account_uuid === localUuid)) continue
        this.txns.set(key, {
          ...txn,
          postings: txn.postings.map((p) =>
            p.account_uuid === localUuid ? { ...p, account_uuid: serverUuid } : p,
          ),
        })
      }
    }
    if (Object.keys(map).length > 0) {
      this.uuidMaps.set(String(ledgerId), map)
    }

    // 删除 / 引用改写：严格带账本守卫，绝不跨账本误改。
    const removedSet = new Set(input.removedIds)
    for (const id of removedSet) {
      if (ownsPendingRow(this.pendings.get(id), ledgerId)) this.pendings.delete(id)
    }
    for (const u of input.updates) {
      const cur = this.pendings.get(u.id)
      if (ownsPendingRow(cur, ledgerId)) {
        this.pendings.set(u.id, { ...(cur as PendingEntry), change: u.change })
      }
    }

    // 死信：逐条保存 code/error，且仅对仍为 pending 的同账本行生效（幂等）。
    const changedAt = Date.now()
    for (const item of input.dead) {
      const cur = this.pendings.get(item.id)
      if (ownsPendingRow(cur, ledgerId) && cur.state === 'pending') {
        this.pendings.set(item.id, {
          ...cur,
          state: 'dead',
          last_error_code: item.code,
          last_error: item.error,
          state_changed_at: changedAt,
          last_attempt_at: changedAt,
        })
      }
    }
    // 重试：同样逐条落盘，重复应用同批结果不会二次推进 attempts。
    for (const item of input.retries) {
      const cur = this.pendings.get(item.id)
      if (ownsPendingRow(cur, ledgerId) && cur.state === 'pending') {
        this.pendings.set(item.id, {
          ...cur,
          attempts: item.attempts,
          next_retry_at: item.nextRetryAt,
          last_error_code: item.code,
          last_error: item.error,
          state_changed_at: changedAt,
          last_attempt_at: changedAt,
        })
      }
    }

    const cur = await this.getLastSeq(ledgerId)
    if (input.checkpoint > cur) {
      this.meta.set(`seq.${ledgerId}`, input.checkpoint)
    }
  }

  async applyPullChanges(
    ledgerId: number,
    changes: Array<{ seq: number; entity_type: string; op: string; entity: Record<string, unknown> }>,
    checkpoint: number,
  ): Promise<void> {
    for (const c of changes) {
      const uuid = c.entity['uuid']
      if (typeof uuid !== 'string' || uuid === '') continue
      const rawOp = c.op as string | undefined
      const op: string = rawOp === undefined || rawOp === '' ? 'create' : rawOp
      if (op === 'update' || op === 'create') {
        if (c.entity_type === 'account') {
          const prev = this.accounts.get(this.k(ledgerId, uuid))
          this.accounts.set(this.k(ledgerId, uuid), {
            ...(prev ?? {}),
            ...(c.entity as unknown as LocalAccount),
          })
        } else if (c.entity_type === 'transaction') {
          // P1：先整条覆盖（loadEntity 给全量实体，交易始终 1 行），
          // 再在同一 Map 操作序列里重放该 uuid 的本地标签事件，避免新 tags
          // 静默冲掉离线草稿；冲突只发一次性 role=status 提示。
          const server = c.entity as unknown as LocalTxn
          const batch = await this.getTagBatch(ledgerId, uuid)
          const replay = replayTagEvents(server, batch)
          this.txns.set(this.k(ledgerId, uuid), replay.entity)
          if (replay.batch !== null) {
            this.tagBatches.set(this.k(ledgerId, uuid), replay.batch)
            if (replay.conflictCount > 0) {
              notifyMergeSuccess(`${ledgerId}:${uuid}:${replay.batch.clientOpId}`, replay.conflictCount)
            }
          }
        }
      } else if (op === 'close') {
        const prev = this.accounts.get(this.k(ledgerId, uuid))
        if (prev !== undefined) {
          this.accounts.set(this.k(ledgerId, uuid), {
            ...prev,
            close_date: (c.entity['close_date'] as string | undefined) ?? '',
          })
        }
      } else if (op === 'delete') {
        if (c.entity_type === 'transaction') {
          this.txns.delete(this.k(ledgerId, uuid))
        } else if (c.entity_type === 'account') {
          const prev = this.accounts.get(this.k(ledgerId, uuid))
          if (prev !== undefined) {
            // 账户不再 delete（0.4-A 起按 close 兼容）；本地不存在则忽略。
            this.accounts.set(this.k(ledgerId, uuid), {
              ...prev,
              close_date: (c.entity['close_date'] as string | undefined) ?? '',
            })
          }
        }
      }
    }
    const cur = await this.getLastSeq(ledgerId)
    if (checkpoint > cur) {
      this.meta.set(`seq.${ledgerId}`, checkpoint)
    }
  }

  async getPending(ledgerId: number, state?: 'pending' | 'dead'): Promise<PendingEntry[]> {
    const out: PendingEntry[] = []
    for (const entry of this.pendings.values()) {
      if (!ownsPendingRow(entry, ledgerId)) continue
      if (state === undefined || entry.state === state) out.push(entry)
    }
    return out.sort((a, b) => a.id - b.id)
  }

  async countPending(ledgerId: number, state?: 'pending' | 'dead'): Promise<number> {
    return (await this.getPending(ledgerId, state)).length
  }

  async markDead(ledgerId: number, items: DeadOutcome[]): Promise<void> {
    const changedAt = Date.now()
    for (const item of items) {
      const cur = this.pendings.get(item.id)
      if (ownsPendingRow(cur, ledgerId) && cur.state === 'pending') {
        this.pendings.set(item.id, {
          ...cur,
          state: 'dead',
          last_error_code: item.code,
          last_error: item.error,
          state_changed_at: changedAt,
          last_attempt_at: changedAt,
        })
      }
    }
  }

  async scheduleRetry(
    ledgerId: number,
    id: number,
    attempts: number,
    nextRetryAt: number,
    code: string,
    error: string,
  ): Promise<void> {
    const cur = this.pendings.get(id)
    if (ownsPendingRow(cur, ledgerId) && cur.state === 'pending') {
      const changedAt = Date.now()
      this.pendings.set(id, {
        ...cur,
        attempts,
        next_retry_at: nextRetryAt,
        last_error_code: code,
        last_error: error,
        state_changed_at: changedAt,
        last_attempt_at: changedAt,
      })
    }
  }

  async reviveDead(ledgerId: number, ids: number[]): Promise<void> {
    const changedAt = Date.now()
    for (const id of ids) {
      const cur = this.pendings.get(id)
      if (ownsPendingRow(cur, ledgerId) && cur.state === 'dead') {
        this.pendings.set(id, {
          ...cur,
          state: 'pending',
          attempts: 0,
          next_retry_at: 0,
          last_error: undefined,
          last_error_code: undefined,
          state_changed_at: changedAt,
        })
      }
    }
  }

  async retryNow(ledgerId: number, ids: number[]): Promise<void> {
    const changedAt = Date.now()
    for (const id of new Set(ids)) {
      const cur = this.pendings.get(id)
      if (!ownsPendingRow(cur, ledgerId) || cur.state !== 'pending') continue
      this.pendings.set(id, {
        ...cur,
        next_retry_at: 0,
        last_error: undefined,
        last_error_code: undefined,
        state_changed_at: changedAt,
        // attempts 刻意保留：立即重试不是「重新记账」，失败次数仍是真实观测。
      })
    }
  }

  async discardPending(ledgerId: number, ids: number[]): Promise<void> {
    for (const id of ids) {
      if (ownsPendingRow(this.pendings.get(id), ledgerId)) this.pendings.delete(id)
    }
  }

  async quarantineAndReset(ledgerId: number, newInstanceId: string): Promise<void> {
    const prefix = `${ledgerId}:`
    for (const key of [...this.accounts.keys()]) {
      if (key.startsWith(prefix)) this.accounts.delete(key)
    }
    for (const key of [...this.txns.keys()]) {
      if (key.startsWith(prefix)) this.txns.delete(key)
    }
    const now = Date.now()
    for (const entry of this.pendings.values()) {
      if (ownsPendingRow(entry, ledgerId) && entry.state === 'pending') {
        this.pendings.set(entry.id, {
          ...entry,
          state: 'dead',
          last_error_code: 'instance_rotated',
          last_error: '服务端账本已被还原，本条待同步变更已隔离（同步页可导出后丢弃或重试）',
          state_changed_at: now,
          last_attempt_at: now,
        })
      }
    }
    this.meta.set(`seq.${ledgerId}`, 0)
    this.meta.set(`instance.${ledgerId}`, newInstanceId)
    // D5：库世代重置后离线标签意图挂到被还原的库上无意义，直接清空
    // （与 pending 转 dead 的口径区分：事件是轻量意图，选择清而非隔离）。
    for (const key of [...this.tagBatches.keys()]) {
      if (key.startsWith(prefix)) this.tagBatches.delete(key)
    }
    this.meta.delete(`tagOpSeq.${ledgerId}`)
    // D5+（P0-3 / B）：库世代重置后，localStorage 里的「当月窗口缓存」是**重置前**
    // 的快照，必须一起作废——否则离线冷启会把还原前的旧账（服务端已不存在）当成
    // 「上次同步的当月数据」回填。
    clearTxnWindowCache(ledgerId)
  }

  async getTagBatch(ledgerId: number, uuid: string): Promise<TagEventBatch | null> {
    return this.tagBatches.get(this.k(ledgerId, uuid)) ?? null
  }

  async putTagBatch(ledgerId: number, batch: TagEventBatch): Promise<void> {
    this.tagBatches.set(this.k(ledgerId, batch.uuid), batch)
  }

  async allTagBatchUuids(ledgerId: number): Promise<string[]> {
    const prefix = `${ledgerId}:`
    const out: string[] = []
    for (const [key, batch] of this.tagBatches) {
      if (key.startsWith(prefix)) out.push(batch.uuid)
    }
    return out.sort()
  }

  async deleteTagBatch(ledgerId: number, uuid: string): Promise<void> {
    this.tagBatches.delete(this.k(ledgerId, uuid))
  }

  async nextTagOpSeq(ledgerId: number): Promise<number> {
    const current = this.meta.get(`tagOpSeq.${ledgerId}`)
    const next = (typeof current === 'number' ? current : 0) + 1
    this.meta.set(`tagOpSeq.${ledgerId}`, next)
    return next
  }

  async getUuidMap(ledgerId: number): Promise<Record<string, string>> {
    return this.uuidMaps.get(String(ledgerId)) ?? {}
  }

  async tryAcquireLease(holder: string, now: number, ttlMs: number): Promise<boolean> {
    if (this.lease !== null && this.lease.holder !== holder && this.lease.expiresAt > now) {
      return false
    }
    this.lease = { holder, expiresAt: now + ttlMs }
    return true
  }

  async releaseLease(holder: string): Promise<void> {
    if (this.lease !== null && this.lease.holder === holder) {
      this.lease = null
    }
  }
}
