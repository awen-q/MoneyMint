// @vitest-environment jsdom
/**
 * P1 离线读兜底 / T02：设置页默认账户行的四态行为（AC-S7）。
 *
 * 核心回归：旧实现在网络失败时把 accounts 清空，四个默认账户位全部误报
 * 「（已删除）」。本文件锁死「只有网络权威态才能判已删除」，并覆盖离线
 * 本地命中 / 本地无数据 / 未加载 / 加载失败重试四条支线。
 *
 * 沿用项目视图测试惯例：vi.hoisted 暴露可变 mock 状态，pinia store 用
 * vi.mock 替换（本页只在网络失败时按需取 sync store）。
 */
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AccountView } from '@/api/types'
import type { LocalAccount } from '@/core/sync/models'
import { writeDefaultAccounts } from '@/core/storage'

import SettingsView from './SettingsView.vue'

const h = vi.hoisted(() => ({
  accountList: vi.fn(),
  getCachedAccounts: vi.fn(),
  registration: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useRoute: () => ({ query: {}, params: {} }),
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.accountList },
  settingsApi: {
    registration: h.registration,
    setRegistration: vi.fn(),
  },
}))

vi.mock('@/stores/session', () => ({
  useSessionStore: () => ({
    ledgerId: 7,
    ledgerName: '家用账本',
    ledgers: [{ id: 7, role: 'owner' }],
    user: { id: 1, username: 'boss', display_name: '老板', role: 'owner', is_admin: true },
    logout: vi.fn().mockResolvedValue(undefined),
  }),
}))

vi.mock('@/stores/sync', () => ({
  useSyncStore: () => ({ getCachedAccounts: h.getCachedAccounts }),
}))

const NETWORK_ACCOUNT: AccountView = {
  id: 1,
  uuid: 'uuid-cash',
  name: 'Assets:Cash',
  display_name: '招商储蓄',
  type: 'Assets',
  open_date: '2026-01-01',
  sort_order: 0,
}

const LOCAL_ACCOUNT: LocalAccount = {
  uuid: 'uuid-cash',
  name: 'Assets:Cash',
  display_name: '本地现金',
  type: 'Assets',
  open_date: '2026-01-01',
  sort_order: 0,
}

function mountView(): VueWrapper {
  return mount(SettingsView, { global: { stubs: { AppVersionCard: true } } })
}

/** 第一条默认账户行（DEFAULT_ACCOUNT_KINDS[0] = expense）。 */
function firstDefaultRow(wrapper: VueWrapper) {
  return wrapper.find('.set__defaults dd')
}

/** script setup 的 ref 在 VTU 的开发态 vm 代理上可读，用于断言 finally 已置位。 */
function accountsLoadedOf(wrapper: VueWrapper): boolean {
  return (wrapper.vm as unknown as { accountsLoaded: boolean }).accountsLoaded === true
}

beforeEach(() => {
  localStorage.clear()
  // 默认账户位只存 uuid：账本 7 的支出位指向 uuid-cash。
  writeDefaultAccounts(7, { expense: 'uuid-cash' })
  h.accountList.mockReset()
  h.accountList.mockResolvedValue({ accounts: [NETWORK_ACCOUNT] })
  h.getCachedAccounts.mockReset()
  h.getCachedAccounts.mockResolvedValue([])
  h.registration.mockReset()
  h.registration.mockResolvedValue({ enabled: true })
})

describe('设置页默认账户：网络权威态', () => {
  it('网络命中 uuid → 显示账户名，无「已删除」/ set__missing', async () => {
    const wrapper = mountView()
    await flushPromises()

    const row = firstDefaultRow(wrapper)
    expect(row.text()).toContain('招商储蓄')
    expect(row.text()).not.toContain('离线未确认')
    expect(wrapper.text()).not.toContain('已删除')
    expect(row.classes()).not.toContain('set__missing')
    expect(h.getCachedAccounts).not.toHaveBeenCalled()
    expect(accountsLoadedOf(wrapper)).toBe(true)
    wrapper.unmount()
  })

  it('网络未命中 uuid → 「（已删除）」+ set__missing（权威判定）', async () => {
    h.accountList.mockResolvedValue({ accounts: [] })
    const wrapper = mountView()
    await flushPromises()

    const row = firstDefaultRow(wrapper)
    expect(row.text()).toContain('已删除')
    expect(row.classes()).toContain('set__missing')
    expect(h.getCachedAccounts).not.toHaveBeenCalled()
    expect(accountsLoadedOf(wrapper)).toBe(true)
    wrapper.unmount()
  })

  it('网络 200 空数组是权威空态：即使本地有快照也不读缓存', async () => {
    h.accountList.mockResolvedValue({ accounts: [] })
    h.getCachedAccounts.mockResolvedValue([LOCAL_ACCOUNT])
    const wrapper = mountView()
    await flushPromises()

    expect(firstDefaultRow(wrapper).text()).toContain('已删除')
    expect(h.getCachedAccounts).not.toHaveBeenCalled()
    expect(accountsLoadedOf(wrapper)).toBe(true)
    wrapper.unmount()
  })
})

describe('设置页默认账户：离线兜底态', () => {
  it('离线 + 本地命中 → 显示缓存名 + 「离线未确认」，无 set__missing、无「已删除」', async () => {
    h.accountList.mockRejectedValue(new Error('offline'))
    h.getCachedAccounts.mockResolvedValue([LOCAL_ACCOUNT])
    const wrapper = mountView()
    await flushPromises()

    const row = firstDefaultRow(wrapper)
    expect(row.text()).toContain('本地现金')
    expect(row.text()).toContain('离线未确认')
    expect(wrapper.text()).not.toContain('已删除')
    expect(row.classes()).not.toContain('set__missing')
    expect(row.attributes('data-offline-unverified')).toBe('true')
    // 页内恰好一条本地数据说明，且不是整页离线横幅。
    expect(wrapper.findAll('.js-offline-local-only')).toHaveLength(1)
    expect(wrapper.text()).toContain('离线仅显示本地已有数据')
    expect(accountsLoadedOf(wrapper)).toBe(true)
    wrapper.unmount()
  })

  it('离线 + 本地无数据 → 「离线未确认」占位，禁止「已删除」/ set__missing', async () => {
    h.accountList.mockRejectedValue(new Error('offline'))
    h.getCachedAccounts.mockResolvedValue([])
    const wrapper = mountView()
    await flushPromises()

    const row = firstDefaultRow(wrapper)
    expect(row.text()).toContain('离线未确认')
    expect(row.text()).not.toContain('已删除')
    expect(row.classes()).not.toContain('set__missing')
    expect(wrapper.findAll('.js-offline-local-only')).toHaveLength(1)
    expect(accountsLoadedOf(wrapper)).toBe(true)
    wrapper.unmount()
  })
})

describe('设置页默认账户：未加载与失败态', () => {
  it('未加载 → 专用「正在读取默认账户…」态，不渲染默认行、不伪装空态', async () => {
    let resolveList: ((value: { accounts: AccountView[] }) => void) | null = null
    h.accountList.mockImplementation(
      () =>
        new Promise<{ accounts: AccountView[] }>((resolve) => {
          resolveList = resolve
        }),
    )
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.text()).toContain('正在读取默认账户')
    expect(wrapper.find('.set__defaults').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('已删除')
    expect(resolveList).not.toBeNull()

    // 请求回来后必须收口到权威态，不能卡在「读取中」。
    resolveList!({ accounts: [NETWORK_ACCOUNT] })
    await flushPromises()
    expect(wrapper.find('.set__defaults').exists()).toBe(true)
    expect(accountsLoadedOf(wrapper)).toBe(true)
    wrapper.unmount()
  })

  it('加载失败 → 错误 + 重新加载按钮；重试成功即恢复权威态', async () => {
    h.accountList.mockRejectedValue(new Error('offline'))
    h.getCachedAccounts.mockRejectedValue(new Error('idb unavailable'))
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.js-defaults-load-failed').exists()).toBe(true)
    expect(wrapper.text()).toContain('加载失败')
    expect(wrapper.find('.set__defaults').exists()).toBe(false)
    const reload = wrapper.find('.js-defaults-reload')
    expect(reload.exists()).toBe(true)
    expect(reload.text()).toContain('重新加载')
    expect(accountsLoadedOf(wrapper)).toBe(true)

    // 点击重试：重新打网络，成功后不再是失败态。
    h.accountList.mockResolvedValue({ accounts: [NETWORK_ACCOUNT] })
    await reload.trigger('click')
    await flushPromises()
    expect(h.accountList).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.js-defaults-load-failed').exists()).toBe(false)
    expect(firstDefaultRow(wrapper).text()).toContain('招商储蓄')
    expect(accountsLoadedOf(wrapper)).toBe(true)
    wrapper.unmount()
  })
})
