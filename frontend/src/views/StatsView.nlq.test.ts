// @vitest-environment jsdom
/**
 * StatsView 对 route.query 的响应（nlq Round 2，必修 1 的回归钉子）
 *
 * 背景：`router.push({name:'stats', query})` 同路由只换 query 时组件实例复用、
 * 不重新 mount —— 只在 onMounted 消费 query 会让「URL 变了页面没变」（静默错账）。
 * 本用例用**真 router**（不使用 vi.mock('vue-router')）钉住 watch 行为：
 * 挂载时按 query 应用 → push 新 query 后浏览态跟随。
 */
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRouter, createWebHashHistory } from 'vue-router'

import { usePeriodStore } from '@/stores/period'

import StatsView from './StatsView.vue'

enableAutoUnmount(afterEach)

vi.mock('@/api/client', () => ({
  accountApi: { list: vi.fn().mockResolvedValue({ accounts: [] }) },
  transactionApi: {
    list: vi.fn().mockResolvedValue({ transactions: [] }),
    listPage: vi.fn().mockResolvedValue({ transactions: [] }),
  },
  authApi: {
    me: vi.fn().mockResolvedValue({ user: { id: 1 } }),
    login: vi.fn(),
    logout: vi.fn(),
    changePassword: vi.fn(),
  },
  ledgerApi: { list: vi.fn().mockResolvedValue({ ledgers: [] }) },
  setLedgerIdProvider: vi.fn(),
  ApiError: class MockApiError extends Error {},
}))

/** 最小路由：/stats 用占位组件（本用例直接挂 StatsView，不走 router-view）。 */
function makeRouter(): ReturnType<typeof createRouter> {
  return createRouter({
    history: createWebHashHistory(),
    routes: [
      { path: '/stats', name: 'stats', component: { template: '<div />' } },
      { path: '/', name: 'bills', component: { template: '<div />' } },
    ],
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
})

async function mountAt(fullPath: string): Promise<ReturnType<typeof mount<typeof StatsView>>> {
  const router = makeRouter()
  await router.push(fullPath)
  await router.isReady()
  const wrapper = mount(StatsView, { global: { plugins: [router] } })
  await flushPromises()
  return wrapper
}

describe('StatsView 消费问一问结构化参数', () => {
  it('挂载时按 from 落到浏览月与币种', async () => {
    await mountAt('/stats?from=2025-10-01&to=2025-11-01&currency=USD')
    const period = usePeriodStore()
    expect(period.stats.year).toBe(2025)
    expect(period.stats.month).toBe(10)
    expect(period.commodity).toBe('USD')
  })

  it('同路由只换 query（push 新 from）→ 浏览态跟随（watch 生效，非假绿）', async () => {
    const router = makeRouter()
    await router.push('/stats?from=2025-10-01&to=2025-11-01&currency=CNY')
    await router.isReady()
    mount(StatsView, { global: { plugins: [router] } })
    await flushPromises()
    const period = usePeriodStore()
    expect(period.stats.month).toBe(10)

    // 组件实例复用（未重新 mount）：只换 query。
    await router.push({ name: 'stats', query: { from: '2025-08-01', to: '2025-09-01', currency: 'EUR' } })
    await flushPromises()
    expect(period.stats.year).toBe(2025)
    expect(period.stats.month).toBe(8)
    expect(period.commodity).toBe('EUR')
  })

  it('非法 from / 缺参不改变浏览态（静默跳过）', async () => {
    const router = makeRouter()
    await router.push('/stats?from=2025-10-01')
    await router.isReady()
    mount(StatsView, { global: { plugins: [router] } })
    await flushPromises()
    const period = usePeriodStore()
    expect(period.stats.month).toBe(10)

    await router.push({ name: 'stats', query: { from: '2025-10', to: 'bad' } })
    await flushPromises()
    expect(period.stats.month).toBe(10)
  })
})
