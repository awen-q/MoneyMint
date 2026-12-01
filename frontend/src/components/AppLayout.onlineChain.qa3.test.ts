// @vitest-environment jsdom
/**
 * QA3 独立复核（M2 + 架构终审 P1-2）：**网络恢复后必须真的把账本数据重拉一遍**。
 *
 * 实现者 `AppLayout.online.test.ts` 的判据是「`markDirty` 被调用、参数是当前账本」——
 * 那只验证了「信号发出去了」，没验证「有人接、接了会重拉」。中间任何一环断掉
 * （ledgerData 的 watch 没注册、reloadHandler 没注册、dirtyByLedger 分桶 key 不一致、
 * 页面判成 hidden）都会让那 4 条用例继续绿，而线上仍然是永久骨架屏。
 *
 * 本文件走**完整链路**：
 *   离线冷启（窗口缓存回填，`stale=true`、`fullReady=false`、`ensure()` 被 loaded 短路）
 *   → `window.dispatchEvent(new Event('online'))`
 *   → `session.handleOnline()`（清 offline + 重校验会话）
 *   → `markDirty('pull-changes', ledgerId)` → ledgerData 的 watch → `checkAndReload()`
 *   → `reload()` → `runLoad()` 成功 → `stale=false`、快照换成服务端最新、补齐段收尾。
 *
 * 对照组（证明判据不是迁就实现）：只调 `session.handleOnline()`（= 修复前的 onOnline），
 * `stale` 必须**仍然为 true** —— 会话重校验不会碰账本数据。
 */
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/api/errors'
import { writeTxnWindowCache } from '@/core/txnWindowCache'
import { dirtyByLedger } from '@/stores/dataFreshness'
import { useLedgerDataStore } from '@/stores/ledgerData'
import { useSessionStore } from '@/stores/session'
import { useSyncStore } from '@/stores/sync'
import type { AccountView, TransactionView } from '@/api/types'

import AppLayout from './AppLayout.vue'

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
  identityApi: { check: vi.fn().mockResolvedValue({ balanced: true, diffs: [] }) },
  syncApi: { pull: vi.fn().mockResolvedValue({ changes: [] }), push: vi.fn().mockResolvedValue({}) },
  setLedgerIdProvider: h.setLedgerIdProvider,
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/bills' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

vi.mock('@/core/pwa', () => ({
  registerServiceWorker: () => null,
}))

const STUBS = {
  ShellHead: true,
  ShellSidebar: true,
  ShellTabs: true,
  MoreSheet: true,
  RecordSheet: true,
  TagMergeToast: true,
}

const LID = 7

/** 与 `ledgerData` 内部 `naturalMonthPrefix()` 同算法：设备本地自然当月。 */
function currentMonthPrefix(): string {
  const now = new Date()
  const month = now.getMonth() + 1
  return `${now.getFullYear()}-${month < 10 ? `0${month}` : String(month)}`
}

const MONTH = currentMonthPrefix()

const ACCOUNTS: AccountView[] = [
  { id: 1, name: 'Assets:Bank', uuid: 'uuid-bank', type: 'Assets', open_date: '2026-01-01', sort_order: 1 },
  { id: 2, name: 'Expenses:Food', uuid: 'uuid-food', type: 'Expenses', open_date: '2026-01-01', sort_order: 2 },
]

function txnOf(id: number, description: string): TransactionView {
  return {
    id,
    uuid: `t-${id}`,
    date: `${MONTH}-05`,
    flag: '*',
    description,
    created_by_name: '阿文',
    postings: [
      { account_id: 2, account: 'Expenses:Food', commodity: 'CNY', amount: '10.00' },
      { account_id: 1, account: 'Assets:Bank', commodity: 'CNY', amount: '-10.00' },
    ],
  }
}

/** 离线缓存里那一份（旧数据）。 */
const CACHED_TXNS: TransactionView[] = [txnOf(900, '离线缓存里的旧账')]
/** 网络恢复后服务端的最新数据（比缓存多一笔）。 */
const FRESH_TXNS: TransactionView[] = [txnOf(901, '服务端最新一笔'), txnOf(902, '服务端第二笔')]

let pinia: ReturnType<typeof createPinia>
let session: ReturnType<typeof useSessionStore>
let data: ReturnType<typeof useLedgerDataStore>

/** 逐 tick 推进：watch(pre) → Promise 链 → setTimeout(0) 的补齐段调度。 */
async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await flushPromises()
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    })
  }
  await flushPromises()
}

function networkDown(): Error {
  return new ApiError(0, '网络连接失败', { code: 'network_error' })
}

function markAuthenticated(): void {
  session.status = 'authenticated'
  session.user = {
    id: 1,
    username: 'awen',
    display_name: '阿文',
    role: '',
    is_admin: false,
    must_change_password: false,
  }
  session.ledgers = [{ id: LID, name: '家庭账本', role: 'owner', opening_date: '2026-01-01' }]
  session.ledgerId = LID
  session.offline = true
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  localStorage.clear()
  for (const fn of Object.values(h)) {
    fn.mockReset()
  }
  for (const key of Object.keys(dirtyByLedger)) {
    delete dirtyByLedger[Number(key)]
  }
  h.accountList.mockResolvedValue({ accounts: ACCOUNTS })
  h.txnList.mockResolvedValue({ transactions: FRESH_TXNS })
  h.txnListPage.mockResolvedValue({ transactions: FRESH_TXNS })
  h.me.mockResolvedValue({
    user: {
      id: 1,
      username: 'awen',
      display_name: '阿文',
      role: '',
      is_admin: false,
      must_change_password: false,
    },
  })
  h.ledgerList.mockResolvedValue({
    ledgers: [{ id: LID, name: '家庭账本', role: 'owner', opening_date: '2026-01-01' }],
  })

  session = useSessionStore()
  markAuthenticated()
  // data 必须在这里创建：它的 `watch(dirtyByLedger[...])` 只在 store 实例化后存在。
  data = useLedgerDataStore()
  vi.spyOn(useSyncStore(), 'bootstrap').mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 造出「离线冷启」现场：先写一份当月窗口缓存，再让首段请求全线断网，
 * 然后跑真实的 `ensure()` —— 由 `runLoad` 的 catch 分支 `restoreFromCache` 回填。
 */
async function coldStartOffline(): Promise<void> {
  writeTxnWindowCache(LID, MONTH, CACHED_TXNS)
  h.accountList.mockRejectedValueOnce(networkDown())
  h.txnListPage.mockRejectedValueOnce(networkDown())
  await data.ensure()
  await settle(2)
}

describe('M2 全链路：网络恢复 → 真的重拉账本数据', () => {
  it('离线冷启回填（stale=true）→ window online → stale 复位且快照换成服务端最新', async () => {
    await coldStartOffline()
    // 现场确认：缓存回填成功，页面此刻显示的是旧数据 + 「离线缓存」提示条。
    expect(data.loaded).toBe(true)
    expect(data.stale).toBe(true)
    expect(data.fullReady).toBe(false)
    expect(data.txns.map((t) => t.description)).toEqual(['离线缓存里的旧账'])

    const wrapper = mount(AppLayout, { global: { plugins: [pinia], stubs: STUBS } })
    await settle(2)
    // 会话层离线横幅在恢复前是可见的。
    expect(wrapper.findAll('.layout__offline')).toHaveLength(1)

    window.dispatchEvent(new Event('online'))
    await settle()

    // 会话恢复。
    expect(session.isOffline).toBe(false)
    expect(wrapper.findAll('.layout__offline')).toHaveLength(0)
    // **数据也恢复**：stale 复位 + 快照是服务端最新（不是缓存那份）。
    expect(data.stale).toBe(false)
    expect(data.loaded).toBe(true)
    expect(data.txns.map((t) => t.description).sort()).toEqual([
      '服务端最新一笔',
      '服务端第二笔',
    ])
    // 补齐段也跑了：统计页据此脱离骨架屏（离线时 fullReady=false + loaded=true 是死锁态）。
    expect(data.fullReady).toBe(true)
  })

  it('对照组：只调 session.handleOnline()（= 修复前的 onOnline）→ stale 仍为 true', async () => {
    await coldStartOffline()
    expect(data.stale).toBe(true)

    // 修复前 `onOnline` 就只做这一件事：重校验会话，不碰账本数据。
    await session.handleOnline()
    await settle(2)

    expect(session.isOffline).toBe(false)
    // 关键：没有人打脏标记 → 没有任何一次 reload → 缓存快照与提示条全部滞留。
    expect(data.stale).toBe(true)
    expect(data.fullReady).toBe(false)
    expect(data.txns.map((t) => t.description)).toEqual(['离线缓存里的旧账'])
  })

  it('恢复后重拉失败（还是断网）→ stale 复位、写 error（不谎称「离线缓存」）', async () => {
    await coldStartOffline()
    expect(data.stale).toBe(true)

    // 恢复事件之后网络其实没通：重拉再次失败。
    h.accountList.mockRejectedValue(networkDown())
    h.txnListPage.mockRejectedValue(networkDown())
    h.ledgerList.mockRejectedValue(networkDown())

    mount(AppLayout, { global: { plugins: [pinia], stubs: STUBS } })
    await settle(2)
    window.dispatchEvent(new Event('online'))
    await settle()

    // `restoreFromCache` 对 loaded=true 早退 → 走 error 分支，且 stale 必须清掉：
    // 否则页面会同时挂「离线中」与「加载失败」两条横幅，且前者是假话。
    expect(data.stale).toBe(false)
    expect(data.error).not.toBe('')
  })
})
