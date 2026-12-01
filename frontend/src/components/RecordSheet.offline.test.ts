// @vitest-environment jsdom
/**
 * 记账页账户本地兜底（批 1b / P0-2）回归
 *
 * 覆盖 6 条验收：
 * ① 网络失败 + IndexedDB 有账户 → 选择器非空、离线提示可见、能走本地队列落库；
 * ② 网络失败 + IndexedDB 为空   → 显式空态「暂无可用账户，请联网后重试」、保存禁用；
 * ③ 网络成功 + 本机 `loc-*` 账户 → 合并出现且带「待同步」后缀；
 * ④ 网络成功时服务端账户不重复追加（数量断言）；
 * ⑤ 分录含合成负 id → 强制本地队列，`transactionApi.create` 绝不调用；
 * ⑥ 离线编辑入口显式禁用（提示 + 保存按钮 disabled）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import { ApiError } from '@/api/errors'
import { syntheticId } from '@/core/sync/accountAdapter'
import type { LocalAccount } from '@/core/sync/models'

import RecordSheet from './RecordSheet.vue'

const h = vi.hoisted(() => ({
  list: vi.fn(),
  listCommodities: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  getCachedAccounts: vi.fn(),
  recordTxnOffline: vi.fn(),
  readDraft: vi.fn(),
  writeDraft: vi.fn(),
  offline: true as boolean,
  editingTxn: null as Record<string, unknown> | null,
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.list },
  commodityApi: { list: h.listCommodities },
  transactionApi: { create: h.create, update: h.update },
  newIdempotencyKey: () => 'OFF-KEY',
}))

vi.mock('@/stores/session', () => ({
  useSessionStore: () => ({
    ledgerId: 7,
    isViewer: false,
    get offline() {
      return h.offline
    },
    get isOffline() {
      return h.offline
    },
    defaultCommodity: 'CNY',
    ledgerName: '家庭账本',
    get ledgers() {
      return [{ id: 7, name: '家庭账本', opening_date: '2020-01-01' }]
    },
  }),
}))

vi.mock('@/stores/recordSheet', () => ({
  useRecordSheetStore: () => ({
    get editingTxn() {
      return h.editingTxn
    },
    notifySaved: vi.fn(),
    notifyChanged: vi.fn(),
  }),
}))

vi.mock('@/stores/privacy', () => ({ usePrivacyStore: () => ({ enabled: false }) }))

vi.mock('@/stores/sync', () => ({
  useSyncStore: () => ({
    getCachedAccounts: h.getCachedAccounts,
    recordTxnOffline: h.recordTxnOffline,
  }),
}))

vi.mock('@/core/storage', () => ({
  readDraft: h.readDraft,
  writeDraft: h.writeDraft,
  clearDraft: vi.fn(),
  readDefaultAccounts: () => ({}),
  setDefaultAccount: vi.fn(),
}))

/** 服务端账户（在线路径）。 */
const SERVER_ACCOUNTS = [
  { id: 1, uuid: 'u-cash', name: 'Assets:Cash', display_name: '现金', type: 'Assets', sort_order: 0, open_date: '2020-01-01', balances: { CNY: '100.00' } },
  { id: 2, uuid: 'u-card', name: 'Assets:Card', display_name: '招行卡', type: 'Assets', sort_order: 1, open_date: '2020-01-01', balances: { CNY: '900.00' } },
  { id: 3, uuid: 'u-food', name: 'Expenses:Food', display_name: '餐饮', type: 'Expenses', sort_order: 0, open_date: '2020-01-01' },
]

/** IndexedDB 账户快照（离线路径；uuid 为本地 `loc-*`）。 */
const CACHED_ACCOUNTS: LocalAccount[] = [
  { uuid: 'loc-cash', name: 'Assets:Cash', display_name: '现金', type: 'Assets', open_date: '2020-01-01', sort_order: 0 },
  { uuid: 'loc-food', name: 'Expenses:Food', display_name: '餐饮', type: 'Expenses', open_date: '2020-01-01', sort_order: 0 },
]

const CASH_ID = syntheticId('loc-cash')
const FOOD_ID = syntheticId('loc-food')

async function mountSheet(): Promise<VueWrapper> {
  const wrapper = mount(RecordSheet)
  await flushPromises()
  return wrapper
}

async function press(wrapper: VueWrapper, label: string): Promise<void> {
  const key = wrapper.findAll('.rs-key').find((button) => button.text() === label)
  expect(key, `键位 ${label} 不存在`).toBeDefined()
  await key!.trigger('click')
}

async function typeExpression(wrapper: VueWrapper, expression: string): Promise<void> {
  for (const char of expression.split('')) {
    const label = char === '*' ? '×' : char === '/' ? '÷' : char === '-' ? '−' : char
    await press(wrapper, label)
  }
  await flushPromises()
}

function networkDown(): ApiError {
  return new ApiError(0, '网络不可用', { code: 'network_error' })
}

beforeEach(() => {
  h.list.mockReset()
  h.list.mockResolvedValue({ accounts: SERVER_ACCOUNTS })
  h.listCommodities.mockReset()
  h.listCommodities.mockResolvedValue({ commodities: [{ symbol: 'CNY' }] })
  h.create.mockReset()
  h.create.mockResolvedValue({ id: 1, uuid: 'off-1', date: '2026-01-01', postings: 2, idempotent: false })
  h.update.mockReset()
  h.getCachedAccounts.mockReset()
  h.getCachedAccounts.mockResolvedValue([])
  h.recordTxnOffline.mockReset()
  h.recordTxnOffline.mockResolvedValue(undefined)
  h.readDraft.mockReset()
  h.readDraft.mockReturnValue(null)
  h.writeDraft.mockReset()
  h.offline = true
  h.editingTxn = null
})

describe('离线兜底：IndexedDB 账户可用', () => {
  it('网络失败但有本地快照：选择器非空 + 离线提示，保存走本地队列', async () => {
    h.list.mockRejectedValue(networkDown())
    h.getCachedAccounts.mockResolvedValue(CACHED_ACCOUNTS)
    const wrapper = await mountSheet()

    // 轻量提示（非弹窗）可见，且不是错误红条。
    expect(wrapper.find('.js-offline-hint').exists()).toBe(true)
    expect(wrapper.find('.js-offline-hint').text()).toContain('本地缓存')
    expect(wrapper.find('.rs-alert--error').exists()).toBe(false)

    // 资金选择器非空，且拿到的正是合成本地 id。
    await wrapper.find('.js-fund-chip').trigger('click')
    await flushPromises()
    const fundRows = wrapper.findAll('.js-pop-fund button[data-account]')
    expect(fundRows.length).toBeGreaterThan(0)
    expect(fundRows.map((row) => row.attributes('data-account'))).toContain(String(CASH_ID))

    await typeExpression(wrapper, '88')
    await press(wrapper, '保存')
    await flushPromises()

    expect(h.create).not.toHaveBeenCalled()
    expect(h.recordTxnOffline).toHaveBeenCalledTimes(1)
    const [txn] = h.recordTxnOffline.mock.calls[0] as [{ postings: Array<{ account_uuid: string }> }]
    const uuids = txn.postings.map((posting) => posting.account_uuid).sort()
    expect(uuids).toEqual(['loc-cash', 'loc-food'])
    // 离线票面：成功态而非错误态。
    expect(wrapper.find('.rs-alert--error').exists()).toBe(false)
    expect(wrapper.text()).toContain('已保存在本机')
    wrapper.unmount()
  })

  it('网络失败且本地快照为空：显式空态，不白屏也不可保存', async () => {
    h.list.mockRejectedValue(networkDown())
    h.getCachedAccounts.mockResolvedValue([])
    const wrapper = await mountSheet()

    const alert = wrapper.find('.rs-alert--error')
    expect(alert.exists()).toBe(true)
    expect(alert.attributes('data-offline-empty')).toBe('1')
    expect(alert.text()).toContain('暂无可用账户，请联网后重试')
    // 空态下没有账户可选，保存按钮必须 disabled（不留「点了没反应」的假可用）。
    await typeExpression(wrapper, '88')
    expect((wrapper.find('.rs-key--save').element as HTMLButtonElement).disabled).toBe(true)
    expect(h.recordTxnOffline).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('在线合并：本机待同步账户', () => {
  it('网络成功时并入 loc-* 账户并标记「待同步」，服务端账户不重复', async () => {
    h.offline = false
    h.getCachedAccounts.mockResolvedValue(CACHED_ACCOUNTS)
    const wrapper = await mountSheet()

    expect(wrapper.find('.js-offline-hint').exists()).toBe(false)
    await wrapper.find('.js-fund-chip').trigger('click')
    await flushPromises()
    const rows = wrapper.findAll('.js-pop-fund button[data-account]')
    const ids = rows.map((row) => row.attributes('data-account'))
    // 服务端 2 个资金账户 + 本机 1 个待同步资金账户，一个不多一个不少。
    expect(ids).toEqual(['1', '2', String(CASH_ID)])
    // 服务端账户不重复：同 uuid 的 loc-* 快照被跳过，没有出现第二行「现金」。
    expect(ids.filter((id) => id === '1')).toHaveLength(1)
    const pendingRow = rows.find((row) => row.attributes('data-account') === String(CASH_ID))
    expect(pendingRow!.text()).toContain('待同步')
    const serverRow = rows.find((row) => row.attributes('data-account') === '1')
    expect(serverRow!.text()).not.toContain('待同步')
    wrapper.unmount()
  })

  it('分录含合成负 id 时强制离线队列，绝不调用 transactionApi.create', async () => {
    h.offline = false
    h.getCachedAccounts.mockResolvedValue(CACHED_ACCOUNTS)
    const wrapper = await mountSheet()

    // 选中本机待同步的支出分类（合成负 id）。
    await wrapper.find(`.rs-cat[data-cat="${FOOD_ID}"]`).trigger('click')
    await flushPromises()
    await typeExpression(wrapper, '66')
    await press(wrapper, '保存')
    await flushPromises()

    expect(h.create).not.toHaveBeenCalled()
    expect(h.recordTxnOffline).toHaveBeenCalledTimes(1)
    const [payload] = h.recordTxnOffline.mock.calls[0] as [{ postings: Array<{ account_uuid: string }> }]
    expect(payload.postings.map((posting) => posting.account_uuid)).toContain('loc-food')
    wrapper.unmount()
  })
})

describe('离线编辑：显式禁用', () => {
  it('编辑态 + 离线账户：给「需联网」提示，保存按钮 disabled', async () => {
    h.list.mockRejectedValue(networkDown())
    h.getCachedAccounts.mockResolvedValue(CACHED_ACCOUNTS)
    h.editingTxn = {
      uuid: 'u-txn-1',
      date: '2020-06-01',
      flag: '*',
      description: '午餐',
      tags: [],
      postings: [
        { account_id: 3, commodity: 'CNY', amount: '-30.00' },
        { account_id: 1, commodity: 'CNY', amount: '30.00' },
      ],
    }
    const wrapper = await mountSheet()

    const banner = wrapper.find('.js-edit-offline')
    expect(banner.exists()).toBe(true)
    expect(banner.text()).toContain('修改需联网')
    const save = wrapper.find('[data-act="save"]')
    expect(save.exists()).toBe(true)
    expect((save.element as HTMLButtonElement).disabled).toBe(true)
    expect(h.create).not.toHaveBeenCalled()
    expect(h.recordTxnOffline).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
