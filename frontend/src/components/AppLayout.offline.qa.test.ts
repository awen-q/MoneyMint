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
 */
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSessionStore } from '@/stores/session'
import { useSyncStore } from '@/stores/sync'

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
