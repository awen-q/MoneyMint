// @vitest-environment jsdom
/**
 * 独立 QA 攻击用例（P0-3 / B 缓存层）——**不是**实现者的用例副本。
 *
 * 目的：证明「当缓存不可信 / 不可写 / 时钟异常」时，代码会怎么坏，而不是确认
 * 正常路径能跑通（那部分已被 `txnWindowCache.test.ts` 覆盖，本文件刻意不重复）。
 *
 * 三条攻击，各自只断言**可观测后果**：
 * 1. **时钟回拨 → 缓存永不失效**：`savedAt` 在未来时读侧只拒绝「过旧」，
 *    于是设备时钟被调到 2099 再调回后，那份缓存在真实时间过去几年后仍被当有效。
 *    本断言**固化当前行为**；若实现改为「未来时间视为不可信 / clamp 到 now」，
 *    这条应改成 `toBeNull()`。
 * 2. **配额耗尽 → 旧缓存不被覆盖，读回命中旧行**：`localStorage.setItem` 静默失败
 *    后，键里还是**上一次**的内容，离线冷启就会把上一次的快照当成「上次同步」。
 * 3. **配额耗尽 + 跨月 → 月守卫兜住了**：旧缓存是别的月份时，`restoreFromCache`
 *    的 `month === prefix` 守卫会拒绝它，所以「显示的不是当月」这条担心不成立
 *    （用读侧行为证明，不靠读源码猜）。
 *
 * 附带一条运维面的事实：缓存键只增不删（键名带 ledgerId，生产代码里**没有任何**
 * `clearTxnWindowCache` 调用点），设备上每访问一个账本就永久多一份快照。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TransactionView } from '@/api/types'
import {
  TXN_WINDOW_TTL_MS,
  clearTxnWindowCache,
  readTxnWindowCache,
  txnWindowKey,
  writeTxnWindowCache,
} from '@/core/txnWindowCache'

function makeTxn(overrides: Partial<TransactionView> = {}): TransactionView {
  const base: TransactionView = {
    id: 1,
    uuid: 'txn-1',
    date: '2026-03-15',
    flag: '*',
    description: '午餐',
    created_by_name: '阿文',
    tags: [],
    postings: [{ account_id: 11, account: 'Cash', commodity: 'CNY', amount: '-32.00' }],
  }
  return { ...base, ...overrides }
}

function seedRaw(ledgerId: number, payload: unknown): void {
  localStorage.setItem(txnWindowKey(ledgerId), JSON.stringify(payload))
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('攻击 1：设备时钟回拨 → 缓存永不失效', () => {
  it('savedAt 在未来 80 年时，真实时间过去 4 年仍被当有效（已超出 7 天 TTL 200 倍）', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 2, 10, 12, 0, 0))
    // 模拟「用户把系统时间调到 2099 年，此时写下一份缓存，再把时间调回来」。
    seedRaw(7, {
      month: '2026-03',
      savedAt: new Date(2099, 0, 1).getTime(),
      txns: [makeTxn()],
    })

    // 真实时间推进 4 年（TTL 只有 7 天）。
    vi.setSystemTime(new Date(2030, 0, 1, 12, 0, 0))

    const cached = readTxnWindowCache(7)
    // 现状：仍命中，且 savedAt 是「未来」值，读侧没有任何「未来时间不可信」的判定。
    expect(cached).not.toBeNull()
    expect(cached?.savedAt as number).toBeGreaterThan(Date.now())
    // 反证：只把 savedAt 换成「4 年前」同样的数据就会被 TTL 拒绝并清键。
    seedRaw(8, {
      month: '2026-03',
      savedAt: Date.now() - TXN_WINDOW_TTL_MS - 1,
      txns: [makeTxn()],
    })
    expect(readTxnWindowCache(8)).toBeNull()
  })

  it('对照：savedAt 恰好 = now + TTL 也被接受（未来方向的容差无上界）', () => {
    const savedAt = Date.now() + TXN_WINDOW_TTL_MS
    seedRaw(7, { month: '2026-03', savedAt, txns: [makeTxn()] })

    expect(readTxnWindowCache(7)).not.toBeNull()
  })
})

describe('攻击 2：配额耗尽（setItem 抛 QuotaExceededError）', () => {
  it('写入失败后旧缓存原封不动，读回仍是旧行（新数据静默丢失）', () => {
    // 先成功写一份「旧的」当月快照。
    writeTxnWindowCache(7, '2026-03', [makeTxn({ id: 1, uuid: 'old-row' })])
    const before = localStorage.getItem(txnWindowKey(7))
    expect(before).not.toBeNull()

    // 配额耗尽：本次写入必须静默失败（缓存层不抛）。
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota exceeded', 'QuotaExceededError')
    })
    expect(() =>
      writeTxnWindowCache(7, '2026-03', [makeTxn({ id: 2, uuid: 'new-row' })]),
    ).not.toThrow()
    vi.restoreAllMocks()

    // 旧值还在（setItem 失败不会破坏既有键），读回是旧行而不是新行。
    expect(localStorage.getItem(txnWindowKey(7))).toBe(before)
    expect(readTxnWindowCache(7)?.txns.map((row) => row.uuid)).toEqual(['old-row'])
  })

  it('但「跨月旧缓存」不会被误当成当月：month 字段不匹配时读侧就该拒（本层无 month 入参，由 restoreFromCache 守卫）', () => {
    // 本层只按 ledgerId 取，返回 month 供上层比对；这里证明返回的 month 是
    // 旧月份本身（不会因为「是唯一一份缓存」而被改写成当前月份）。
    writeTxnWindowCache(7, '2026-02', [makeTxn({ date: '2026-02-10' })])
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota exceeded', 'QuotaExceededError')
    })
    writeTxnWindowCache(7, '2026-03', [makeTxn({ date: '2026-03-10' })])
    vi.restoreAllMocks()

    const cached = readTxnWindowCache(7)
    expect(cached?.month).toBe('2026-02')
    // 上层 restoreFromCache 会拿 cached.month !== prefix 直接拒绝，故不会「显示错月」。
    expect(cached?.month).not.toBe('2026-03')
  })
})

describe('运维面事实：单账本清理不动其他账本', () => {
  it('clearTxnWindowCache 只清单个账本（全清走 clearAllTxnWindowCaches，由 session 登出调用）', () => {
    writeTxnWindowCache(7, '2026-03', [makeTxn({ uuid: 'seven' })])
    writeTxnWindowCache(8, '2026-03', [makeTxn({ uuid: 'eight' })])
    writeTxnWindowCache(9, '2026-03', [makeTxn({ uuid: 'nine' })])

    clearTxnWindowCache(7)

    // 单账本清理的语义就是「只动这一个」；登出时走 clearAllTxnWindowCaches()
    // （session.markGuest 调用，按前缀一次清全部账本），写入侧另有
    // pruneTxnWindowCaches() 做过期 + 账本数上限的惰性回收。
    expect(readTxnWindowCache(8)).not.toBeNull()
    expect(readTxnWindowCache(9)).not.toBeNull()
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (key !== null && key.indexOf('fambean.txn_window.') === 0) {
        keys.push(key)
      }
    }
    expect(keys.sort()).toEqual(['fambean.txn_window.8', 'fambean.txn_window.9'])
  })
})
