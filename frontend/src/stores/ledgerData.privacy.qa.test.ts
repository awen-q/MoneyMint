// @vitest-environment jsdom
/**
 * 独立 QA 攻击用例（P0-3 / B 回填策略）——隐私残留与「不可信数据回填」。
 *
 * 攻击面不在正常路径，而在**信任边界**：
 * 1. **登出后是否还留着上一个用户的交易明文**（家庭共享设备场景）。
 *    期望：登出即清。现状：`markGuest()` 只清 session 快照，窗口缓存原封不动。
 * 2. **同步引擎 quarantine（服务端账本被还原 → 本地库世代重置）之后**，
 *    窗口缓存里那份「还原前」的快照是否会被当成可信数据回填。
 *    期望：quarantine 意味着本地数据已不可信，缓存必须一起清。
 * 3. **反向对照**（应当成立的守卫，用来证明上面两条不是「测试写错」）：
 *    - 切账本后不会串账本（缓存按 ledgerId 隔离）；
 *    - reload 失败不回退内存快照（`loaded` 守卫）；
 *    - 缓存月份与页面月份不一致时拒绝回填。
 *
 * 红色用例 = 缺陷（data 来源见文件末尾注释）：本文件里 2 条会失败，
 * 分别是「登出残留」与「quarantine 后回填」。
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
import { MemorySyncStore } from '@/core/sync/localStore'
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

function currentMonthPrefix(): string {
  const now = new Date()
  const month = now.getMonth() + 1
  return `${now.getFullYear()}-${month < 10 ? `0${month}` : String(month)}`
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

function accountRes(accounts: AccountView[]): AccountListResponse {
  return { accounts }
}

function txnRes(transactions: TransactionView[]): TransactionListResponse {
  return { transactions }
}

function txnPage(transactions: TransactionView[]): TransactionListPage {
  return { transactions }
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
  h.logout.mockResolvedValue(undefined)
})

describe('攻击 A：登出后的交易明文残留（家庭共享设备）', () => {
  it('登出后 localStorage 仍留有上月账单明文：日期 / 备注 / 金额 / 账户名', async () => {
    const prefix = currentMonthPrefix()
    // 先走一次正常在线装载，让缓存被真实写入（不是手工塞）。
    h.txnListPage.mockResolvedValue(
      txnPage([makeTxn(101, dayInCurrentMonth(3), '牙科诊所·转账给妈妈')]),
    )
    h.txnList.mockResolvedValue(txnRes([makeTxn(101, dayInCurrentMonth(3), '牙科诊所·转账给妈妈')]))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    const rawBefore = localStorage.getItem(txnWindowKey(LEDGER_ID))
    expect(rawBefore).toContain('牙科诊所·转账给妈妈')
    expect(rawBefore).toContain('-88.00')
    expect(rawBefore).toContain('Assets:A1')

    // 用户点「退出登录」。
    await session.logout()
    expect(session.status).toBe('guest')

    // 会话快照必须已被清（这一条现状是合规的，用来对照）。
    expect(localStorage.getItem('fambean.session_snapshot')).toBeNull()

    // 交易窗口缓存：期望登出即清（本地数据属于上一个登录用户）。
    // 现状：仍然存在 → 同一台设备换人登录前，任何人打开 DevTools 都能读到全文。
    expect(localStorage.getItem(txnWindowKey(LEDGER_ID))).toBeNull()
    expect(readTxnWindowCache(LEDGER_ID)).toBeNull()
  })

  it('对照：登出后 ledgerId 置空，因此下一个用户不会「自动」看到上一用户的账单（应用层无串号）', async () => {
    const prefix = currentMonthPrefix()
    writeTxnWindowCache(LEDGER_ID, prefix, [makeTxn(201, dayInCurrentMonth(9), '上一个用户的账')])

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await session.logout()
    await settle()

    // ledgerId 为 null → restoreFromCache 的 `ledgerId === null` 守卫直接返回 false，
    // 所以**界面**不会把上一用户的缓存渲染出来；问题只在存储层残留（见上一条）。
    expect(session.ledgerId).toBeNull()
    expect(data.txns).toHaveLength(0)
  })
})

describe('攻击 B：quarantine（库世代重置）后仍回填旧快照', () => {
  it('引擎 quarantine 之后离线冷启：还原前的交易被当成「上次同步」回填', async () => {
    const prefix = currentMonthPrefix()
    // 还原前写下的当月快照（里面是「已作废账本」的行）。
    writeTxnWindowCache(LEDGER_ID, prefix, [
      makeTxn(901, dayInCurrentMonth(5), '还原前的老账（服务端已不存在）'),
    ])

    // 服务端实例 id 变化 → 引擎走 quarantineAndReset（src/core/sync/engine.ts:533 是
    // 生产代码里唯一的调用点）：本地账户 / 交易 / 标签意图全部清空，pending 转 dead。
    // 注意它**没有**任何 localStorage 侧动作 —— 这里用真实 MemorySyncStore 跑一遍。
    const local = new MemorySyncStore()
    await local.quarantineAndReset(LEDGER_ID, 'brand-new-instance')

    // quarantine 之后：网络失败冷启（离线）。
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    // 期望：本地数据已不可信（同一份数据在 IDB 里被清空了），缓存也必须视为作废，
    // 走「加载失败 + 可重试」，而不是把还原前的行冒充成离线快照。
    // 现状：restoreFromCache 命中 → txns 被填成 901、stale=true。
    expect(data.txns).toHaveLength(0)
    expect(data.stale).toBe(false)
    expect(data.error).not.toBe('')
    // 缓存本身也应被清（否则每次离线冷启都会命中同一份脏数据）。
    expect(readTxnWindowCache(LEDGER_ID)).toBeNull()
  })
})

describe('对照：这几条守卫确实成立（证明上面的红色不是测试写错）', () => {  it('切账本不串账本：账本 7 的当月缓存不会在账本 8 上命中', async () => {
    const prefix = currentMonthPrefix()
    writeTxnWindowCache(LEDGER_ID, prefix, [makeTxn(301, dayInCurrentMonth(4), '账本7的行')])
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))

    const session = useSessionStore()
    session.ledgerId = 8 // 另一个账本
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()

    expect(data.error).toBe('网络错误')
    expect(data.loaded).toBe(false)
    expect(data.txns).toHaveLength(0)
  })

  it('reset() 后 loaded=false，但网络失败 + 上一账本缓存 → 仍不串账本（键按 ledgerId 隔离）', async () => {
    const prefix = currentMonthPrefix()
    writeTxnWindowCache(7, prefix, [makeTxn(401, dayInCurrentMonth(6), '账本7的行')])
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))

    const session = useSessionStore()
    session.ledgerId = 7
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()
    // 首次失败 + 有缓存 → 走缓存：loaded=true / error='' / stale=true（页面走 ready 态）。
    expect(data.loaded).toBe(true)
    expect(data.error).toBe('')
    expect(data.stale).toBe(true) // 账本 7 命中缓存

    // 切到账本 8：watch 触发 reset() → loaded=false、stale=false。
    session.ledgerId = 8
    await settle()
    expect(data.loaded).toBe(false)
    expect(data.stale).toBe(false)
    // 账本 8 没有缓存 → 如实报错，不拿账本 7 的行顶替。
    expect(data.error).toBe('网络错误')
    expect(data.txns).toHaveLength(0)
  })

  it('reload 失败保留内存快照 + 报错，但不回退到更旧的缓存（SWR）', async () => {
    const prefix = currentMonthPrefix()
    h.txnListPage.mockResolvedValue(txnPage([makeTxn(501, dayInCurrentMonth(2), '内存里的行')]))
    h.txnList.mockResolvedValue(txnRes([makeTxn(501, dayInCurrentMonth(2), '内存里的行')]))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()
    expect(data.txns.map((txn) => txn.id)).toEqual([501])

    // 缓存被改成更旧的一份 + 网络失败。
    writeTxnWindowCache(LEDGER_ID, prefix, [makeTxn(999, dayInCurrentMonth(3), '缓存里的旧行')])
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))

    await data.reload()
    await settle()

    expect(data.txns.map((txn) => txn.id)).toEqual([501])
    expect(data.error).toBe('网络错误')
    expect(data.stale).toBe(false)
  })
})

/**
 * 攻击 C（P2，**已在本轮修复**）：空窗口不落缓存 → 删除交易后缓存不刷新。
 *
 * `persistWindow()` 原本对 `rows.length === 0` 直接 return，理由是对的：空快照会把
 * 「加载失败」谎报成「账本是空的」。但副作用是：用户把当月交易**删光**后缓存不刷新，
 * 下次离线冷启动这些**已删除**的交易会带着「离线缓存」横幅复活。
 *
 * 修复方式：`persistWindow(prefix, authoritative)` —— 只有「该月确实拉到了」才把
 * 空结果当真并清旧键；窗口腿失败（`windowPage === null`）时只写不清，避免误删好缓存。
 * 本条原先固化的是缺陷现状（当时注释里就写好了「改成 toBeNull」的翻面条件），
 * 现在按同一口径翻成修复后的期望。
 */
describe('攻击 C（已修复）：删除当月交易后缓存被清、离线不再复活已删除的行', () => {
  it('当月交易删空后缓存被清；离线冷启如实报错，而不是渲染已删除的行', async () => {
    const prefix = currentMonthPrefix()
    h.txnListPage.mockResolvedValue(txnPage([makeTxn(601, dayInCurrentMonth(4), '记错要删掉的账')]))
    h.txnList.mockResolvedValue(txnRes([makeTxn(601, dayInCurrentMonth(4), '记错要删掉的账')]))

    const session = useSessionStore()
    session.ledgerId = LEDGER_ID
    const data = useLedgerDataStore()
    await data.ensure()
    await settle()
    expect(readTxnWindowCache(LEDGER_ID)?.txns.map((row) => row.id)).toEqual([601])

    // 用户把当月这笔删掉 → 刷新后当月为空。
    h.txnListPage.mockResolvedValue(txnPage([]))
    h.txnList.mockResolvedValue(txnRes([]))
    await data.reload()
    await settle()
    expect(data.txns).toHaveLength(0)

    // 该月确实拉到了、而且确实为空 → 旧缓存必须作废（不再留已删除的行）。
    expect(readTxnWindowCache(LEDGER_ID)).toBeNull()

    // 离线冷启：没有可回填的缓存 → 如实出「加载失败（可重试）」，
    // 既不会把已删除的行复活，也不会谎报「本账本是空的」。
    data.reset()
    h.accountList.mockRejectedValue(new ApiError(0, '网络错误'))
    await data.ensure()
    await settle()

    expect(data.stale).toBe(false)
    expect(data.loaded).toBe(false)
    expect(data.error).not.toBe('')
    expect(data.txns).toHaveLength(0)
  })
})
