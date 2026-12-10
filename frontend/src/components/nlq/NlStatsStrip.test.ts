// @vitest-environment jsdom
/**
 * NlStatsStrip 回归（nlq T03）：细条展开、high 直跳（同路由 query 更新）、
 * mid 确认、low 降级、不参与触发引擎（不读偏好、不发网络请求）。
 */
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSessionStore } from '@/stores/session'
import { usePeriodStore } from '@/stores/period'

import NlStatsStrip from './NlStatsStrip.vue'

enableAutoUnmount(afterEach)

const h = vi.hoisted(() => ({
  push: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: h.push }),
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: vi.fn() },
  transactionApi: { list: vi.fn(), listPage: vi.fn() },
  authApi: { me: vi.fn(), login: vi.fn(), logout: vi.fn(), changePassword: vi.fn() },
  ledgerApi: { list: vi.fn() },
  setLedgerIdProvider: vi.fn(),
}))

beforeEach(() => {
  // jsdom 未实现 window.scrollTo（SelectSheet 滚动锁会调用）：以空实现兜底。
  ;(window as unknown as { scrollTo: () => void }).scrollTo = vi.fn()

  h.push.mockReset()
  setActivePinia(createPinia())
  useSessionStore().user = {
    id: 1,
    username: 'u',
    display_name: 'U',
    role: 'owner',
    is_admin: false,
    must_change_password: false,
  }
  // 只冻结 Date（定时器保持真实）：解析锚点确定，flushPromises 不受影响。
  vi.useFakeTimers({ now: new Date(2025, 10, 20, 9, 0, 0), toFake: ['Date'] })
})

afterEach(() => {
  vi.useRealTimers()
})

async function mountStrip(): Promise<ReturnType<typeof mount<typeof NlStatsStrip>>> {
  const wrapper = mount(NlStatsStrip)
  await flushPromises()
  return wrapper
}

describe('NlStatsStrip', () => {
  it('默认渲染收起细条（定稿文案）', async () => {
    const wrapper = await mountStrip()
    expect(wrapper.find('[data-testid="nlq-strip-toggle"]').text()).toContain(
      '问问账：这个月钱花哪儿了？',
    )
    expect(wrapper.find('[data-testid="nlq-input-field"]').exists()).toBe(false)
  })

  it('点击展开输入面板', async () => {
    const wrapper = await mountStrip()
    await wrapper.find('[data-testid="nlq-strip-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="nlq-input-field"]').exists()).toBe(true)
  })

  it('high 置信：当前页弹结果浮层，路由不变；「在统计页看全部」才跳 /stats', async () => {
    usePeriodStore().setCommodity('USD')
    const wrapper = await mountStrip()
    await wrapper.find('[data-testid="nlq-strip-toggle"]').trigger('click')
    // 冻结 now = 2025-11-20：目标月 11 ≤ 当前月 → 取今年。
    await wrapper.find('[data-testid="nlq-input-field"]').setValue('11月花了多少')
    await wrapper.find('[data-testid="nlq-input-submit"]').trigger('click')
    await flushPromises()
    // 主路径零 router.push：结果在当前页浮层。
    expect(h.push).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="nlr"]').exists()).toBe(true)
    // 次路径：在统计页看全部 → 带同一 query 跳 /stats。
    await wrapper.find('[data-testid="nlr-open-stats"]').trigger('click')
    expect(h.push).toHaveBeenCalledTimes(1)
    const arg = h.push.mock.calls[0]?.[0] as { name: string; query: Record<string, string> }
    expect(arg.name).toBe('stats')
    expect(arg.query['from']).toBe('2025-11-01')
    expect(arg.query['to']).toBe('2025-12-01')
    expect(arg.query['currency']).toBe('USD')
  })

  it('mid 置信：确认条 → 确认后弹浮层（不改路由）', async () => {
    const wrapper = await mountStrip()
    await wrapper.find('[data-testid="nlq-strip-toggle"]').trigger('click')
    await wrapper.find('[data-testid="nlq-input-field"]').setValue('花了多少')
    await wrapper.find('[data-testid="nlq-input-submit"]').trigger('click')
    expect(wrapper.find('[data-testid="nlq-confirm"]').exists()).toBe(true)
    expect(h.push).not.toHaveBeenCalled()
    await wrapper.find('[data-testid="nlq-confirm-ok"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="nlr"]').exists()).toBe(true)
    expect(h.push).not.toHaveBeenCalled()
  })

  it('low 置信：降级推荐问法，零跳转、零浮层；chip 可重新提交', async () => {
    const wrapper = await mountStrip()
    await wrapper.find('[data-testid="nlq-strip-toggle"]').trigger('click')
    await wrapper.find('[data-testid="nlq-input-field"]').setValue('删除11月的交易')
    await wrapper.find('[data-testid="nlq-input-submit"]').trigger('click')
    expect(wrapper.find('[data-testid="nlq-fallback"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="nlr"]').exists()).toBe(false)
    expect(h.push).not.toHaveBeenCalled()
    await wrapper.findAll('.nlq-fallback__chip')[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="nlr"]').exists()).toBe(true)
    expect(h.push).not.toHaveBeenCalled()
  })
})
