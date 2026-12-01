// @vitest-environment jsdom
/**
 * 记账页账户本地兜底（批 1b / P0-2）——QA 独立补测
 *
 * 工程师自带用例（RecordSheet.offline.test.ts）覆盖了 AC10/11/12/14/16；
 * 本文件只补它没覆盖、且属于验收/对抗清单的缺口：
 * - AC13：本地缓存里的**关户账户**不得出现在资金 / 分类选择器；
 * - AC15：全正 id 的在线记账仍走 transactionApi.create（不能被误判离线）；
 * - AC17：IDB 读取抛错时优雅降级为空态，不崩、不白屏；
 * - AC18：IDB 的 `loc-*` 账户与网络账户 **uuid 相同** 时去重、不重复追加；
 * - AC19：同一笔分录正负 id 混用 → 整体走离线队列，绝不发在线 create。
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
  newIdempotencyKey: () => 'QA-KEY',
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

const SERVER_CASH = {
  id: 1,
  uuid: 'u-cash',
  name: 'Assets:Cash',
  display_name: '现金',
  type: 'Assets',
  sort_order: 0,
  open_date: '2020-01-01',
  balances: { CNY: '100.00' },
}
const SERVER_CARD = {
  id: 2,
  uuid: 'u-card',
  name: 'Assets:Card',
  display_name: '招行卡',
  type: 'Assets',
  sort_order: 1,
  open_date: '2020-01-01',
  balances: { CNY: '900.00' },
}
const SERVER_FOOD = {
  id: 3,
  uuid: 'u-food',
  name: 'Expenses:Food',
  display_name: '餐饮',
  type: 'Expenses',
  sort_order: 0,
  open_date: '2020-01-01',
}

const CACHED_CASH: LocalAccount = {
  uuid: 'loc-cash',
  name: 'Assets:Cash',
  display_name: '现金',
  type: 'Assets',
  open_date: '2020-01-01',
  sort_order: 0,
}
const CACHED_FOOD: LocalAccount = {
  uuid: 'loc-food',
  name: 'Expenses:Food',
  display_name: '餐饮',
  type: 'Expenses',
  open_date: '2020-01-01',
  sort_order: 0,
}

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

function fundIds(wrapper: VueWrapper): string[] {
  return wrapper
    .findAll('.js-pop-fund button[data-account]')
    .map((row) => row.attributes('data-account') ?? '')
}

function categoryIds(wrapper: VueWrapper): string[] {
  return wrapper.findAll('.rs-cat[data-cat]').map((row) => row.attributes('data-cat') ?? '')
}

function networkDown(): ApiError {
  return new ApiError(0, '网络不可用', { code: 'network_error' })
}

beforeEach(() => {
  h.list.mockReset()
  h.list.mockResolvedValue({ accounts: [SERVER_CASH, SERVER_CARD, SERVER_FOOD] })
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

describe('AC13 缓存含关户账户：不可选', () => {
  it('关户资金账户 / 关户分类均不出现在选择器，开账户仍可用', async () => {
    h.list.mockRejectedValue(networkDown())
    h.getCachedAccounts.mockResolvedValue([
      { ...CACHED_CASH, close_date: '2020-06-30' },
      { ...CACHED_FOOD, close_date: '2020-06-30' },
      { ...CACHED_CASH, uuid: 'loc-wallet', display_name: '钱包' },
      { ...CACHED_FOOD, uuid: 'loc-meal', display_name: '三餐' },
    ])
    const wrapper = await mountSheet()

    // 关户账户仍在 accounts 里（用于历史展示），但选择器必须排除。
    expect(fundIds(wrapper)).not.toContain(String(CASH_ID))
    expect(fundIds(wrapper)).toContain(String(syntheticId('loc-wallet')))
    expect(categoryIds(wrapper)).not.toContain(String(FOOD_ID))
    expect(categoryIds(wrapper)).toContain(String(syntheticId('loc-meal')))

    // 只给关户账户时，保存不可用（不能拿关户账户记账）。
    expect(wrapper.find('.js-offline-hint').exists()).toBe(true)
    wrapper.unmount()

    h.getCachedAccounts.mockResolvedValue([{ ...CACHED_CASH, close_date: '2020-06-30' }, CACHED_FOOD])
    const closedOnly = await mountSheet()
    expect(fundIds(closedOnly)).toHaveLength(0)
    await typeExpression(closedOnly, '12')
    expect((closedOnly.find('.rs-key--save').element as HTMLButtonElement).disabled).toBe(true)
    closedOnly.unmount()
  })
})

describe('AC15 在线全正 id：不能被误判成离线', () => {
  it('网络正常且无 loc- 账户 → 保存走 transactionApi.create，仅 1 次', async () => {
    h.offline = false
    h.getCachedAccounts.mockResolvedValue([])
    const wrapper = await mountSheet()

    expect(wrapper.find('.js-offline-hint').exists()).toBe(false)
    await typeExpression(wrapper, '45')
    await press(wrapper, '保存')
    await flushPromises()

    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.recordTxnOffline).not.toHaveBeenCalled()
    const [payload] = h.create.mock.calls[0] as [{ postings: Array<{ account_id: number }> }]
    expect(payload.postings.every((posting) => posting.account_id > 0)).toBe(true)
    wrapper.unmount()
  })
})

describe('AC17 IDB 读取失败：优雅降级', () => {
  it('getCachedAccounts 抛错 → 显示空态而不是崩溃 / 无限转圈', async () => {
    h.list.mockRejectedValue(networkDown())
    h.getCachedAccounts.mockRejectedValue(new Error('IndexedDB 不可用（隐私模式）'))
    const wrapper = await mountSheet()

    const alert = wrapper.find('.rs-alert--error')
    expect(alert.exists()).toBe(true)
    expect(alert.attributes('data-offline-empty')).toBe('1')
    expect(alert.text()).toContain('暂无可用账户')
    expect(wrapper.findAll('.js-pop-fund button[data-account]')).toHaveLength(0)

    await typeExpression(wrapper, '9')
    expect((wrapper.find('.rs-key--save').element as HTMLButtonElement).disabled).toBe(true)
    wrapper.unmount()
  })
})

describe('AC18 uuid 冲突去重', () => {
  it('IDB 的 loc- 账户与网络账户 uuid 相同 → 只保留网络那条', async () => {
    h.offline = false
    // 构造冲突：网络账户的 uuid 就是本地 loc- 前缀值。
    h.list.mockResolvedValue({
      accounts: [
        { ...SERVER_CASH, uuid: 'loc-cash', display_name: '现金' },
        { ...SERVER_FOOD, uuid: 'loc-food' },
      ],
    })
    h.getCachedAccounts.mockResolvedValue([CACHED_CASH, CACHED_FOOD])
    const wrapper = await mountSheet()

    const ids = fundIds(wrapper)
    expect(ids).toEqual(['1'])
    expect(ids).not.toContain(String(CASH_ID))
    // 分类同理：不出现第二条「餐饮」。
    expect(categoryIds(wrapper)).toEqual(['3'])
    wrapper.unmount()
  })
})

describe('AC19 正负 id 混用', () => {
  it('同一笔分录既有服务端账户又有本地 loc- 账户 → 整体走离线队列', async () => {
    h.offline = false
    h.getCachedAccounts.mockResolvedValue([CACHED_CASH])
    const wrapper = await mountSheet()

    // 资金账户切到本地 loc-cash（负 id），分类保持服务端 u-food（正 id）。
    const localFund = wrapper
      .findAll('.js-pop-fund button[data-account]')
      .find((row) => row.attributes('data-account') === String(CASH_ID))
    expect(localFund).toBeDefined()
    await localFund!.trigger('click')
    await flushPromises()

    await typeExpression(wrapper, '33')
    await press(wrapper, '保存')
    await flushPromises()

    expect(h.create).not.toHaveBeenCalled()
    expect(h.recordTxnOffline).toHaveBeenCalledTimes(1)
    const [, pending] = h.recordTxnOffline.mock.calls[0] as [
      { postings: Array<{ account_uuid: string }> },
      { entity_type: string; key: string },
    ]
    // 正 id 的服务端账户也一起按 uuid 落进同一笔离线交易。
    const txn = h.recordTxnOffline.mock.calls[0][0] as { postings: Array<{ account_uuid: string }> }
    expect(txn.postings.map((posting) => posting.account_uuid).sort()).toEqual(['loc-cash', 'u-food'])
    expect(pending.entity_type).toBe('transaction')
    wrapper.unmount()
  })
})
