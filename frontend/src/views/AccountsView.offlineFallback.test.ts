// @vitest-environment jsdom
/**
 * P1 离线读兜底 T04：AccountsView 账户兜底 + 合成 id 行走 uuid 跳转。
 *
 * 判定表（与 T01 共享层一致）：
 * - 网络成功（含 200 空数组）→ 真实树 + 真实余额，空数组才是真空态；
 * - 断网 + IDB 有账户 → 完整树（含关户）、余额「—」、行点击传 uuid；
 * - 网络失败 + 无本地数据 → 可重试失败态，绝不冒充空态；
 * - 在线刷新失败 + 内存旧列表 → 保留旧列表 + staleNotice；
 * - 切账本 → 旧请求迟到不覆盖新账本。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import type { AccountView } from '@/api/types'
import { syntheticId } from '@/core/sync/accountAdapter'
import type { LocalAccount } from '@/core/sync/models'
import AccountsView from '@/views/AccountsView.vue'

const h = vi.hoisted(() => ({
  offline: false as boolean,
  list: vi.fn(),
  getCachedAccounts: vi.fn(),
  push: vi.fn(),
  /** 由 session mock 暴露，用于驱动 watch(session.ledgerId)。 */
  setLedgerId: (() => {}) as (id: number) => void,
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.list, create: vi.fn(), update: vi.fn(), close: vi.fn() },
  openingApi: { get: vi.fn(), set: vi.fn() },
  commodityApi: { list: vi.fn() },
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: h.push, replace: vi.fn(), back: vi.fn() }),
}))

/** reactive ledgerId：测试里改它即可触发视图的切账本 watch。 */
vi.mock('@/stores/session', async () => {
  const { reactive } = await import('vue')
  const state = reactive({
    ledgerId: 7,
    ledgerName: '家庭账本',
    defaultCommodity: 'CNY',
    isViewer: false,
    get isOffline() {
      return h.offline
    },
  })
  h.setLedgerId = (id: number) => {
    state.ledgerId = id
  }
  return { useSessionStore: () => state }
})

vi.mock('@/stores/privacy', () => ({ usePrivacyStore: () => ({ enabled: false }) }))
vi.mock('@/stores/sync', () => ({
  useSyncStore: () => ({ getCachedAccounts: h.getCachedAccounts }),
}))

/** 表单只在「保存成功」时触发 load，替身避免引入表单自身的网络请求。 */
vi.mock('@/components/AccountForm.vue', async () => {
  const { h: createElement } = await import('vue')
  return {
    default: {
      name: 'AccountFormStub',
      setup(_props: unknown, ctx: { emit: (event: string) => void }) {
        return () =>
          createElement(
            'button',
            { 'data-test': 'form-saved', onClick: () => ctx.emit('saved') },
            '表单保存成功',
          )
      },
    },
  }
})

function serverAccount(overrides: Partial<AccountView>): AccountView {
  return {
    id: 1,
    uuid: 'u-1',
    name: 'Assets:Cash',
    display_name: '现金',
    type: 'Assets',
    open_date: '2026-01-01',
    sort_order: 0,
    balances: { CNY: '0.00' },
    ...overrides,
  }
}

/** 网络树：父 + 子 + 关户 + 负债，含真实带符号余额。 */
const NETWORK_ACCOUNTS: AccountView[] = [
  serverAccount({
    id: 11,
    uuid: 'u-bank',
    name: 'Assets:Bank',
    display_name: '银行卡',
    balances: { CNY: '1000.00' },
  }),
  serverAccount({
    id: 12,
    uuid: 'u-wallet',
    name: 'Assets:Bank:Wallet',
    display_name: '钱包现金',
    parent_uuid: 'u-bank',
    balances: { CNY: '200.00' },
  }),
  serverAccount({
    id: 13,
    uuid: 'u-old',
    name: 'Assets:Old',
    display_name: '旧卡',
    close_date: '2026-01-01',
    balances: { CNY: '0.00' },
  }),
  serverAccount({
    id: 14,
    uuid: 'u-credit',
    name: 'Liabilities:CreditCard',
    display_name: '信用卡',
    type: 'Liabilities',
    balances: { CNY: '-300.00' },
  }),
]

/** IDB 镜像：父 + 子 + 关户；无 balances 快照。 */
const CACHED_ACCOUNTS: LocalAccount[] = [
  {
    uuid: 'loc-bank',
    name: 'Assets:Bank',
    display_name: '离线银行',
    type: 'Assets',
    open_date: '2026-01-01',
    sort_order: 0,
  },
  {
    uuid: 'loc-wallet',
    name: 'Assets:Bank:Wallet',
    display_name: '离线现金',
    type: 'Assets',
    open_date: '2026-01-01',
    sort_order: 0,
    parent_uuid: 'loc-bank',
  },
  {
    uuid: 'loc-old',
    name: 'Assets:Old',
    display_name: '离线旧卡',
    type: 'Assets',
    open_date: '2026-01-01',
    sort_order: 0,
    close_date: '2026-01-01',
  },
]

function networkDown(): Error {
  return new Error('network down')
}

async function mountView(): Promise<VueWrapper> {
  const wrapper = mount(AccountsView)
  await flushPromises()
  return wrapper
}

/** 按显示名找账户行按钮。 */
function rowByText(wrapper: VueWrapper, text: string) {
  const row = wrapper.findAll('.accts__row-main').find((button) => button.text().includes(text))
  expect(row, `账户行「${text}」不存在`).toBeDefined()
  return row!
}

beforeEach(() => {
  h.offline = false
  h.list.mockReset()
  h.list.mockResolvedValue({ accounts: NETWORK_ACCOUNTS })
  h.getCachedAccounts.mockReset()
  h.getCachedAccounts.mockResolvedValue([])
  h.push.mockReset()
  h.setLedgerId(7)
})

describe('网络成功：真实树 + 真实余额', () => {
  it('渲染完整分组树与真实余额，数字 id 仍走原有路由参数', async () => {
    const wrapper = await mountView()

    expect(h.getCachedAccounts).not.toHaveBeenCalled()
    expect(wrapper.findAll('.accts__row')).toHaveLength(NETWORK_ACCOUNTS.length)
    expect(wrapper.find('[data-source="local-only"]').exists()).toBe(false)
    expect(wrapper.find('.accts__state--error').exists()).toBe(false)
    // 父行小计含子聚合（1000 + 200 + 0）；负债保留负号。
    expect(wrapper.find('.accts__head .money-text').text()).toContain('1,200.00')
    expect(wrapper.text()).toContain('300.00')
    expect(wrapper.text()).toContain('已关户')

    await rowByText(wrapper, '银行卡').trigger('click')
    expect(h.push).toHaveBeenCalledWith({ name: 'account-detail', params: { id: '11' } })
    wrapper.unmount()
  })

  it('200 空数组是网络权威的真空态：显示 accounts.emptyGroup，不显示失败态', async () => {
    h.list.mockResolvedValue({ accounts: [] })
    const wrapper = await mountView()

    expect(wrapper.text()).toContain('暂无资产账户')
    expect(wrapper.find('.accts__state--error').exists()).toBe(false)
    expect(wrapper.find('[data-source="local-only"]').exists()).toBe(false)
    expect(h.getCachedAccounts).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('断网 + IDB 有账户：完整树 + 余额「—」', () => {
  it('保留父子层级与关户账户，余额不可信，行点击传 uuid 而非负数', async () => {
    h.offline = true
    h.list.mockRejectedValue(networkDown())
    h.getCachedAccounts.mockResolvedValue(CACHED_ACCOUNTS)
    const wrapper = await mountView()

    expect(wrapper.findAll('.accts__row')).toHaveLength(CACHED_ACCOUNTS.length)
    for (const name of ['离线银行', '离线现金', '离线旧卡']) {
      expect(wrapper.text()).toContain(name)
    }
    expect(wrapper.text()).toContain('已关户')
    expect(wrapper.find('[data-source="local-only"]').exists()).toBe(true)
    expect(wrapper.find('.accts__state--error').exists()).toBe(false)
    // 小计与每行余额一律「—」，绝不显示 0.00。
    for (const money of wrapper.findAll('.money-text')) {
      expect(money.text()).toBe('—')
    }
    for (const meta of wrapper.findAll('.accts__meta')) {
      expect(meta.text()).toContain('—')
      expect(meta.text()).not.toContain('0.00')
    }
    expect(wrapper.text()).not.toContain('暂无资产账户')

    await rowByText(wrapper, '离线现金').trigger('click')
    const route = h.push.mock.calls[0]?.[0] as { name: string; params: { id: string } }
    expect(route.name).toBe('account-detail')
    expect(route.params.id).toBe('loc-wallet')
    expect(route.params.id).not.toBe(String(syntheticId('loc-wallet')))
    expect(Number(route.params.id) < 0).toBe(false)
    wrapper.unmount()
  })
})

describe('断网 + 无本地数据：失败态而非真空态', () => {
  it('显示账户加载失败与重试按钮，不显示「暂无…账户」', async () => {
    h.list.mockRejectedValue(networkDown())
    h.getCachedAccounts.mockResolvedValue([])
    const wrapper = await mountView()

    expect(wrapper.text()).toContain('账户加载失败')
    expect(wrapper.text()).not.toContain('暂无资产账户')
    expect(wrapper.findAll('.accts__card')).toHaveLength(0)
    expect(wrapper.find('[data-source="local-only"]').exists()).toBe(false)
    const retry = wrapper.find('.accts__state--error button')
    expect(retry.exists()).toBe(true)
    expect((retry.element as HTMLButtonElement).disabled).toBe(false)
    wrapper.unmount()
  })
})

describe('S4：在线刷新失败 + 内存旧列表', () => {
  it('保留旧列表 + common.staleNotice，余额改「—」，点击走 uuid', async () => {
    const wrapper = await mountView()
    expect(wrapper.findAll('.accts__row')).toHaveLength(NETWORK_ACCOUNTS.length)
    await wrapper.find('.accts__create').trigger('click')

    // 模拟在线刷新（账户表单保存成功回调）失败；内存里仍有上一次网络列表。
    h.list.mockRejectedValue(networkDown())
    h.getCachedAccounts.mockResolvedValue([])
    await wrapper.find('[data-test="form-saved"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.accts__row')).toHaveLength(NETWORK_ACCOUNTS.length)
    expect(wrapper.find('[data-source="stale"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('刷新失败，当前显示的是上次数据')
    expect(wrapper.find('.accts__state--error').exists()).toBe(false)
    for (const meta of wrapper.findAll('.accts__meta')) {
      expect(meta.text()).toContain('—')
    }

    await rowByText(wrapper, '银行卡').trigger('click')
    const route = h.push.mock.calls[0]?.[0] as { params: { id: string } }
    // 数字 id 虽为正，但来源不是 network：仍按 uuid 走，避免详情页用旧 id 误取数。
    expect(route.params.id).toBe('u-bank')
    wrapper.unmount()
  })
})

describe('切账本不串', () => {
  it('旧账本的迟到响应不得覆盖新账本数据', async () => {
    let resolveFirst!: (value: { accounts: AccountView[] }) => void
    const ledger7 = [serverAccount({ id: 21, uuid: 'u-ledger-7', display_name: '账本七现金' })]
    const ledger8 = [serverAccount({ id: 31, uuid: 'u-ledger-8', display_name: '账本八现金' })]

    h.list
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
      .mockResolvedValueOnce({ accounts: ledger8 })

    const wrapper = await mountView()

    h.setLedgerId(8)
    await flushPromises()
    resolveFirst({ accounts: ledger7 })
    await flushPromises()

    expect(wrapper.text()).toContain('账本八现金')
    expect(wrapper.text()).not.toContain('账本七现金')
    wrapper.unmount()
  })

  it('切账本后内存清空：断网取的是新账本的 IDB 快照，不混入旧账本行', async () => {
    h.list.mockResolvedValue({ accounts: NETWORK_ACCOUNTS })
    const wrapper = await mountView()
    expect(wrapper.text()).toContain('银行卡')

    h.setLedgerId(8)
    h.list.mockRejectedValue(networkDown())
    h.getCachedAccounts.mockResolvedValue(CACHED_ACCOUNTS)
    await flushPromises()

    expect(wrapper.text()).toContain('离线银行')
    expect(wrapper.text()).not.toContain('银行卡')
    expect(wrapper.find('[data-source="local-only"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
