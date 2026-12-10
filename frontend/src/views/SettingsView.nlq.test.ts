// @vitest-environment jsdom
/**
 * 设置页「问一问」四档分组回归（nlq T04）
 *
 * 覆盖：四档单选渲染（quiet 默认标记）、切换档位写 localStorage（key 按
 * member_id）、off 档说明与静默期提示文案、既有设置项不丢失（外观 / 语言
 * / 退出登录仍在）。既有设置项交互不被改动。
 */
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { UserInfo } from '@/api/types'
import { NL_PREF_KEY_PREFIX } from '@/core/nlq'
import { useSessionStore } from '@/stores/session'

import SettingsView from './SettingsView.vue'

enableAutoUnmount(afterEach)

const h = vi.hoisted(() => ({
  push: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: h.push }),
  useRoute: () => ({ query: {}, path: '/settings' }),
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: vi.fn().mockResolvedValue({ accounts: [] }) },
  settingsApi: {
    registration: vi.fn().mockResolvedValue({ enabled: true }),
    setRegistration: vi.fn(),
  },
  authApi: { me: vi.fn(), login: vi.fn(), logout: vi.fn(), changePassword: vi.fn() },
  ledgerApi: { list: vi.fn().mockResolvedValue({ ledgers: [] }) },
  setLedgerIdProvider: vi.fn(),
}))

const localStorageBacking = new Map<string, string>()

function installStorage(): void {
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
}

const SELF_USER: UserInfo = {
  id: 9,
  username: 'kou',
  display_name: '寇豆码',
  role: 'owner',
  is_admin: false,
  must_change_password: false,
}

beforeEach(() => {
  localStorageBacking.clear()
  installStorage()
  setActivePinia(createPinia())
  useSessionStore().user = SELF_USER
})

afterEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: undefined })
})

async function mountSettings(): Promise<ReturnType<typeof mount<typeof SettingsView>>> {
  const wrapper = mount(SettingsView)
  await flushPromises()
  return wrapper
}

describe('「问一问」四档分组', () => {
  it('渲染四档单选（quiet 标记默认）且既有设置项不丢失', async () => {
    const wrapper = await mountSettings()
    for (const tier of ['quiet', 'normal', 'always', 'off']) {
      expect(wrapper.find(`[data-testid="nlq-tier-${tier}"]`).exists()).toBe(true)
    }
    expect(wrapper.find('[data-testid="nlq-tier-quiet"]').text()).toContain('默认')
    expect(wrapper.find('[data-testid="nlq-tier-normal"]').text()).toContain('常提醒')
    // 既有设置项仍在：外观 / 语言 / 退出登录。
    expect(wrapper.text()).toContain('语言')
    expect(wrapper.text()).toContain('退出登录')
    expect(wrapper.text()).toContain('外观')
  })

  it('每档带一句说明', async () => {
    const wrapper = await mountSettings()
    expect(wrapper.find('[data-testid="nlq-tier-normal"]').text()).toContain('减半')
    expect(wrapper.find('[data-testid="nlq-tier-off"]').text()).toContain('不再累计划掉次数')
  })

  it('切到 always → localStorage 按 member_id 持久化', async () => {
    const wrapper = await mountSettings()
    await wrapper.find('[data-testid="nlq-tier-always"]').trigger('click')
    const raw = localStorageBacking.get(`${NL_PREF_KEY_PREFIX}9`)
    expect(raw).not.toBeUndefined()
    expect(JSON.parse(raw ?? '{}')['tier']).toBe('always')
    expect(wrapper.find('[data-testid="nlq-tier-always"]').classes()).toContain('set__nlq-option--on')
  })

  it('切到 off → 提示区不展示静默期文案', async () => {
    const wrapper = await mountSettings()
    await wrapper.find('[data-testid="nlq-tier-off"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="nlq-settings-hint"]').text()).not.toContain('静默')
  })

  it('静默期内展示「可在此调低提醒档位」提示', async () => {
    localStorageBacking.set(
      `${NL_PREF_KEY_PREFIX}9`,
      JSON.stringify({
        tier: 'quiet',
        dismissCount: 5,
        lastDismissAt: '2025-11-25',
        lastOpenAt: '2025-11-22',
      }),
    )
    vi.useFakeTimers({ now: new Date(2025, 10, 26, 9, 0, 0), toFake: ['Date'] })
    try {
      const wrapper = await mountSettings()
      expect(wrapper.find('[data-testid="nlq-settings-hint"]').text()).toContain('调低提醒档位')
    } finally {
      vi.useRealTimers()
    }
  })
})
