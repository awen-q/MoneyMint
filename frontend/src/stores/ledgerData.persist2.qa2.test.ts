// @vitest-environment jsdom
/**
 * Round 2 攻击用例（`persistWindow(prefix, authoritative)` 修复）——只看「清/不清」的边界。
 *
 * 三个用例各打一个不同方向：
 * 1. **authoritative=false 的负向守卫**：窗口腿失败 + 当月确实没有行 + 有旧缓存 →
 *    不得清键。这条能区分「真的按 authoritative 判」与「无脑传 true」——
 *    若实现退化成恒权威，本条立刻红（工程那侧的同名正/负两态用例其实区分不了，
 *    见报告「弱用例」一节）。
 * 2. **在途切月竞态**：A 月窗口在途 → 用户切到 B 月 → A 月响应落地时
 *    `runLoad` 读的是**当前** `windowMonth`（=B），于是把 A 月窗口登记成 B 月，
 *    并以「B 月权威且为空」为由清掉 A 月的缓存。
 * 3. **正向**：全量快照就绪且当月为空 → 清键（幂等复核）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

import { ApiError } from '@/api/errors'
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

function dayInCurrentMonth(day: number): string {
  return `${currentMonthPrefix()}-${day < 10 ? `0${day}` : String(day)}`
}

async function settle(): Promise<void> {
  await nextTick()
  await Promise.resolve()
  await nextTick()
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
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

describe('authoritative=false：窗口腿失败不得误清旧缓存', () => {
  it('账户腿成功 + 窗口腿失败 + 当月无任何行 + 有旧缓存 → 旧缓存必须留着', async () => {
    const prefix = currentMonthPrefix()
    // 昨天在线拿到的当月快照（离线时唯一还能兜底的数据）。
    writeTxnWindowCache(LEDGER_ID, prefix, [makeTxn(801, dayInCurrentMonth(9), '旧缓存里的行')])
    // 本次：账户腿成功、窗口腿失败、全量腿也失败（部分网络），txns 里当月一行都没有。
    h.txnListPage.mockRejectedValue(new ApiError(0, '网络错误'))
    h.txnList.mockRejectedValue(new ApiError(0, '网络错误'))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    expect(data.loaded).toBe(true)
    expect(data.error).toBe('')
    // 若实现「无脑当权威」，这里会被清成 null —— 下次离线就没了兜底。
    expect(readTxnWindowCache(LEDGER_ID)?.txns.map((row) => row.id)).toEqual([801])
  })
})

describe('在途切月竞态：A 月窗口落地时用的是「当前」月份', () => {
  it('首段加载中切月（账户接口慢）→ A 月窗口被当成 B 月的权威空：清掉 A 月兜底、把 B 月登记成已拉', async () => {
    const prefixA = currentMonthPrefix()
    const prefixB = previousMonthPrefix()
    writeTxnWindowCache(LEDGER_ID, prefixA, [
      makeTxn(901, dayInCurrentMonth(3), 'A 月的兜底数据'),
    ])

    // 账户腿慢（坏网络下的常态），窗口腿快：A 月窗口先于账户腿返回。
    // 用「闸门对象」存 resolver：直接写 `let x: Fn | null = null` 再在闭包里赋值，
    // TS 的控制流分析会把调用点窄化成 never（"not callable"）。
    const gate: { resolve: ((value: AccountListResponse) => void) | null } = { resolve: null }
    h.accountList.mockImplementation(
      () =>
        new Promise<AccountListResponse>((resolve) => {
          gate.resolve = resolve
        }),
    )
    h.txnListPage.mockImplementation((range: { from?: string }) => {
      if (typeof range?.from === 'string' && range.from.startsWith(prefixA)) {
        return Promise.resolve(txnPage([makeTxn(902, dayInCurrentMonth(4), 'A 月的行')]))
      }
      return Promise.reject(new ApiError(0, '网络错误'))
    })
    // 全量腿也失败，隔离出「首段落地」这一段行为。
    h.txnList.mockRejectedValue(new ApiError(0, '网络错误'))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    const loading = data.ensure() // 不 await：账户腿停在途中

    // 用户在这个窗口期切月（B 月窗口同样失败）。
    await data.setWindowMonth(prefixB)
    await settle()

    // 账户腿回来，首段继续落地。
    gate.resolve?.(accountRes([makeAccount(1)]))
    await loading
    await settle()

    // ① A 月的兜底缓存不得因为一次「B 月为空」而消失。
    expect.soft(readTxnWindowCache(LEDGER_ID)).not.toBeNull()
    // ② B 月根本没拉到，不该被登记成「已拉窗口」（否则页面从骨架屏直接变「本月无记录」）。
    expect.soft(data.hasMonthWindow(prefixB)).toBe(false)
  })
})

describe('正向：全量快照就绪且当月为空 → 清键', () => {
  it('全量返回空 + 当月无行 → 缓存被清（防「已删除的行复活」）', async () => {
    const prefix = currentMonthPrefix()
    writeTxnWindowCache(LEDGER_ID, prefix, [makeTxn(1001, dayInCurrentMonth(5), '已删除的行')])
    h.txnListPage.mockResolvedValue(txnPage([]))
    h.txnList.mockResolvedValue(txnRes([]))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    expect(readTxnWindowCache(LEDGER_ID)).toBeNull()
  })
})

describe('authoritative 的另一面：形状异常的全量响应不得当成「权威空」', () => {
  it('（已修 · P2-1）全量响应缺 transactions 字段 → 按空渲染，但不清当月兜底缓存', async () => {
    const prefix = currentMonthPrefix()
    writeTxnWindowCache(LEDGER_ID, prefix, [makeTxn(1101, dayInCurrentMonth(6), '当月兜底数据')])

    // 首段窗口腿也失败（部分网络），随后补齐段拿到一个「形状不对」的响应：
    // 后端回 null / 缺字段 / 网关返回 {} —— runFullLoad 的防御性解析把它当空数组。
    h.txnListPage.mockRejectedValue(new ApiError(0, '网络错误'))
    h.txnList.mockResolvedValue({} as never)

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    // 修复前：缓存被当成「该月确实为空」清掉，离线兜底随之消失。
    // 修复：`persistWindow(prefix, Array.isArray(res?.transactions))` —— 只有形状
    // 合法的全量响应才算权威，畸形响应只按空渲染。
    expect(readTxnWindowCache(LEDGER_ID)?.txns.map((row) => row.id)).toEqual([1101])
  })
})
