// @vitest-environment jsdom
/**
 * 库世代重置（quarantine）必须一并作废 localStorage 窗口缓存（P0-3 / B 修复 2）。
 *
 * 背景：`quarantineAndReset` 意味着「服务端账本被还原」——本地 IndexedDB 已清空 /
 * 重建，而 `fambean.txn_window.{ledgerId}` 里那份是**重置前**的快照。若不清掉，
 * 离线冷启会把还原前的旧账（服务端已不存在）当成「上次同步的当月数据」回填，
 * 用户会误以为数据没丢、甚至重复记账。
 *
 * 两个实现都要覆盖：生产用 IndexedDB，单测 / 无 IDB 环境走内存实现。
 */
import 'fake-indexeddb/auto'

import { beforeEach, describe, expect, it } from 'vitest'

import { readTxnWindowCache, txnWindowKey, writeTxnWindowCache } from '@/core/txnWindowCache'
import type { TransactionView } from '@/api/types'
import { IdbSyncStore } from './idbStore'
import { MemorySyncStore, type SyncStore } from './localStore'

const LEDGER_A = 7
const LEDGER_B = 8

function makeTxn(uuid: string, date: string): TransactionView {
  return {
    id: 1,
    uuid,
    date,
    flag: '*',
    description: '还原前的旧账',
    created_by_name: '阿文',
    postings: [{ account_id: 1, account: 'Assets:Bank', commodity: 'CNY', amount: '-88.00' }],
  }
}

/** 两个账本都写一份缓存，跑一遍 quarantine，断言只清被重置的那个账本。 */
async function assertQuarantineClearsCache(store: SyncStore): Promise<void> {
  writeTxnWindowCache(LEDGER_A, '2026-03', [makeTxn('txn-a', '2026-03-05')])
  writeTxnWindowCache(LEDGER_B, '2026-03', [makeTxn('txn-b', '2026-03-06')])
  expect(readTxnWindowCache(LEDGER_A)).not.toBeNull()
  expect(readTxnWindowCache(LEDGER_B)).not.toBeNull()

  await store.quarantineAndReset(LEDGER_A, 'brand-new-instance')

  // 被重置的账本：缓存作废（否则离线冷启会回填还原前的旧账）。
  expect(readTxnWindowCache(LEDGER_A)).toBeNull()
  expect(localStorage.getItem(txnWindowKey(LEDGER_A))).toBeNull()
  // 另一个账本没被重置 → 缓存必须留着（不能顺带清掉别人的数据）。
  expect(readTxnWindowCache(LEDGER_B)?.txns.map((row) => row.uuid)).toEqual(['txn-b'])
}

beforeEach(() => {
  localStorage.clear()
})

describe('quarantineAndReset 一并作废窗口缓存', () => {
  it('内存实现（MemorySyncStore）：清被重置账本的缓存，保留其他账本', async () => {
    await assertQuarantineClearsCache(new MemorySyncStore())
  })

  it('IndexedDB 实现（IdbSyncStore）：清被重置账本的缓存，保留其他账本', async () => {
    const store = await IdbSyncStore.open()
    await assertQuarantineClearsCache(store)
  })
})
