// @vitest-environment jsdom
/**
 * AppLayout 网络恢复后的数据刷新（P0-3 架构终审阻塞项 M2）。
 *
 * 背景：`onOnline` 原本只 `session.handleOnline()`（重校验**会话**），没有任何东西
 * 触发账本数据重拉。后果三条：
 * 1. 「离线中」横幅在网络恢复后常驻（`stale` 只在 `runLoad` 成功时复位）；
 * 2. 离线冷启后切统计页 → `loaded=true` 但 `fullReady=false` → `StatsView` 判 loading，
 *    而 `ensure()` 被 loaded 短路、重试按钮只在 error 态出现 → 永久骨架屏且无 UI 出口；
 * 3. 窗口缓存一直不刷新。
 *
 * 本文件钉住：恢复网络 / 回前台 → 对当前账本 `markDirty('pull-changes', ledgerId)`；
 * 未选账本时不打脏标记（否则只污染 NO_LEDGER 桶）。
 */
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { dirtyByLedger } from '@/stores/dataFreshness'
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
