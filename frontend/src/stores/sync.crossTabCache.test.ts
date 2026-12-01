// @vitest-environment jsdom
/**
 * 跨 tab 的 quarantine 必须作废本 tab 的窗口缓存（P2-3）。
 *
 * 场景：A tab 做了「账本还原 / 库世代重置」（`reason: 'generation-reset'`），
 * 通过 storage 事件广播到 B tab。B tab 的 `fambean.txn_window.{ledgerId}` 里仍是
 * **还原前**的快照，若不清，B tab 离线冷启会把还原前的旧账当成「上次同步的当月数据」
 * 回填 —— 与 `engine.subscribeDataChange` 那条同源，只是触发路径是跨 tab。
 *
 * 订阅在 `stores/sync.ts` 的模块作用域注册，因此 `import '@/stores/sync'` 本身
 * 就是被测行为的一部分（模块级副作用）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DATA_CHANGE_KEY } from '@/core/sync/dataChangeChannel'
import type { TransactionView } from '@/api/types'
import { readTxnWindowCache, txnWindowKey, writeTxnWindowCache } from '@/core/txnWindowCache'

const h = vi.hoisted(() => ({ ledgerId: 7 as number | null }))

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return {
    ...actual,
    // 本 tab「当前账本」由用例控制；其余导出保持真实（避免连带 mock 面扩大）。
    getLedgerId: (): number | null => h.ledgerId,
  }
})

// 模块级副作用：注册跨 tab 订阅。
import '@/stores/sync'

function makeTxn(uuid: string): TransactionView {
  return {
    id: 1,
    uuid,
    date: '2026-03-05',
    flag: '*',
    description: '还原前的旧账',
    created_by_name: '阿文',
    postings: [{ account_id: 1, account: 'Assets:Bank', commodity: 'CNY', amount: '-88.00' }],
  }
}

/** 模拟「另一个 tab」广播一次变更（storage 事件天然不带源 tab）。 */
function broadcast(payload: {
  ledgerId: number
  reason: string
  tabId: string
  seq?: number
}): void {
  const evt = {
    ledgerId: payload.ledgerId,
    seq: payload.seq ?? 1,
    reason: payload.reason,
    tabId: payload.tabId,
    at: Date.now(),
  }
  window.dispatchEvent(
    new StorageEvent('storage', { key: DATA_CHANGE_KEY, newValue: JSON.stringify(evt) }),
  )
}

beforeEach(() => {
  localStorage.clear()
  h.ledgerId = 7
})

describe('跨 tab quarantine：作废窗口缓存', () => {
  it('generation-reset → 该账本的窗口缓存被清', () => {
    writeTxnWindowCache(7, '2026-03', [makeTxn('txn-7')])
    expect(readTxnWindowCache(7)).not.toBeNull()

    broadcast({ ledgerId: 7, reason: 'generation-reset', tabId: 'other-tab-a' })

    expect(readTxnWindowCache(7)).toBeNull()
    expect(localStorage.getItem(txnWindowKey(7))).toBeNull()
  })

  it('重置的不是当前账本 → 那份键同样要被清', () => {
    h.ledgerId = 7
    writeTxnWindowCache(7, '2026-03', [makeTxn('txn-7')])
    writeTxnWindowCache(9, '2026-03', [makeTxn('txn-9')])

    broadcast({ ledgerId: 9, reason: 'generation-reset', tabId: 'other-tab-b' })

    // 9 号被重置 → 清；7 号没被重置 → 留着。
    expect(readTxnWindowCache(9)).toBeNull()
    expect(readTxnWindowCache(7)).not.toBeNull()
  })

  it('对照：pull-changes 不动缓存（不得写成无差别清）', () => {
    writeTxnWindowCache(7, '2026-03', [makeTxn('txn-7')])

    broadcast({ ledgerId: 7, reason: 'pull-changes', tabId: 'other-tab-c' })

    expect(readTxnWindowCache(7)?.txns.map((row) => row.uuid)).toEqual(['txn-7'])
  })
})
