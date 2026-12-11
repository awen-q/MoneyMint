// @vitest-environment jsdom
/**
 * 独立 QA 攻击用例（P0-3 / A 会话中途断网识别）——**事件监听的注册与注销**。
 *
 * 背景：`AppLayout.vue` 新增了两个监听（`window offline` → `session.markOffline()`、
 * `document visibilitychange` → `session.handleOnline()`），但全仓没有任何用例
 * 挂载过 `AppLayout`（`DesktopLayout.test.ts` 只做 CSS 文本断言），因此
 * **「监听是否真的注册 / 卸载是否真的注销」此前零覆盖**。
 *
 * 本文件补上这部分，并顺带钉住两条容易退化的语义：
 * - `visibilityState === 'hidden'` 时**不得**触发重校验（否则每次切走都打一次接口）；
 * - `status === 'loading'`（bootstrap 进行中）时 `markOffline()` 必须 noop，
 *   且 bootstrap 成功后 offline 恒为 false、离线横幅不出现（避免登录页/首启误报离线）。
 *
 * 原 AppLayout.online.test.ts，2026-12-11 合并（用例逐条搬运，断言零改动）。 *
 * 原 AppLayout.onlineChain.qa3.test.ts，2026-12-11 合并（用例逐条搬运，断言零改动）。
 */

import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSessionStore } from '@/stores/session'
import { useSyncStore } from '@/stores/sync'
import AppLayout from './AppLayout.vue'
import { dirtyByLedger } from '@/stores/dataFreshness'
import { ApiError } from '@/api/errors'
import { writeTxnWindowCache } from '@/core/txnWindowCache'
import { useLedgerDataStore } from '@/stores/ledgerData'
import type { AccountView, TransactionView } from '@/api/types'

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
  push: vi.fn(),
  replace: vi.fn(),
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
  useRouter: () => ({ push: h.push, replace: h.replace }),
}))

/** 不注册真实 SW（jsdom 没有 navigator.serviceWorker）。 */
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

let pinia: ReturnType<typeof createPinia>
let session: ReturnType<typeof useSessionStore>

/** 造一个「已登录」的 session 视图态（不走网络）。 */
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
  session.ledgers = [{ id: 7, name: '家庭账本', role: 'owner', opening_date: '2026-01-01' }]
  session.ledgerId = 7
  session.offline = false
}

function mountLayout(): ReturnType<typeof mount> {
  return mount(AppLayout, { global: { plugins: [pinia], stubs: STUBS } })
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', {
    value: state,
    configurable: true,
  })
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  localStorage.clear()
  for (const fn of Object.values(h)) {
    fn.mockReset()
  }
  h.me.mockResolvedValue({ user: null })
  h.ledgerList.mockResolvedValue({ ledgers: [] })
  session = useSessionStore()
  // AppLayout 挂载时会 `void sync.bootstrap()`：桩掉，避免在 jsdom 里建 IndexedDB。
  vi.spyOn(useSyncStore(), 'bootstrap').mockResolvedValue(undefined)
  setVisibility('visible')
})

afterEach(() => {
  vi.restoreAllMocks()
  setVisibility('visible')
})

describe('攻击 1：window offline 监听真的注册 / 卸载后真的注销', () => {
  it('挂载后 window offline → session.markOffline() 生效（offline 变 true）', async () => {
    markAuthenticated()
    const wrapper = mountLayout()
    await flushPromises()

    expect(session.offline).toBe(false)
    window.dispatchEvent(new Event('offline'))

    expect(session.offline).toBe(true)
    expect(session.isOffline).toBe(true)
    // 离线横幅（布局层）随 isOffline 出现。
    await flushPromises()
    expect(wrapper.find('.layout__offline').exists()).toBe(true)
    wrapper.unmount()
  })

  it('卸载后再收到 window offline → 不得再改 store（监听已注销）', async () => {
    markAuthenticated()
    const wrapper = mountLayout()
    await flushPromises()
    wrapper.unmount()

    session.offline = false
    window.dispatchEvent(new Event('offline'))

    expect(session.offline).toBe(false)
  })

  it('卸载后 visibilitychange / online 也都已注销（对称注销，无泄漏）', async () => {
    markAuthenticated()
    const handleOnline = vi.spyOn(session, 'handleOnline').mockResolvedValue(undefined)
    const wrapper = mountLayout()
    await flushPromises()
    wrapper.unmount()

    session.offline = true
    window.dispatchEvent(new Event('online'))
    document.dispatchEvent(new Event('visibilitychange'))

    expect(handleOnline).not.toHaveBeenCalled()
  })
})

describe('攻击 2：visibilitychange 的触发条件', () => {
  it('visible 时回前台 → 调 handleOnline()（iOS 上 online 事件不可靠的兜底）', async () => {
    markAuthenticated()
    session.offline = true
    const handleOnline = vi.spyOn(session, 'handleOnline').mockResolvedValue(undefined)
    const wrapper = mountLayout()
    await flushPromises()

    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))

    expect(handleOnline).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('hidden 时不得触发重校验（否则每次切走都打一次 me()/ledgers）', async () => {
    markAuthenticated()
    session.offline = true
    const handleOnline = vi.spyOn(session, 'handleOnline').mockResolvedValue(undefined)
    const wrapper = mountLayout()
    await flushPromises()

    setVisibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))

    expect(handleOnline).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('攻击 3：markOffline 的边界（loading 态 / guest 态）', () => {
  it('status=loading 时 markOffline 必须 noop', () => {
    session.status = 'loading'
    session.user = null
    session.offline = false

    session.markOffline()

    expect(session.offline).toBe(false)
  })

  it('status=loading 期间断网事件被吞掉后，bootstrap 成功 → offline 仍 false、横幅不出现', async () => {
    // 这正是「bootstrap 进行中断网」的真实时序：offline 事件先到（noop），
    // 随后 me() + ledgers 成功 → 代码把 offline 置回 false。
    session.status = 'loading'
    session.user = null
    session.offline = false
    session.markOffline() // noop
    expect(session.offline).toBe(false)

    // 模拟 bootstrap 成功后的终态。
    markAuthenticated()
    const wrapper = mountLayout()
    await flushPromises()

    expect(session.offline).toBe(false)
    expect(wrapper.find('.layout__offline').exists()).toBe(false)
    wrapper.unmount()
  })

  it('guest 态 markOffline noop（登录页不该出现离线横幅）', () => {
    session.status = 'guest'
    session.user = null
    session.offline = false

    session.markOffline()

    expect(session.offline).toBe(false)
    expect(session.isOffline).toBe(false)
  })
})

describe('AppLayout.online.test.ts（2026-12-11 合并）', () => {
const STUBS = {
  ShellHead: true,
  ShellSidebar: true,
  ShellTabs: true,
  MoreSheet: true,
  RecordSheet: true,
  TagMergeToast: true,
}

let pinia: ReturnType<typeof createPinia>
let session: ReturnType<typeof useSessionStore>

/** 已登录 + 已选账本（ledgerId = 7）。 */
function markAuthenticated(ledgerId: number | null = 7): void {
  session.status = 'authenticated'
  session.user = {
    id: 1,
    username: 'awen',
    display_name: '阿文',
    role: '',
    is_admin: false,
    must_change_password: false,
  }
  session.ledgers =
    ledgerId === null
      ? []
      : [{ id: ledgerId, name: '家庭账本', role: 'owner', opening_date: '2026-01-01' }]
  session.ledgerId = ledgerId
  session.offline = true
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', {
    value: state,
    configurable: true,
  })
}

function mountLayout(): ReturnType<typeof mount> {
  return mount(AppLayout, { global: { plugins: [pinia], stubs: STUBS } })
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  localStorage.clear()
  for (const fn of Object.values(h)) {
    fn.mockReset()
  }
  h.me.mockResolvedValue({ user: null })
  h.ledgerList.mockResolvedValue({ ledgers: [] })
  // 置脏表是模块级单例：清空，避免用例间串味。
  for (const key of Object.keys(dirtyByLedger)) {
    delete dirtyByLedger[Number(key)]
  }
  session = useSessionStore()
  vi.spyOn(useSyncStore(), 'bootstrap').mockResolvedValue(undefined)
  // handleOnline 走真实实现会打 me()/ledgers；这里桩掉，只验「是否打脏 + 账本 id」。
  vi.spyOn(session, 'handleOnline').mockResolvedValue(undefined)
  setVisibility('visible')
})

afterEach(() => {
  vi.restoreAllMocks()
  setVisibility('visible')
})

describe('M2：恢复网络后触发账本数据刷新', () => {
  it('window online → markDirty(pull-changes, 当前账本)', async () => {
    markAuthenticated(7)
    const wrapper = mountLayout()
    await flushPromises()

    window.dispatchEvent(new Event('online'))
    await flushPromises()

    const mark = dirtyByLedger[7]
    expect(mark).toBeDefined()
    expect(mark.reason).toBe('pull-changes')
    expect(mark.version).toBeGreaterThan(0)
    wrapper.unmount()
  })

  it('回前台（visible）→ 同样打脏（iOS 上 online 事件不可靠的兜底）', async () => {
    markAuthenticated(7)
    const wrapper = mountLayout()
    await flushPromises()

    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()

    expect(dirtyByLedger[7]?.reason).toBe('pull-changes')
    wrapper.unmount()
  })

  it('未选账本（ledgerId=null）→ 不打脏，也不污染 NO_LEDGER 桶', async () => {
    markAuthenticated(null)
    const wrapper = mountLayout()
    await flushPromises()

    window.dispatchEvent(new Event('online'))
    await flushPromises()

    expect(Object.keys(dirtyByLedger)).toHaveLength(0)
    wrapper.unmount()
  })

  it('hidden 时不打脏（切走后台不该触发数据重拉）', async () => {
    markAuthenticated(7)
    const wrapper = mountLayout()
    await flushPromises()

    setVisibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()

    expect(Object.keys(dirtyByLedger)).toHaveLength(0)
    wrapper.unmount()
  })
})
})

describe('AppLayout.onlineChain.qa3.test.ts（2026-12-11 合并）', () => {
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
})
