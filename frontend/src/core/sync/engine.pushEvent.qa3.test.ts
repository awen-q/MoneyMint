/**
 * QA3 独立复核（M1）：**push 成功后必须补一次 DataChangeEvent**。
 *
 * 为什么这条是 P1：账单页的「待同步」行来自本地待推队列，服务端版本来自
 * `ledgerData` 快照。push 成功时队列被清空（行立刻消失），而 `applyPushOutcome`
 * 把本地水位推到了「push 之后」的 checkpoint —— 紧接着的第二轮 pull 永远拉不到
 * 自己这一笔，两轮 `changed` 都是 false。若事件条件是「两轮 pull 有变化」，
 * 这一笔就**没有任何事件**去驱动快照重拉：行当场蒸发，直到下一次 markDirty。
 *
 * 本文件**不复用**实现者 `engine.dataChange.test.ts` 的脚手架，独立构造四组对照：
 * 1. push 成功 1 条 + 两轮 pull 空 → 恰好 1 条事件（且队列确实清空，前提成立）；
 * 2. 对照 A：无 pending（push 0 条）+ 两轮 pull 空 → **0 条**（`success > 0` 不能把
 *    60s 空心跳也放开，否则每分钟全设备重拉）；
 * 3. 对照 B：有 pending 但服务端判死信（success 仍 0）+ 两轮 pull 空 → **0 条**
 *    （死信行走 pendingCount 通道消失，不该假装「服务端有了新版本」）；
 * 4. 聚合：首轮 pull 有变化 + push 成功 → 仍**恰好 1 条**（不能因为多了 success
 *    就吐两条）。
 */
import { describe, expect, it } from 'vitest'

import { SyncEngine, type DataChangeEvent, type SyncApiClient } from './engine'
import { MemorySyncStore } from './localStore'
import type { SyncChange, SyncPullResponse, SyncPushResponse } from '@/api/types'

const LID = 11
const INSTANCE = 'instance-qa3'

/** 一条服务端变更（首轮 pull 用）。 */
function pullChange(seq: number): SyncChange {
  return {
    seq,
    entity_type: 'transaction',
    op: 'update',
    entity: { uuid: `srv-txn-${seq}`, date: '2026-11-21', postings: [] },
  }
}

function pullResp(changes: SyncChange[], checkpoint: number): SyncPullResponse {
  return { instance_id: INSTANCE, checkpoint, changes }
}

/** push 接受 1 条的响应（`server_uuid === uuid` → removed，success +1）。 */
function acceptedOne(checkpoint = 1): SyncPushResponse {
  return {
    instance_id: INSTANCE,
    checkpoint,
    accepted: 1,
    results: [
      {
        index: 0,
        entity_type: 'transaction',
        uuid: 'loc-txn-1',
        status: 'ok',
        accepted: true,
        server_uuid: 'loc-txn-1',
      },
    ],
  }
}

/** push 判死信的响应（`account_closed` ∈ DEAD_CODES → dead，success 不增）。 */
function deadOne(checkpoint = 1): SyncPushResponse {
  return {
    instance_id: INSTANCE,
    checkpoint,
    accepted: 0,
    results: [
      {
        index: 0,
        entity_type: 'transaction',
        uuid: 'loc-txn-1',
        status: 'rejected',
        accepted: false,
        code: 'account_closed',
        error: '账户已关闭',
      },
    ],
  }
}

/** 往队列里塞一条待推交易。 */
async function enqueue(store: MemorySyncStore): Promise<void> {
  await store.recordEntry(LID, {
    txn: {
      uuid: 'loc-txn-1',
      date: '2026-11-21',
      flag: '*',
      description: '离线记的一笔',
      tags: [],
      postings: [],
    },
    pending: {
      entity_type: 'transaction',
      key: 'loc-txn-1',
      entity: { uuid: 'loc-txn-1' },
    },
  })
}

function collect(engine: SyncEngine): DataChangeEvent[] {
  const events: DataChangeEvent[] = []
  engine.subscribeDataChange((event) => events.push(event))
  return events
}

describe('M1：push 成功补发事件', () => {
  it('两轮 pull 都空 + push 成功 1 条 → 恰好 1 条 pull-changes 事件', async () => {
    const store = new MemorySyncStore()
    const api: SyncApiClient = {
      async pull(): Promise<SyncPullResponse> {
        // 水位已被 applyPushOutcome 推到 push 之后：两轮都拉不到自己这笔。
        return pullResp([], 0)
      },
      async push(): Promise<SyncPushResponse> {
        return acceptedOne()
      },
    }
    const engine = new SyncEngine(store, api, () => LID)
    const events = collect(engine)

    await enqueue(store)
    // 前提：推之前队列里有 1 条（账单页会渲染成「待同步」行）。
    expect(await store.countPending(LID, 'pending')).toBe(1)

    expect(await engine.sync()).toBe('ok')

    // 前提：推之后队列清空 —— 这就是「那一行先消失」的机制。
    expect(await store.countPending(LID, 'pending')).toBe(0)
    // 修复前：两轮 pull 都空 → 0 条事件 → 行蒸发到下次 markDirty。
    expect(events).toHaveLength(1)
    expect(events[0].reason).toBe('pull-changes')
    expect(events[0].ledgerId).toBe(LID)
  })

  it('对照 A：无 pending（push 0 条）+ 两轮 pull 空 → 0 条事件（空心跳不得放开）', async () => {
    const store = new MemorySyncStore()
    const api: SyncApiClient = {
      async pull(): Promise<SyncPullResponse> {
        return pullResp([], 0)
      },
      async push(): Promise<SyncPushResponse> {
        throw new Error('无 pending 时不应触发 push')
      },
    }
    const engine = new SyncEngine(store, api, () => LID)
    const events = collect(engine)

    expect(await engine.sync()).toBe('ok')
    expect(events).toEqual([])
  })

  it('对照 B：有 pending 但判死信（success 仍 0）+ 两轮 pull 空 → 0 条事件', async () => {
    const store = new MemorySyncStore()
    const api: SyncApiClient = {
      async pull(): Promise<SyncPullResponse> {
        return pullResp([], 0)
      },
      async push(): Promise<SyncPushResponse> {
        return deadOne()
      },
    }
    const engine = new SyncEngine(store, api, () => LID)
    const events = collect(engine)

    await enqueue(store)
    expect(await engine.sync()).toBe('ok')

    // 死信已落地、pending 已空（UI 靠 pendingCount 变化重渲染，不靠 dataChange）。
    expect(await store.countPending(LID, 'pending')).toBe(0)
    expect(await store.countPending(LID, 'dead')).toBe(1)
    expect(events).toEqual([])
  })

  it('聚合：首轮 pull 有变化 + push 成功 → 仍恰好 1 条事件（不因 success 多吐）', async () => {
    const store = new MemorySyncStore()
    let round = 0
    const api: SyncApiClient = {
      async pull(): Promise<SyncPullResponse> {
        round += 1
        return round === 1 ? pullResp([pullChange(1)], 1) : pullResp([], 1)
      },
      async push(): Promise<SyncPushResponse> {
        return acceptedOne()
      },
    }
    const engine = new SyncEngine(store, api, () => LID)
    const events = collect(engine)

    await enqueue(store)
    expect(await engine.sync()).toBe('ok')
    expect(events).toHaveLength(1)
  })

  it('连续两次成功 push → 两条事件，seq 严格递增（订阅方按 seq 去重不会漏）', async () => {
    const store = new MemorySyncStore()
    const api: SyncApiClient = {
      async pull(): Promise<SyncPullResponse> {
        return pullResp([], 0)
      },
      async push(): Promise<SyncPushResponse> {
        return acceptedOne()
      },
    }
    const engine = new SyncEngine(store, api, () => LID)
    const events = collect(engine)

    await enqueue(store)
    await engine.sync()
    await store.recordEntry(LID, {
      txn: {
        uuid: 'loc-txn-2',
        date: '2026-11-22',
        flag: '*',
        description: '第二笔',
        tags: [],
        postings: [],
      },
      pending: {
        entity_type: 'transaction',
        key: 'loc-txn-2',
        entity: { uuid: 'loc-txn-2' },
      },
    })
    await engine.sync()

    expect(events).toHaveLength(2)
    expect(events[1].seq).toBeGreaterThan(events[0].seq)
  })
})
