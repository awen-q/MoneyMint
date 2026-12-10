// @vitest-environment jsdom
/**
 * NlQueryCard 回归（nlq T03）
 *
 * 覆盖三档门禁流走通：默认卡（触发首句 + 问问 / 这会儿不用）→ 展开 →
 * high 直跳 /stats 结构化参数、mid 确认条 → 确认跳转、low 降级零请求、
 * 划掉收起。store 用真实例（不 mock 模块），只 mock api / vue-router。
 */
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { UserInfo } from '@/api/types'
import { NL_PREF_KEY_PREFIX } from '@/core/nlq'
import { useLedgerDataStore } from '@/stores/ledgerData'
import { useNlqStore, resetNlqP90CacheForTest } from '@/stores/nlq'
import { useSessionStore } from '@/stores/session'

import NlQueryCard from './NlQueryCard.vue'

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

const localStorageBacking = new Map<string, string>()
const sessionStorageBacking = new Map<string, string>()

function installStorages(): void {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      return {
        getItem: (key: string): string | null => localStorageBacking.get(key) ?? null,
        setItem: (key: string, value: string): void => {
          localStorageBacking.set(key, value)
        },
        removeItem: (key: string): void => {
          localStorageBacking.delete(key)
        },
        key: (index: number): string | null => Array.from(localStorageBacking.keys())[index] ?? null,
        get length(): number {
          return localStorageBacking.size
        },
        clear: (): void => {
          localStorageBacking.clear()
        },
      }
    },
  })
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() {
      return {
        getItem: (key: string): string | null => sessionStorageBacking.get(key) ?? null,
        setItem: (key: string, value: string): void => {
          sessionStorageBacking.set(key, value)
        },
        removeItem: (key: string): void => {
          sessionStorageBacking.delete(key)
        },
        clear: (): void => {
          sessionStorageBacking.clear()
        },
        key: (index: number): string | null => Array.from(sessionStorageBacking.keys())[index] ?? null,
        get length(): number {
          return sessionStorageBacking.size
        },
      }
    },
  })
}

/** 固定「今天」：2025-11-26（节律窗口内）。 */
const NOW = new Date(2025, 10, 26, 9, 0, 0)

const SELF_USER: UserInfo = {
  id: 7,
  username: 'kou',
  display_name: '寇豆码',
  role: 'owner',
  is_admin: false,
  must_change_password: false,
}

beforeEach(() => {
  // jsdom 未实现 window.scrollTo（SelectSheet 滚动锁会调用）：以空实现兜底。
  ;(window as unknown as { scrollTo: () => void }).scrollTo = vi.fn()

  localStorageBacking.clear()
  sessionStorageBacking.clear()
  installStorages()
  resetNlqP90CacheForTest()
  h.push.mockReset()
  setActivePinia(createPinia())
  const session = useSessionStore()
  session.user = SELF_USER
  // 只冻结 Date（定时器保持真实）：组件内 new Date() 锚点确定，flushPromises 不受影响。
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
})

afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: undefined })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: undefined })
})

/** 初始化 store 并挂载组件（账单页等价流程）。 */
async function mountCard(): Promise<ReturnType<typeof mount<typeof NlQueryCard>>> {
  const nlq = useNlqStore()
  nlq.initSession(NOW)
  const wrapper = mount(NlQueryCard)
  await flushPromises()
  return wrapper
}

describe('默认卡与划掉', () => {
  it('回访触发：默认卡渲染定稿首句 + 问问 / 这会儿不用', async () => {
    localStorageBacking.set(
      `${NL_PREF_KEY_PREFIX}7`,
      JSON.stringify({ tier: 'quiet', dismissCount: 0, lastOpenAt: '2025-11-22' }),
    )
    const wrapper = await mountCard()
    expect(wrapper.find('[data-testid="nlq-headline"]').text()).toBe(
      '好几天没来了，要看看最近的钱去哪儿了吗？',
    )
    expect(wrapper.find('[data-testid="nlq-open"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="nlq-dismiss"]').exists()).toBe(true)
  })

  it('无卡且无静默提示 → 不渲染任何内容（不挤压首屏）', async () => {
    const wrapper = await mountCard()
    expect(wrapper.find('[data-testid="nlq-card"]').exists()).toBe(false)
  })

  it('点「这会儿不用」→ 划掉（卡片消失，会话不再出）', async () => {
    localStorageBacking.set(
      `${NL_PREF_KEY_PREFIX}7`,
      JSON.stringify({ tier: 'quiet', dismissCount: 0, lastOpenAt: '2025-11-22' }),
    )
    const wrapper = await mountCard()
    await wrapper.find('[data-testid="nlq-dismiss"]').trigger('click')
    expect(wrapper.emitted('dismiss')).toHaveLength(1)
    expect(wrapper.find('[data-testid="nlq-card"]').exists()).toBe(false)
    const nlq = useNlqStore()
    expect(nlq.pref.dismissCount).toBe(1)
  })
})

describe('展开与三档门禁流', () => {
  beforeEach(() => {
    localStorageBacking.set(
      `${NL_PREF_KEY_PREFIX}7`,
      JSON.stringify({ tier: 'quiet', dismissCount: 0, lastOpenAt: '2025-11-22' }),
    )
  })

  it('点「问问」展开输入面板（emit open）', async () => {
    const wrapper = await mountCard()
    await wrapper.find('[data-testid="nlq-open"]').trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)
    expect(wrapper.find('[data-testid="nlq-input-field"]').exists()).toBe(true)
  })

  it('high 置信：提交后当前页弹结果浮层，**不改变路由**', async () => {
    const wrapper = await mountCard()
    await wrapper.find('[data-testid="nlq-open"]').trigger('click')
    await wrapper.find('[data-testid="nlq-input-field"]').setValue('这个月钱花哪儿了？')
    await wrapper.find('[data-testid="nlq-input-submit"]').trigger('click')
    await flushPromises()
    // 主路径零 router.push：结果在当前页浮层。
    expect(h.push).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="nlr"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="nlr-echo"]').text()).toContain('这个月钱花哪儿了？')
    expect(wrapper.find('[data-testid="nlr-scope"]').text()).toContain('仅支出')
    // 有效查询：划掉计数清零。
    expect(useNlqStore().pref.dismissCount).toBe(0)
    // 关闭浮层：入口必须恢复（同一账户页可继续问第二个问题）。
    await wrapper.find('[data-testid="nlr-close"]').trigger('click')
    expect(wrapper.find('[data-testid="nlr"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="nlq-open"]').exists()).toBe(true)
  })

  it('mid 置信：确认条出现，[确认执行] 后弹浮层、[修改] 回输入', async () => {
    const wrapper = await mountCard()
    await wrapper.find('[data-testid="nlq-open"]').trigger('click')
    await wrapper.find('[data-testid="nlq-input-field"]').setValue('花了多少')
    await wrapper.find('[data-testid="nlq-input-submit"]').trigger('click')
    const confirm = wrapper.find('[data-testid="nlq-confirm"]')
    expect(confirm.exists()).toBe(true)
    expect(confirm.text()).toContain('我理解你想问的是：')
    await wrapper.find('[data-testid="nlq-confirm-edit"]').trigger('click')
    expect(wrapper.find('[data-testid="nlq-input-field"]').exists()).toBe(true)
    await wrapper.find('[data-testid="nlq-input-field"]').setValue('花了多少')
    await wrapper.find('[data-testid="nlq-input-submit"]').trigger('click')
    await wrapper.find('[data-testid="nlq-confirm-ok"]').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('confirm')).toHaveLength(1)
    expect(wrapper.find('[data-testid="nlr"]').exists()).toBe(true)
    expect(h.push).not.toHaveBeenCalled()
  })

  it('low / none 置信：降级推荐问法，零路由跳转、零浮层', async () => {
    const wrapper = await mountCard()
    await wrapper.find('[data-testid="nlq-open"]').trigger('click')
    await wrapper.find('[data-testid="nlq-input-field"]').setValue('谁借了我钱')
    await wrapper.find('[data-testid="nlq-input-submit"]').trigger('click')
    expect(wrapper.find('[data-testid="nlq-fallback"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="nlr"]').exists()).toBe(false)
    expect(h.push).not.toHaveBeenCalled()
    // 点推荐 chip 以新问法重新提交（high）→ 弹浮层。
    await wrapper.findAll('.nlq-fallback__chip')[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="nlr"]').exists()).toBe(true)
    expect(h.push).not.toHaveBeenCalled()
  })

  it('同一会话连续问 3 个不同问题：每次都从同一张卡重新发起，无需刷新', async () => {
    const wrapper = await mountCard()
    const questions = ['这个月钱花哪儿了？', '上个月花了多少？', '今年总共花了多少？']
    for (const question of questions) {
      // 每次循环开始都必须有入口（浮层关闭后已恢复默认卡态）。
      expect(wrapper.find('[data-testid="nlq-open"]').exists()).toBe(true)
      await wrapper.find('[data-testid="nlq-open"]').trigger('click')
      await wrapper.find('[data-testid="nlq-input-field"]').setValue(question)
      await wrapper.find('[data-testid="nlq-input-submit"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="nlr"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="nlr-echo"]').text()).toContain(question)
      await wrapper.find('[data-testid="nlr-close"]').trigger('click')
      await flushPromises()
    }
    // 全程零路由变更、零第二张卡（sessionCardShown 不阻止重新打开同一张卡）。
    expect(h.push).not.toHaveBeenCalled()
    expect(useNlqStore().sessionCard?.type).toBe('return')
  })

  it('✕ 收起回默认卡态（emit cancelExpand）', async () => {
    const wrapper = await mountCard()
    await wrapper.find('[data-testid="nlq-open"]').trigger('click')
    await wrapper.find('[data-testid="nlq-input-cancel"]').trigger('click')
    expect(wrapper.emitted('cancelExpand')).toHaveLength(1)
    expect(wrapper.find('[data-testid="nlq-headline"]').exists()).toBe(true)
  })
})

describe('冷却静默提示', () => {
  it('累计划掉 5 次 → 静默期提示「可去设置关闭」', async () => {
    localStorageBacking.set(
      `${NL_PREF_KEY_PREFIX}7`,
      JSON.stringify({
        tier: 'quiet',
        dismissCount: 5,
        lastDismissAt: '2025-11-25',
        lastOpenAt: '2025-11-22',
      }),
    )
    const wrapper = await mountCard()
    expect(wrapper.find('[data-testid="nlq-silence-hint"]').text()).toContain('可去设置关闭')
  })
})
