// @vitest-environment jsdom
/**
 * QA3 独立复核（M3）：`runLoad` / `runFullLoad` 入口捕获 `prefix` 是否**真修好**。
 *
 * 为什么要单独复核：`ledgerData.persist2.qa2.test.ts` 那条跨月竞态用例现在绿了，
 * 但「绿」有两种可能——(a) 实现修好了；(b) 断言被迁就了。本文件用**另一种构造**
 * 打同一个不变量，避免「同一条用例自己说自己对」：
 *
 * 不变量（缓存层）：**缓存键里的 month 必须和它里面每一行的月份一致。**
 * 一旦 `runLoad` 中途重读 `windowMonth`，A 月的响应会被写到 B 月的键上，这个
 * 不变量立刻破——而且污染是持久的（离线冷启会把 A 月的账当成 B 月展示）。
 *
 * 两个方向：
 * 1. 首段：窗口腿 A 慢 → 用户切到 B（B 的窗口先成功）→ A 落地。断言缓存键的
 *    month 与全部行的月份一致，且 B 月没被误登记成「已拉窗口」。
 * 2. 补齐段：全量请求挂起时切月 → 全量返回。断言缓存键仍是入口那个月，
 *    且键里只有该月的行（`persistWindow` 必须按入口 prefix 过滤，不能按当前月
 *    过滤后写另一个键）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

import type {
  AccountListResponse,
  AccountView,
  TransactionListPage,
  TransactionListResponse,
  TransactionView,
} from '@/api/types'
import { readTxnWindowCache, writeTxnWindowCache } from '@/core/txnWindowCache'
import { useLedgerDataStore } from '@/stores/ledgerData'
import { useSessionStore } from '@/stores/session'

const LEDGER_ID = 7

const h = vi.hoisted(() => ({
  accountList: vi.fn(),
  txnList: vi.fn(),
  txnListPage: vi.fn(),
  me: vi.fn(),
  ledgerList: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  changePassword: vi.fn(),
  setLedgerIdProvider: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.accountList },
  transactionApi: { list: h.txnList, listPage: h.txnListPage },
  authApi: { me: h.me, login: h.login, logout: h.logout, changePassword: h.changePassword },
  ledgerApi: { list: h.ledgerList },
  setLedgerIdProvider: h.setLedgerIdProvider,
}))

function currentMonthPrefix(): string {
  const now = new Date()
  const month = now.getMonth() + 1
  return `${now.getFullYear()}-${month < 10 ? `0${month}` : String(month)}`
}

function previousMonthPrefix(): string {
  const now = new Date()
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  const month = prev.getMonth() + 1
  return `${prev.getFullYear()}-${month < 10 ? `0${month}` : String(month)}`
}

function dayOf(prefix: string, day: number): string {
  return `${prefix}-${day < 10 ? `0${day}` : String(day)}`
}

function makeAccount(id: number): AccountView {
  return {
    id,
    name: `Assets:A${id}`,
    uuid: `uuid-${id}`,
    type: 'Assets',
    open_date: '2026-01-01',
    sort_order: id,
  }
}

function makeTxn(id: number, date: string, description: string): TransactionView {
  return {
    id,
    uuid: `txn-${id}`,
    date,
    flag: '*',
    description,
    created_by_name: '阿文',
    postings: [{ account_id: 1, account: 'Assets:A1', commodity: 'CNY', amount: '-88.00' }],
  }
}

function accountRes(accounts: AccountView[]): AccountListResponse {
  return { accounts }
}

function txnRes(transactions: TransactionView[]): TransactionListResponse {
  return { transactions }
}

function txnPage(transactions: TransactionView[]): TransactionListPage {
  return { transactions }
}

async function settle(rounds = 1): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await nextTick()
    await Promise.resolve()
    await nextTick()
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    })
  }
  await nextTick()
}

/** 不变量：缓存键的 month 必须等于键内每一行的月份。 */
function assertCacheMonthMatchesRows(month: string): void {
  const cached = readTxnWindowCache(LEDGER_ID)
  expect(cached).not.toBeNull()
  expect(cached?.month).toBe(month)
  for (const row of cached?.txns ?? []) {
    expect(row.date.startsWith(month)).toBe(true)
  }
}

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  for (const fn of Object.values(h)) {
    fn.mockReset()
  }
  h.accountList.mockResolvedValue(accountRes([makeAccount(1)]))
  h.txnList.mockResolvedValue(txnRes([]))
  h.txnListPage.mockResolvedValue(txnPage([]))
})

describe('M3-1 首段：窗口腿在途切月，A 的响应不得写成 B 的缓存', () => {
  it('A 窗口慢 → 切到 B（B 先成功）→ A 落地后，缓存是「A 月 + A 月行」', async () => {
    const prefixA = currentMonthPrefix()
    const prefixB = previousMonthPrefix()

    // A 月窗口挂起（用户此刻已经在看 A 的账，只是网络慢）。
    const gate: { resolve: ((value: TransactionListPage) => void) | null } = { resolve: null }
    h.txnListPage.mockImplementation((range: { from?: string }) => {
      if (typeof range?.from === 'string' && range.from.startsWith(prefixA)) {
        return new Promise<TransactionListPage>((resolve) => {
          gate.resolve = resolve
        })
      }
      // B 月立刻成功（用户切过去就有数据）。
      return Promise.resolve(txnPage([makeTxn(602, dayOf(prefixB, 4), 'B 月的行')]))
    })
    // 补齐段永远不回来：把断言隔离在「首段落地」这一刻，避免全量快照再写一次缓存
    // 把要验的落地形态覆盖掉。
    h.txnList.mockImplementation(() => new Promise<TransactionListResponse>(() => undefined))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()

    const loading = data.ensure() // 不 await：A 的窗口腿停在途中
    await settle(2)
    // 用户在窗口期切月：B 的窗口成功落地。
    await data.setWindowMonth(prefixB)
    await settle(2)

    // A 月窗口回来，首段继续落地。
    gate.resolve?.(txnPage([makeTxn(601, dayOf(prefixA, 3), 'A 月的行')]))
    await loading
    await settle(3)

    // ① 缓存键与内容自洽：不能说 month=B 却装着 A 的行。
    assertCacheMonthMatchesRows(prefixA)
    // ② A 月的窗口必须登记在**A** 名下。旧实现在这里读 `windowMonth`（=B），
    //    会把 A 的响应登记成 B，A 反而「从未拉过」→ 页面切回 A 时永远等不到数据。
    expect(data.hasMonthWindow(prefixA)).toBe(true)
    // ③ 两段数据都不能丢：A 的窗口行 + 用户切过去时已拿到的 B 行。
    const descriptions = data.txns.map((row) => row.description)
    expect(descriptions).toContain('A 月的行')
    expect(descriptions).toContain('B 月的行')
  })
})

describe('M3-2 补齐段：全量在途切月，缓存键仍是入口那个月', () => {
  it('全量挂起 → 切到 B → 全量返回（含两月行）→ 缓存键仍是 A，且只装 A 的行', async () => {
    const prefixA = currentMonthPrefix()
    const prefixB = previousMonthPrefix()

    // 首段全部就绪（窗口腿 A 直接成功）。
    h.txnListPage.mockResolvedValue(txnPage([makeTxn(701, dayOf(prefixA, 2), 'A 月首段行')]))
    // 补齐段挂起。
    const gate: { resolve: ((value: TransactionListResponse) => void) | null } = { resolve: null }
    h.txnList.mockImplementation(
      () =>
        new Promise<TransactionListResponse>((resolve) => {
          gate.resolve = resolve
        }),
    )

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle(2)
    expect(readTxnWindowCache(LEDGER_ID)?.month).toBe(prefixA)

    // 补齐段在途时切月。
    await data.setWindowMonth(prefixB)
    await settle(1)

    // 全量返回：两个月的行都在（全量快照覆盖任何月份）。
    gate.resolve?.(
      txnRes([
        makeTxn(702, dayOf(prefixA, 6), 'A 月全量行'),
        makeTxn(703, dayOf(prefixB, 7), 'B 月全量行'),
      ]),
    )
    await settle(3)

    expect(data.fullReady).toBe(true)
    // 入口捕获的 prefix：键不能漂到 B 上去。
    assertCacheMonthMatchesRows(prefixA)
    // 且不能把 B 月的行塞进 A 月的键里（离线冷启会出现「A 月账单里混着 B 月的账」）。
    const cached = readTxnWindowCache(LEDGER_ID)
    expect(cached?.txns.map((row) => row.description)).toEqual(['A 月全量行'])
  })
})

describe('M3-3 对照：预置的 A 月缓存不得被一次「B 月为空」抹掉', () => {
  it('离线冷启 + 缓存 A + 用户切到从未拉过的 B → A 的兜底缓存仍在', async () => {
    const prefixA = currentMonthPrefix()
    const prefixB = previousMonthPrefix()
    writeTxnWindowCache(LEDGER_ID, prefixA, [makeTxn(801, dayOf(prefixA, 9), 'A 月兜底')])

    const { ApiError } = await import('@/api/errors')
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))
    h.txnListPage.mockRejectedValue(new ApiError(0, '网络错误'))
    h.txnList.mockRejectedValue(new ApiError(0, '网络错误'))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle(2)

    // 缓存回填成功（离线冷启的唯一数据源）。
    expect(data.stale).toBe(true)
    expect(data.txns.map((row) => row.description)).toEqual(['A 月兜底'])

    await data.setWindowMonth(prefixB)
    await settle(2)

    // B 月从未拉到，不能凭空登记成已拉；A 月的兜底也不得消失。
    expect(data.hasMonthWindow(prefixB)).toBe(false)
    expect(readTxnWindowCache(LEDGER_ID)?.txns.map((row) => row.description)).toEqual([
      'A 月兜底',
    ])
  })
})
