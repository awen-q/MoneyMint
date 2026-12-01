// @vitest-environment jsdom
/**
 * ledgerData 离线窗口缓存回填（P0-3 / B-2）回归
 *
 * 钉住五条契约：
 * 1. **首段失败 + 缓存命中**：`stale=true` / `loaded=true` / `error=''`，
 *    `txns` 来自缓存、该月登记为已拉窗口——页面走 ready 态 + 离线提示条；
 * 2. **首段失败 + 缓存未命中**：仍然写 `error`、`loaded` 保持 false、`stale` 保持 false；
 * 3. **缓存月份不符**：不得把 A 月数据塞进 B 月页面（否则列表被前缀过滤成空、
 *    页面卡在聚合骨架屏）——按未命中处理；
 * 4. **首段成功**：写入当月窗口缓存，且只写当月行，`stale` 复位为 false；
 * 5. **reset 复位**：`stale` 归 false。
 *
 * storage 用真实实现（jsdom localStorage），API 走 `@/api/client` 的 mock。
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
import { readTxnWindowCache, txnWindowKey, writeTxnWindowCache } from '@/core/txnWindowCache'
import { useLedgerDataStore } from '@/stores/ledgerData'
import { useSessionStore } from '@/stores/session'

const LEDGER_ID = 1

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
  authApi: {
    me: h.me,
    login: h.login,
    logout: h.logout,
    changePassword: h.changePassword,
  },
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

function makeTxn(id: number, date: string): TransactionView {
  return {
    id,
    uuid: `txn-${id}`,
    date,
    flag: '*',
    description: `交易${id}`,
    created_by_name: '阿文',
    postings: [{ account_id: 1, account: 'Assets:A1', commodity: 'CNY', amount: '1.00' }],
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

/** 设备本地自然当月前缀（与 store 内部同口径）。 */
function currentMonthPrefix(): string {
  const now = new Date()
  const month = now.getMonth() + 1
  return `${now.getFullYear()}-${month < 10 ? `0${month}` : String(month)}`
}

/** 当月某日（1-9 补零）。 */
function dayInCurrentMonth(day: number): string {
  return `${currentMonthPrefix()}-${day < 10 ? `0${day}` : String(day)}`
}

/** 上一个自然月前缀（构造「缓存月份不符」用）。 */
function previousMonthPrefix(): string {
  const now = new Date()
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  const month = prev.getMonth() + 1
  return `${prev.getFullYear()}-${month < 10 ? `0${month}` : String(month)}`
}

/** 让首段 Promise 链跑完（与既有 ledgerData 测试同款节奏）。 */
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

describe('首段失败 + 缓存命中：走 ready 态 + stale 标记', () => {
  it('缓存命中 → stale=true、loaded=true、error=""、txns 来自缓存', async () => {
    // 预置一份当月缓存（昨天写入，未过期）。
    const prefix = currentMonthPrefix()
    writeTxnWindowCache(LEDGER_ID, prefix, [
      makeTxn(101, dayInCurrentMonth(3)),
      makeTxn(102, dayInCurrentMonth(7)),
    ])
    // 断网：账户腿失败 ⇒ 首段整体失败。
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    expect(data.error).toBe('')
    expect(data.loaded).toBe(true)
    expect(data.stale).toBe(true)
    expect(data.loading).toBe(false)
    expect(data.txns.map((txn) => txn.id).sort()).toEqual([101, 102])
    // 该月登记为已拉窗口，页面不会卡在聚合骨架屏。
    expect(data.hasMonthWindow(prefix)).toBe(true)
  })

  it('缓存命中后真实请求成功 → stale 复位为 false 且缓存被覆盖写', async () => {
    const prefix = currentMonthPrefix()
    writeTxnWindowCache(LEDGER_ID, prefix, [makeTxn(101, dayInCurrentMonth(3))])
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()
    expect(data.stale).toBe(true)

    // 恢复网络后重试：本次成功，应以服务端数据为准并清掉 stale。
    h.accountList.mockResolvedValue(accountRes([makeAccount(1)]))
    h.txnListPage.mockResolvedValue(txnPage([makeTxn(201, dayInCurrentMonth(9))]))
    h.txnList.mockResolvedValue(txnRes([makeTxn(201, dayInCurrentMonth(9))]))
    await data.reload()
    await settle()

    expect(data.stale).toBe(false)
    expect(data.error).toBe('')
    expect(data.loaded).toBe(true)
    expect(data.txns.map((txn) => txn.id)).toEqual([201])
    expect(readTxnWindowCache(LEDGER_ID)?.txns.map((row) => row.id)).toEqual([201])
  })
})

describe('首段失败 + 缓存未命中：仍然报错', () => {
  it('无缓存 → error 写入、loaded=false、stale=false', async () => {
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    expect(data.error).toBe('网络错误')
    expect(data.loaded).toBe(false)
    expect(data.stale).toBe(false)
    expect(data.txns).toHaveLength(0)
  })

  it('缓存月份不符（缓存是上个月）→ 按未命中处理，不串月', async () => {
    writeTxnWindowCache(LEDGER_ID, previousMonthPrefix(), [
      makeTxn(301, `${previousMonthPrefix()}-05`),
    ])
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    // 若串月：txns 会是上个月的行 → 页面按当日月前缀过滤后列表空、
    // windowMonths=[上月] → 永远拉不到当月窗口 → 卡在聚合骨架屏。
    expect(data.error).toBe('网络错误')
    expect(data.loaded).toBe(false)
    expect(data.stale).toBe(false)
    expect(data.txns).toHaveLength(0)
    expect(data.hasMonthWindow(currentMonthPrefix())).toBe(false)
  })

  it('缓存已过期（>7 天）→ 按未命中处理，仍然报错', async () => {
    const prefix = currentMonthPrefix()
    localStorage.setItem(
      txnWindowKey(LEDGER_ID),
      JSON.stringify({
        month: prefix,
        savedAt: Date.now() - 8 * 24 * 60 * 60 * 1000,
        txns: [makeTxn(401, dayInCurrentMonth(4))],
      }),
    )
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    expect(data.error).toBe('网络错误')
    expect(data.stale).toBe(false)
    expect(data.txns).toHaveLength(0)
  })
})

describe('首段成功：写入当月窗口缓存', () => {
  it('成功落地后缓存只含当月行，stale=false', async () => {
    const prefix = currentMonthPrefix()
    h.txnListPage.mockResolvedValue(txnPage([makeTxn(501, dayInCurrentMonth(2))]))
    h.txnList.mockResolvedValue(
      txnRes([makeTxn(501, dayInCurrentMonth(2)), makeTxn(502, '2026-10-05')]),
    )

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    expect(data.stale).toBe(false)
    const cache = readTxnWindowCache(LEDGER_ID)
    expect(cache).not.toBeNull()
    expect(cache?.month).toBe(prefix)
    // 只缓存当月行：10 月那条不进当月窗口。
    expect(cache?.txns.map((row) => row.id)).toEqual([501])
  })

  it('无账本（ledgerId=null）时不写缓存也不抛', async () => {
    const session = useSessionStore()
    session.ledgerId = null
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    expect(data.error).not.toBe('')
    expect(localStorage.getItem(txnWindowKey(0))).toBeNull()
  })
})

describe('reset 复位', () => {
  it('reset() 后 stale 归 false', async () => {
    const prefix = currentMonthPrefix()
    writeTxnWindowCache(LEDGER_ID, prefix, [makeTxn(601, dayInCurrentMonth(6))])
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()
    expect(data.stale).toBe(true)

    data.reset()

    expect(data.stale).toBe(false)
  })
})

describe('不写假缓存 / 不回退内存快照', () => {
  it('当月窗口为空 → 不落缓存（空快照会把「加载失败」谎报成「账本是空的」）', async () => {
    // 服务端成功返回，但当月一笔都没有。
    h.txnListPage.mockResolvedValue(txnPage([]))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    expect(data.loaded).toBe(true)
    expect(data.stale).toBe(false)
    expect(readTxnWindowCache(LEDGER_ID)).toBeNull()
    expect(localStorage.getItem(txnWindowKey(LEDGER_ID))).toBeNull()
  })

  it('已有内存快照（loaded=true）时 reload 失败 → 保留旧快照并报错，不用更旧的缓存顶替', async () => {
    const prefix = currentMonthPrefix()
    // 先成功一次：内存快照 = [701]（缓存也写成 [701]）。
    h.txnListPage.mockResolvedValue(txnPage([makeTxn(701, dayInCurrentMonth(4))]))
    h.txnList.mockResolvedValue(txnRes([makeTxn(701, dayInCurrentMonth(4))]))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()
    expect(data.txns.map((txn) => txn.id)).toEqual([701])

    // 再把缓存改成「更旧的一份」并让网络失败：若走了缓存回填，txns 会变成 [999]。
    writeTxnWindowCache(LEDGER_ID, prefix, [makeTxn(999, dayInCurrentMonth(5))])
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))

    await data.reload()
    await settle()

    // SWR：失败保留旧快照 + 出错误提示，绝不回退到缓存。
    expect(data.txns.map((txn) => txn.id)).toEqual([701])
    expect(data.error).toBe('网络错误')
    expect(data.stale).toBe(false)
    expect(data.loaded).toBe(true)
  })
})


/**
 * 修复 4：`persistWindow(prefix, authoritative)` 两态。
 *
 * 「该月确实拉到了且为空」→ 清旧缓存（否则删光交易后离线会「复活」已删除的行）；
 * 「窗口腿失败 / 根本没拿到该月」→ 只写不清（别把上一次的好缓存误删）。
 */
describe('persistWindow 的 authoritative 两态', () => {
  it('authoritative=true：该月确实为空 → 清掉旧缓存', async () => {
    const prefix = currentMonthPrefix()
    // 先在线拉到一笔，缓存写入。
    h.txnListPage.mockResolvedValue(txnPage([makeTxn(701, dayInCurrentMonth(8))]))
    h.txnList.mockResolvedValue(txnRes([makeTxn(701, dayInCurrentMonth(8))]))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()
    expect(readTxnWindowCache(LEDGER_ID)?.txns.map((row) => row.id)).toEqual([701])

    // 用户删光当月交易后刷新：窗口腿成功且为空 → 缓存作废。
    h.txnListPage.mockResolvedValue(txnPage([]))
    h.txnList.mockResolvedValue(txnRes([]))
    await data.reload()
    await settle()

    expect(data.txns).toHaveLength(0)
    expect(readTxnWindowCache(LEDGER_ID)).toBeNull()
  })

  it('authoritative=false：窗口腿失败 + 账户腿成功 → 旧缓存不被误删', async () => {
    const prefix = currentMonthPrefix()
    h.txnListPage.mockResolvedValue(txnPage([makeTxn(801, dayInCurrentMonth(9))]))
    h.txnList.mockResolvedValue(txnRes([makeTxn(801, dayInCurrentMonth(9))]))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()
    expect(readTxnWindowCache(LEDGER_ID)?.txns.map((row) => row.id)).toEqual([801])

    // 只有窗口腿挂掉（账户腿正常）：Promise.all 整体成功，但「该月为空」不可信。
    h.txnListPage.mockRejectedValue(new ApiError(0, '网络错误'))
    await data.reload()
    await settle()

    // 旧缓存必须原样留着——它是目前唯一还能兜底的数据。
    expect(readTxnWindowCache(LEDGER_ID)?.txns.map((row) => row.id)).toEqual([801])
  })
})

/**
 * P2-1：补齐段响应**畸形**时不得当权威。
 *
 * `runFullLoad` 对响应做了防御性解析（缺 `transactions` → 按空数组），那是渲染兜底；
 * 若把「空」同时当成「该月确实为空」，一份好的离线兜底缓存就会被畸形响应（网关返回
 * `{}`、旧 mock 复位）误清掉。权威性必须绑在「形状是否合法」上。
 */
describe('补齐段响应畸形时不得当权威（P2-1）', () => {
  /** 再等一轮宏任务：补齐段是 `setTimeout(0)` 调度的。 */
  async function settleFull(): Promise<void> {
    await settle()
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    })
    await nextTick()
  }

  it('补齐段返回 {}（缺 transactions）→ 缓存仍在', async () => {
    h.txnListPage.mockResolvedValue(txnPage([makeTxn(901, dayInCurrentMonth(3))]))
    // 畸形响应：形状不合法，只按空渲染，不代表「该月为空」。
    h.txnList.mockResolvedValue({} as unknown as TransactionListResponse)

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settleFull()

    expect(data.txns).toHaveLength(0)
    expect(data.fullReady).toBe(true)
    // 关键：缓存不能被这次畸形响应清掉。
    expect(readTxnWindowCache(LEDGER_ID)?.txns.map((row) => row.id)).toEqual([901])
  })

  it('对照：补齐段返回 { transactions: [] }（合法空）→ 缓存被清', async () => {
    h.txnListPage.mockResolvedValue(txnPage([makeTxn(902, dayInCurrentMonth(4))]))
    h.txnList.mockResolvedValue(txnRes([]))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settleFull()

    expect(data.txns).toHaveLength(0)
    expect(readTxnWindowCache(LEDGER_ID)).toBeNull()
  })
})
