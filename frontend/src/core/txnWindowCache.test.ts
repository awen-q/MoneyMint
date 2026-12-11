// @vitest-environment jsdom
/**
 * 账单页「当月窗口」缓存层单测（P0-3 / B-1）。
 *
 * 覆盖：正常读写（含白名单裁剪）、倒序排序、TTL 过期与边界、脏行逐行丢弃、
 * 整份结构不合法清键、超过 400 行截断、配额异常不抛错、按账本隔离。
 * storage 用真实实现（jsdom localStorage），异常场景用 spy 注入。
 *
 * 原 txnWindowCache.qa.test.ts，2026-12-11 合并（用例逐条搬运，断言零改动）。 *
 * 原 txnWindowCache.prune.qa2.test.ts，2026-12-11 合并（用例逐条搬运，断言零改动）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionView } from '@/api/types'
import { keysWithPrefix } from '@/core/storage'
import {
  MAX_CACHED_LEDGERS,
  MAX_CACHED_ROWS,
  TXN_WINDOW_TTL_MS,
  clearAllTxnWindowCaches,
  clearTxnWindowCache,
  pruneTxnWindowCaches,
  readTxnWindowCache,
  txnWindowKey,
  writeTxnWindowCache,
} from '@/core/txnWindowCache'

/** 造一条合法交易行（默认补上渲染不需要但服务端会返回的冗余字段，验证白名单裁剪）。 */
function makeTxn(overrides: Partial<TransactionView> = {}): TransactionView {
  const base: TransactionView = {
    id: 1,
    uuid: 'txn-1',
    date: '2026-03-15',
    flag: '*',
    description: '午餐',
    created_by_name: '阿文',
    created_at: '2026-03-15T04:00:00Z',
    tags: ['餐饮', '工作日'],
    tags_updated_at: '2026-03-15T05:00:00Z',
    postings: [
      { account_id: 11, account: '现金', commodity: 'CNY', amount: '-32.00' },
      { account_id: 12, account: '餐饮支出', commodity: 'CNY', amount: '32.00' },
    ],
    can_edit: true,
  }
  return { ...base, ...overrides }
}

/** 直接塞一份原始 JSON（用于构造脏数据 / 过期数据）。 */
function seedRaw(ledgerId: number, payload: unknown): void {
  localStorage.setItem(txnWindowKey(ledgerId), JSON.stringify(payload))
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('txnWindowKey：按账本隔离的键', () => {
  it('键名带账本 id，不同账本键不同', () => {
    expect(txnWindowKey(7)).toBe('fambean.txn_window.7')
    expect(txnWindowKey(7)).not.toBe(txnWindowKey(8))
  })
})

describe('正常读写', () => {
  it('写入后能读回，month / savedAt / txns 齐全', () => {
    writeTxnWindowCache(7, '2026-03', [makeTxn()])

    const cache = readTxnWindowCache(7)
    expect(cache).not.toBeNull()
    expect(cache?.month).toBe('2026-03')
    expect(cache?.txns).toHaveLength(1)
    expect(cache?.txns[0]?.uuid).toBe('txn-1')
    expect(typeof cache?.savedAt).toBe('number')
    expect(cache?.savedAt).toBeLessThanOrEqual(Date.now())
  })

  it('白名单裁剪：created_at / tags_updated_at / can_edit 一个字节都不落盘', () => {
    writeTxnWindowCache(7, '2026-03', [makeTxn()])

    const raw = localStorage.getItem(txnWindowKey(7))
    expect(raw).not.toBeNull()
    expect(raw).not.toContain('created_at')
    expect(raw).not.toContain('tags_updated_at')
    expect(raw).not.toContain('can_edit')
    // 渲染真正需要的字段都在。
    expect(raw).toContain('postings')
    expect(raw).toContain('created_by_name')
    expect(raw).not.toContain('reversed_by') // 该行未被冲正 → 不该出现
  })

  it('排序：日期倒序，同日期 id 倒序', () => {
    writeTxnWindowCache(7, '2026-03', [
      makeTxn({ id: 2, uuid: 'a', date: '2026-03-01' }),
      makeTxn({ id: 9, uuid: 'b', date: '2026-03-20' }),
      makeTxn({ id: 5, uuid: 'c', date: '2026-03-01' }),
    ])

    const cache = readTxnWindowCache(7)
    expect(cache?.txns.map((row) => row.uuid)).toEqual(['b', 'c', 'a'])
  })

  it('覆盖写：第二次写入替换第一次', () => {
    writeTxnWindowCache(7, '2026-03', [makeTxn({ uuid: 'old' })])
    writeTxnWindowCache(7, '2026-04', [makeTxn({ uuid: 'new', date: '2026-04-02' })])

    const cache = readTxnWindowCache(7)
    expect(cache?.month).toBe('2026-04')
    expect(cache?.txns).toHaveLength(1)
    expect(cache?.txns[0]?.uuid).toBe('new')
  })

  it('无缓存时读回 null', () => {
    expect(readTxnWindowCache(7)).toBeNull()
  })

  it('账本隔离：清账本 7 不影响账本 8', () => {
    writeTxnWindowCache(7, '2026-03', [makeTxn({ uuid: 'seven' })])
    writeTxnWindowCache(8, '2026-03', [makeTxn({ uuid: 'eight' })])

    clearTxnWindowCache(7)

    expect(readTxnWindowCache(7)).toBeNull()
    expect(readTxnWindowCache(8)?.txns[0]?.uuid).toBe('eight')
  })
})

describe('TTL：7 天有效期', () => {
  it('恰好超过 7 天 → null，并清键', () => {
    seedRaw(7, {
      month: '2026-03',
      savedAt: Date.now() - TXN_WINDOW_TTL_MS - 1000,
      txns: [makeTxn()],
    })

    expect(readTxnWindowCache(7)).toBeNull()
    expect(localStorage.getItem(txnWindowKey(7))).toBeNull()
  })

  it('未超过 7 天 → 命中', () => {
    seedRaw(7, {
      month: '2026-03',
      savedAt: Date.now() - TXN_WINDOW_TTL_MS + 60_000,
      txns: [makeTxn()],
    })

    expect(readTxnWindowCache(7)?.txns).toHaveLength(1)
  })

  it('savedAt 在未来（时钟回拨）→ 仍视为可用，不因一次跳变丢掉离线兜底', () => {
    seedRaw(7, {
      month: '2026-03',
      savedAt: Date.now() + 86_400_000,
      txns: [makeTxn()],
    })

    expect(readTxnWindowCache(7)?.txns).toHaveLength(1)
  })
})

describe('脏数据：整份作废，逐行丢弃', () => {
  it('单行缺 uuid → 只丢那一行，其余照用', () => {
    seedRaw(7, {
      month: '2026-03',
      savedAt: Date.now(),
      txns: [
        makeTxn({ id: 1, uuid: 'good-1' }),
        { id: 2, date: '2026-03-02', postings: [] }, // 缺 uuid
        makeTxn({ id: 3, uuid: 'good-3', date: '2026-03-03' }),
      ],
    })

    const cache = readTxnWindowCache(7)
    expect(cache?.txns).toHaveLength(2)
    // 读回后统一按日期倒序（good-1 是 03-15，good-3 是 03-03）。
    expect(cache?.txns.map((row) => row.uuid)).toEqual(['good-1', 'good-3'])
  })

  it('单行 postings 不是数组 → 丢该行', () => {
    seedRaw(7, {
      month: '2026-03',
      savedAt: Date.now(),
      txns: [makeTxn({ uuid: 'bad-postings', postings: undefined as never }), makeTxn({ uuid: 'ok' })],
    })

    expect(readTxnWindowCache(7)?.txns.map((row) => row.uuid)).toEqual(['ok'])
  })

  it('单行分录字段不合法（amount 非字符串）→ 丢该行', () => {
    seedRaw(7, {
      month: '2026-03',
      savedAt: Date.now(),
      txns: [
        makeTxn({
          uuid: 'bad-amount',
          postings: [{ account_id: 11, account: '现金', commodity: 'CNY', amount: 32 as never }],
        }),
        makeTxn({ uuid: 'ok' }),
      ],
    })

    expect(readTxnWindowCache(7)?.txns.map((row) => row.uuid)).toEqual(['ok'])
  })

  it('日期形状不对（2026-3-1）→ 丢该行', () => {
    seedRaw(7, {
      month: '2026-03',
      savedAt: Date.now(),
      txns: [makeTxn({ uuid: 'bad-date', date: '2026-3-1' })],
    })

    expect(readTxnWindowCache(7)).toBeNull()
    expect(localStorage.getItem(txnWindowKey(7))).toBeNull()
  })

  it('脏行丢完为空 → null 并清键（不反复占配额）', () => {
    seedRaw(7, { month: '2026-03', savedAt: Date.now(), txns: [null, 42, 'oops'] })

    expect(readTxnWindowCache(7)).toBeNull()
    expect(localStorage.getItem(txnWindowKey(7))).toBeNull()
  })

  it('空月是合法缓存（txns: []）→ 命中原样返回，不当脏数据清掉', () => {
    // 该月确实一笔都没有：离线冷启必须能区分「本月无交易」与「加载失败」，
    // 若这里返回 null，账单页会把空月误报成加载失败，用户以为数据丢了。
    writeTxnWindowCache(7, '2026-03', [])

    const cached = readTxnWindowCache(7)
    expect(cached).not.toBeNull()
    expect(cached?.month).toBe('2026-03')
    expect(cached?.txns).toHaveLength(0)
    // 键必须还在（不是被顺手清掉）。
    expect(localStorage.getItem(txnWindowKey(7))).not.toBeNull()
  })

  it('对照：txns 数组非空但全是脏行 → 仍作废并清键', () => {
    seedRaw(7, { month: '2026-03', savedAt: Date.now(), txns: [null, 42] })

    expect(readTxnWindowCache(7)).toBeNull()
    expect(localStorage.getItem(txnWindowKey(7))).toBeNull()
  })

  it('坏 JSON → null 并清键', () => {
    localStorage.setItem(txnWindowKey(7), '{not json')

    expect(readTxnWindowCache(7)).toBeNull()
    expect(localStorage.getItem(txnWindowKey(7))).toBeNull()
  })

  it('外层结构不合法（month 形状错 / savedAt 非数字 / txns 非数组）→ null 并清键', () => {
    seedRaw(7, { month: '2026-3', savedAt: Date.now(), txns: [makeTxn()] })
    expect(readTxnWindowCache(7)).toBeNull()
    expect(localStorage.getItem(txnWindowKey(7))).toBeNull()

    seedRaw(7, { month: '2026-03', savedAt: 'now', txns: [makeTxn()] })
    expect(readTxnWindowCache(7)).toBeNull()

    seedRaw(7, { month: '2026-03', savedAt: Date.now(), txns: {} })
    expect(readTxnWindowCache(7)).toBeNull()
    expect(localStorage.getItem(txnWindowKey(7))).toBeNull()
  })

  it('写入时 month 形状不合法 → 静默 noop，不落盘', () => {
    writeTxnWindowCache(7, '2026-3', [makeTxn()])
    expect(localStorage.getItem(txnWindowKey(7))).toBeNull()
  })

  it('写入时 ledgerId 非有限数字 → 静默 noop', () => {
    writeTxnWindowCache(Number.NaN, '2026-03', [makeTxn()])
    expect(localStorage.getItem('fambean.txn_window.NaN')).toBeNull()
  })
})

describe('容量上限：单月 400 行', () => {
  it('写 450 行 → 只留最近的 400 行（裁掉最旧的）', () => {
    // 同一日期下按 id 倒序排序，裁剪结果完全确定：保留 id 450..51。
    const rows: TransactionView[] = []
    for (let i = 0; i < 450; i += 1) {
      rows.push(makeTxn({ id: i + 1, uuid: `t-${i + 1}`, date: '2026-03-10' }))
    }

    writeTxnWindowCache(7, '2026-03', rows)

    const cache = readTxnWindowCache(7)
    expect(MAX_CACHED_ROWS).toBe(400)
    expect(cache?.txns).toHaveLength(400)
    const ids = cache?.txns.map((row) => row.id) ?? []
    expect(ids[0]).toBe(450)
    expect(ids[ids.length - 1]).toBe(51)
    expect(ids).not.toContain(1)
    // 读出后仍是「日期倒序 + 同日 id 倒序」。
    for (let i = 1; i < ids.length; i += 1) {
      expect(ids[i - 1] as number).toBeGreaterThan(ids[i] as number)
    }
  })

  it('恰好 400 行 → 不裁剪', () => {
    const rows: TransactionView[] = []
    for (let i = 0; i < 400; i += 1) {
      rows.push(makeTxn({ id: i + 1, uuid: `t-${i + 1}`, date: '2026-03-10' }))
    }

    writeTxnWindowCache(7, '2026-03', rows)
    expect(readTxnWindowCache(7)?.txns).toHaveLength(400)
  })
})

describe('异常降级：缓存层绝不抛错', () => {
  it('setItem 抛配额异常 → writeTxnWindowCache 不抛', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota exceeded', 'QuotaExceededError')
    })

    expect(() => writeTxnWindowCache(7, '2026-03', [makeTxn()])).not.toThrow()
  })

  it('getItem 抛异常（隐私模式）→ readTxnWindowCache 返回 null，不抛', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })

    expect(() => readTxnWindowCache(7)).not.toThrow()
    expect(readTxnWindowCache(7)).toBeNull()
  })

  it('removeItem 抛异常 → clearTxnWindowCache 不抛', () => {
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })

    expect(() => clearTxnWindowCache(7)).not.toThrow()
  })
})

describe('clearAllTxnWindowCaches：登出即无痕', () => {
  it('一次清掉多个账本的缓存，且不误删无关键', () => {
    writeTxnWindowCache(1, '2026-03', [makeTxn({ uuid: 'a' })])
    writeTxnWindowCache(2, '2026-03', [makeTxn({ uuid: 'b' })])
    writeTxnWindowCache(3, '2026-04', [makeTxn({ uuid: 'c' })])
    localStorage.setItem('fambean.session_snapshot', '{"user":null}')
    localStorage.setItem('fambean.ledger_id', '7')

    clearAllTxnWindowCaches()

    expect(readTxnWindowCache(1)).toBeNull()
    expect(readTxnWindowCache(2)).toBeNull()
    expect(readTxnWindowCache(3)).toBeNull()
    expect(localStorage.getItem(txnWindowKey(1))).toBeNull()
    expect(localStorage.getItem(txnWindowKey(2))).toBeNull()
    expect(localStorage.getItem(txnWindowKey(3))).toBeNull()
    // 无关键（别的模块负责清）保持不动，避免越权删数据。
    expect(localStorage.getItem('fambean.session_snapshot')).not.toBeNull()
    expect(localStorage.getItem('fambean.ledger_id')).not.toBeNull()
  })

  it('相邻多键不漏删（「先收集再删除」：边遍历边删会跳过紧邻键）', () => {
    // 直接落 6 个键（绕过写入侧的回收：那里只留最近 3 个账本，测不出遍历漏键）。
    for (let ledgerId = 1; ledgerId <= 6; ledgerId += 1) {
      localStorage.setItem(
        txnWindowKey(ledgerId),
        JSON.stringify({
          month: '2026-03',
          savedAt: Date.now(),
          txns: [makeTxn({ uuid: `t-${ledgerId}` })],
        }),
      )
    }
    expect(localStorage.length).toBe(6)

    clearAllTxnWindowCaches()

    expect(localStorage.length).toBe(0)
  })

  it('无缓存时调用是 noop，不抛错', () => {
    expect(() => clearAllTxnWindowCaches()).not.toThrow()
  })
})

/**
 * S4：惰性回收（防配额被窗口缓存吃满，连带把 `fambean.record_draft.*` 的草稿
 * 写入也拖到静默失败——那是跨特性降级）。
 */
describe('pruneTxnWindowCaches：过期清理与账本数上限', () => {
  /** 直接落一份指定 savedAt 的缓存（绕过写入侧，才能构造过期 / 陈旧数据）。 */
  function seedWithSavedAt(ledgerId: number, savedAt: number, uuid = `t-${ledgerId}`): void {
    localStorage.setItem(
      txnWindowKey(ledgerId),
      JSON.stringify({ month: '2026-03', savedAt, txns: [makeTxn({ uuid })] }),
    )
  }

  it('过期键被清（>7 天），未过期的保留', () => {
    const now = Date.now()
    seedWithSavedAt(1, now - 10 * 24 * 60 * 60 * 1000) // 10 天前 → 过期
    seedWithSavedAt(2, now - 2 * 24 * 60 * 60 * 1000)
    seedWithSavedAt(3, now - 1 * 24 * 60 * 60 * 1000)

    // 任何一次写入都会顺带回收。
    writeTxnWindowCache(4, '2026-03', [makeTxn({ uuid: 't-4' })])

    expect(localStorage.getItem(txnWindowKey(1))).toBeNull()
    expect(readTxnWindowCache(2)).not.toBeNull()
    expect(readTxnWindowCache(3)).not.toBeNull()
    expect(readTxnWindowCache(4)).not.toBeNull()
  })

  it('超过 3 个账本 → 最旧的那个被删，剩 3 个（含刚写入的那个）', () => {
    const now = Date.now()
    seedWithSavedAt(1, now - 3000)
    seedWithSavedAt(2, now - 2000)
    seedWithSavedAt(3, now - 1000)

    writeTxnWindowCache(4, '2026-03', [makeTxn({ uuid: 't-4' })])

    expect(localStorage.getItem(txnWindowKey(1))).toBeNull()
    expect(readTxnWindowCache(2)).not.toBeNull()
    expect(readTxnWindowCache(3)).not.toBeNull()
    expect(readTxnWindowCache(4)).not.toBeNull()
    expect(keysWithPrefix('fambean.txn_window.')).toHaveLength(3)
  })

  it('savedAt 打平（同一毫秒多次写入）时刚写入的键不被误删', () => {
    const now = Date.now()
    seedWithSavedAt(1, now)
    seedWithSavedAt(2, now)
    seedWithSavedAt(3, now)

    // 第 4 个账本写入：4 个键 savedAt 全部相同，受保护 = 4 号键。
    writeTxnWindowCache(4, '2026-03', [makeTxn({ uuid: 't-4' })])

    expect(readTxnWindowCache(4)).not.toBeNull()
    expect(keysWithPrefix('fambean.txn_window.')).toHaveLength(3)
  })
})

describe('txnWindowCache.qa.test.ts（2026-12-11 合并）', () => {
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
})

describe('txnWindowCache.prune.qa2.test.ts（2026-12-11 合并）', () => {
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
})
