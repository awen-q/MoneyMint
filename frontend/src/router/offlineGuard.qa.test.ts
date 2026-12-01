// @vitest-environment jsdom
/**
 * D1 复验：路由守卫的离线拦截边界（独立于工程师版本重写）。
 *
 * 重点验「不误伤」：离线时记账/账单/数据安全/账户等页面必须照常放行，
 * 离线只拦 import / restore；在线时 import / restore 正常放行。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RouteLocationRaw } from 'vue-router'

import router from '@/router'

const h = vi.hoisted(() => ({
  state: {
    isAuthenticated: true,
    isOffline: true,
    mustChangePassword: false,
    needsInvite: false,
    user: { id: 2, username: 'awen', display_name: '阿文', role: 'member', is_admin: true, must_change_password: false },
    bootstrap: vi.fn(async () => true),
    markGuest: vi.fn(),
  },
}))

vi.mock('@/stores/session', () => ({ useSessionStore: () => h.state }))
vi.mock('@/api/client', () => ({ setApiClientHooks: (): void => undefined }))
vi.mock('@/stores/dataFreshness', () => ({ checkAndReload: vi.fn(), markDirty: vi.fn() }))

vi.mock('@/views/AccountsView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/AccountDetailView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/AssetsView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/AssetStatsView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/StatsView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/AwaitInviteView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/BillsView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/CategoriesView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/ChangePasswordView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/CommoditiesView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/LoginView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/SearchView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/TrashView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/TransactionDetailView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/MembersView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/LedgersView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/SessionsView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/DataSafetyView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/ImportView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/RestoreView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/SyncStatusView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/SettingsView.vue', () => ({ default: { template: '<div/>' } }))

router.onError(() => {
  // 导航 abort 不算缺陷，断言落点即可。
})

async function go(target: RouteLocationRaw): Promise<string> {
  try {
    await router.push(target)
  } catch {
    /* 同上 */
  }
  return String(router.currentRoute.value.name)
}

beforeEach(async () => {
  h.state.isAuthenticated = false
  await router.replace({ name: 'login' })
  h.state.isAuthenticated = true
  h.state.isOffline = true
  h.state.mustChangePassword = false
  h.state.needsInvite = false
})

describe('离线：只拦 import / restore', () => {
  it('离线访问 import / restore → data-safety', async () => {
    expect(await go({ name: 'import' })).toBe('data-safety')
    expect(await go({ name: 'restore' })).toBe('data-safety')
  })

  it('离线访问账单 / 数据安全 / 账户 / 分类 / 同步页 → 正常放行', async () => {
    expect(await go({ name: 'bills' })).toBe('bills')
    expect(await go({ name: 'data-safety' })).toBe('data-safety')
    expect(await go({ name: 'accounts' })).toBe('accounts')
    expect(await go({ name: 'categories' })).toBe('categories')
    expect(await go({ name: 'sync' })).toBe('sync')
    expect(await go({ name: 'settings' })).toBe('settings')
    expect(await go({ name: 'transaction-detail' })).toBe('transaction-detail')
  })

  it('离线 + 强制改密 → 仍优先去改密页（不被离线拦截影响）', async () => {
    h.state.mustChangePassword = true
    expect(await go({ name: 'import' })).toBe('change-password')
    h.state.mustChangePassword = false
  })

  it('离线 + 待邀请 → 仍去 await-invite', async () => {
    h.state.needsInvite = true
    expect(await go({ name: 'import' })).toBe('await-invite')
    h.state.needsInvite = false
  })
})

describe('在线回归：import / restore 正常放行', () => {
  it('在线（管理员）→ import / restore 均可达', async () => {
    h.state.isOffline = false
    expect(await go({ name: 'import' })).toBe('import')
    expect(await go({ name: 'restore' })).toBe('restore')
  })

  it('在线非管理员 → restore 仍被 adminOnly 拦回 bills（既有规则未被破坏）', async () => {
    h.state.isOffline = false
    h.state.user.is_admin = false
    expect(await go({ name: 'restore' })).toBe('bills')
    h.state.user.is_admin = true
  })
})
