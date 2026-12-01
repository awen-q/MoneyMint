// @vitest-environment jsdom
/**
 * Round 2 攻击用例（新出现的惰性回收 `pruneTxnWindowCaches` / `MAX_CACHED_LEDGERS=3`）。
 *
 * 这段代码是 Round 1 之后才加的（修我提的「缓存键只增不删 → 配额单调增长」），
 * 所以必须重新攻一遍——**新代码 = 新的失败面**：
 * 1. 写第 4 个账本时是否踢掉最旧的、而不是踢掉刚写的自己；
 * 2. 坏 JSON / 过期键是否被顺手清掉；
 * 3. 未来时间戳（设备时钟跳变）的键会不会**永久霸占** 3 个槽位之一（与 TTL 未来容忍叠加）；
 * 4. 被踢掉的账本离线时是否如实报错（不回填、不串账本）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TransactionView } from '@/api/types'
import {
  MAX_CACHED_LEDGERS,
  TXN_WINDOW_TTL_MS,
  pruneTxnWindowCaches,
  readTxnWindowCache,
  txnWindowKey,
  writeTxnWindowCache,
} from '@/core/txnWindowCache'

function makeTxn(id: number, date: string): TransactionView {
  return {
    id,
    uuid: `txn-${id}`,
    date,
    flag: '*',
    description: `第${id}行`,
    created_by_name: '阿文',
    postings: [{ account_id: 1, account: 'Assets:Bank', commodity: 'CNY', amount: '-1.00' }],
  }
}

function windowKeys(): string[] {
  const out: string[] = []
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i)
    if (key !== null && key.startsWith('fambean.txn_window.')) {
      out.push(key)
    }
  }
  return out.sort()
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('回收：只留最近 N 个账本', () => {
  it('写第 4 个账本 → 最旧的被踢，刚写的仍在（不自杀）', () => {
    vi.useFakeTimers()
    // 每个账本写在不同时刻（真实场景：切账本至少隔一次导航）。
    for (const ledgerId of [7, 8, 9, 10]) {
      vi.setSystemTime(Date.now() + 1000)
      writeTxnWindowCache(ledgerId, '2026-03', [makeTxn(ledgerId, '2026-03-05')])
    }

    expect(MAX_CACHED_LEDGERS).toBe(3)
    // 注意：windowKeys() 是字典序（'.10' 排在 '.8' 前），这里比集合而不是比顺序。
    expect(windowKeys().sort()).toEqual(
      [txnWindowKey(10), txnWindowKey(8), txnWindowKey(9)].sort(),
    )
    // 刚写的那份必须完整可读（受保护键不被 savedAt 打平误删）。
    expect(readTxnWindowCache(10)?.txns.map((row) => row.id)).toEqual([10])
    // 被踢的账本如实「无缓存」，不会读到别人的数据。
    expect(readTxnWindowCache(7)).toBeNull()
  })

  it('坏 JSON / 缺 savedAt 的键在回收时被清掉（脏数据不占配额）', () => {
    localStorage.setItem(txnWindowKey(7), '{not json')
    localStorage.setItem(txnWindowKey(8), JSON.stringify({ month: '2026-03' }))
    writeTxnWindowCache(9, '2026-03', [makeTxn(9, '2026-03-05')])

    // 写入触发的回收已经跑过一轮。
    expect(localStorage.getItem(txnWindowKey(7))).toBeNull()
    expect(localStorage.getItem(txnWindowKey(8))).toBeNull()
    expect(readTxnWindowCache(9)).not.toBeNull()
  })

  it('过期键（>7 天）在回收时被清掉', () => {
    localStorage.setItem(
      txnWindowKey(7),
      JSON.stringify({
        month: '2026-03',
        savedAt: Date.now() - TXN_WINDOW_TTL_MS - 1,
        txns: [],
      }),
    )
    writeTxnWindowCache(8, '2026-03', [makeTxn(8, '2026-03-05')])

    expect(localStorage.getItem(txnWindowKey(7))).toBeNull()
  })

  it('空 storage / 无匹配键：prune 是幂等 noop，不抛', () => {
    expect(() => pruneTxnWindowCaches()).not.toThrow()
    writeTxnWindowCache(7, '2026-03', [makeTxn(7, '2026-03-05')])
    expect(() => pruneTxnWindowCaches(txnWindowKey(7))).not.toThrow()
    expect(windowKeys()).toEqual([txnWindowKey(7)])
  })
})

describe('攻击：未来时间戳的键永久霸占槽位', () => {
  it('时钟跳到 2099 写下的键，10 年后仍占着 3 个槽之一（从不被判过期）', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 2, 10, 12, 0, 0))
    // 模拟时钟异常期写下的键。
    localStorage.setItem(
      txnWindowKey(7),
      JSON.stringify({
        month: '2026-03',
        savedAt: new Date(2099, 0, 1).getTime(),
        txns: [makeTxn(7, '2026-03-05')],
      }),
    )

    // 十年后连续使用 4 个账本：那个未来键从不被判过期，稳定占一个槽位。
    vi.setSystemTime(new Date(2036, 0, 1))
    for (const ledgerId of [8, 9, 10]) {
      vi.setSystemTime(Date.now() + 1000)
      writeTxnWindowCache(ledgerId, '2026-03', [makeTxn(ledgerId, '2026-03-05')])
    }

    // 事实：未来键仍在（占 1/3 槽位），实际只保住了 2 个真实账本。
    expect(localStorage.getItem(txnWindowKey(7))).not.toBeNull()
    expect(readTxnWindowCache(8)).toBeNull() // 最早的真实账本被挤掉
    expect(readTxnWindowCache(9)).not.toBeNull()
    expect(readTxnWindowCache(10)).not.toBeNull()
  })
})
