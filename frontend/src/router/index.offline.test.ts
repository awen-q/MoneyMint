// @vitest-environment jsdom
/**
 * D1：离线路由拦截（导入 / 恢复向导）。
 *
 * 导入与恢复是**纯服务端写操作**（恢复还是全库级），离线进去只能填完向导
 * 再吃一个 network_error。守卫在 needsInvite 之后、adminOnly 之前把这两个
 * 目标直接挡回数据安全页（那里有常驻的「需联网后才能操作」提示）。
 *
 * 页面内按钮禁用是第二道防线；本文件只验守卫，两者互不依赖。
 * 装配方式沿用 router/index.428.test.ts：加载真实 router，只把 session store
 * 换成可控快照、把视图换成占位组件。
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
    user: {
      id: 2,
      username: 'awen',
      display_name: '阿文',
      role: 'member',
      is_admin: true,
      must_change_password: false,
    },
    bootstrap: vi.fn(async () => true),
    markGuest: vi.fn(),
  },
}))

vi.mock('@/stores/session', () => ({
  useSessionStore: () => h.state,
}))

vi.mock('@/api/client', () => ({
  setApiClientHooks: (): void => undefined,
}))

// 静态导入的 11 个视图 + 本用例可能落到的懒加载视图，统一用占位组件，
// 避免把路由装配测试扩成视图依赖测试。
vi.mock('@/views/AccountsView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/AccountDetailView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/AwaitInviteView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/CategoriesView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/ChangePasswordView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/CommoditiesView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/BillsView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/LoginView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/TrashView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/TransactionDetailView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/SearchView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/ImportView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/RestoreView.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/DataSafetyView.vue', () => ({ default: { template: '<div/>' } }))

router.onError(() => {
  // 导航 abort 不外抛：落点由 currentRoute 断言。
})

async function navigate(target: RouteLocationRaw): Promise<void> {
  try {
    await router.push(target)
  } catch {
    // 重复导航 / abort 不算缺陷，落点断言才是判据。
  }
}

beforeEach(async () => {
  // 复位到中性落点（未登录 + public 路由直接放行），避免「重复导航」跳过守卫。
  h.state.isAuthenticated = false
  await router.replace({ name: 'login' })
  h.state.isAuthenticated = true
  h.state.isOffline = true
  h.state.mustChangePassword = false
  h.state.needsInvite = false
  h.state.bootstrap.mockClear()
})

describe('D1：离线时导入 / 恢复向导被拦回数据安全页', () => {
  it('/import 离线 → 落点 data-safety', async () => {
    await navigate({ name: 'import' })
    expect(router.currentRoute.value.name).toBe('data-safety')
  })

  it('/restore 离线 → 落点 data-safety', async () => {
    await navigate({ name: 'restore' })
    expect(router.currentRoute.value.name).toBe('data-safety')
  })

  it('回归保护：在线时 /import 与 /restore 正常放行（管理员）', async () => {
    h.state.isOffline = false
    await navigate({ name: 'import' })
    expect(router.currentRoute.value.name).toBe('import')
    await navigate({ name: 'restore' })
    expect(router.currentRoute.value.name).toBe('restore')
  })

  it('回归保护：离线不影响其他需要登录的页面（离线记账是核心场景）', async () => {
    await navigate({ name: 'bills' })
    expect(router.currentRoute.value.name).toBe('bills')
    await navigate({ name: 'data-safety' })
    expect(router.currentRoute.value.name).toBe('data-safety')
  })
})
