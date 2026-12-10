// @vitest-environment jsdom
/**
 * NlResultSheet 回归（nlq Round 2 结果浮层）
 *
 * 覆盖：
 * 1. 分类排行金额 / 占比正确，**内部转账与收入不计入**（构造 1 笔转账）；
 * 2. 查询完成不改变路由（router.push 零调用），只有「在统计页看全部」才跳转；
 * 3. 跨月问法如实说明实际统计区间（单月口径）；
 * 4. 分类前缀口径：只在分录级过滤（同一交易其它分类不混入）；
 * 5. 空区间 / 错误态。
 */
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TransactionView } from '@/api/types'
import type { NlQuery } from '@/core/nlq'
import { useLedgerDataStore } from '@/stores/ledgerData'

import NlResultSheet from './NlResultSheet.vue'

enableAutoUnmount(afterEach)

const h = vi.hoisted(() => ({
  push: vi.fn(),
  txnListPage: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: h.push }),
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: vi.fn() },
  transactionApi: { list: vi.fn(), listPage: h.txnListPage },
  authApi: { me: vi.fn(), login: vi.fn(), logout: vi.fn(), changePassword: vi.fn() },
  ledgerApi: { list: vi.fn() },
  setLedgerIdProvider: vi.fn(),
}))

/** 2025 年 10 月的查询（单月半开区间）。 */
const OCT_QUERY: NlQuery = {
  intent: 'expense_breakdown',
  range: { from: '2025-10-01', to: '2025-11-01' },
  rangeLabel: '2025年10月',
  categoryPrefix: null,
  categoryLabel: null,
}

/** 跨三个月（8~10 月）的查询：P0 只统计最后一月（10 月）。 */
const SPAN_QUERY: NlQuery = {
  ...OCT_QUERY,
  range: { from: '2025-08-01', to: '2025-11-01' },
  rangeLabel: '最近三个月（2025年8月至10月）',
}

function txn(
  uuid: string,
  date: string,
  postings: Array<{ account_id: number; account: string; commodity: string; amount: string }>,
): TransactionView {
  return {
    id: Math.abs(uuid.length * 7),
    uuid,
    date,
    flag: '*',
    description: '测试',
    created_by_name: '寇豆码',
    postings,
  }
}

/** 10 月数据：食品 300 + 交通 100 + 1 笔内部转账（500，不应计入）。 */
function octoberTxns(): TransactionView[] {
  return [
    txn('t-food', '2025-10-05', [
      { account_id: 1, account: 'Expenses:食品饮料:食品', commodity: 'CNY', amount: '300.00' },
      { account_id: 3, account: 'Assets:银行卡', commodity: 'CNY', amount: '-300.00' },
    ]),
    txn('t-traffic', '2025-10-08', [
      { account_id: 2, account: 'Expenses:交通:地铁', commodity: 'CNY', amount: '100.00' },
      { account_id: 3, account: 'Assets:银行卡', commodity: 'CNY', amount: '-100.00' },
    ]),
    // 内部转账：两侧都是 Assets，不计入支出。
    txn('t-transfer', '2025-10-09', [
      { account_id: 3, account: 'Assets:银行卡', commodity: 'CNY', amount: '-500.00' },
      { account_id: 4, account: 'Assets:现金', commodity: 'CNY', amount: '500.00' },
    ]),
  ]
}

function seedAccounts(): void {
  useLedgerDataStore().accounts = [
    { id: 1, name: 'Expenses:食品饮料:食品', display_name: '食品', uuid: 'a1', type: 'Expenses', open_date: '2025-01-01', sort_order: 0 },
    { id: 2, name: 'Expenses:交通:地铁', display_name: '地铁', uuid: 'a2', type: 'Expenses', open_date: '2025-01-01', sort_order: 1 },
    { id: 3, name: 'Assets:银行卡', display_name: '银行卡', uuid: 'a3', type: 'Assets', open_date: '2025-01-01', sort_order: 2 },
    { id: 4, name: 'Assets:现金', display_name: '现金', uuid: 'a4', type: 'Assets', open_date: '2025-01-01', sort_order: 3 },
  ]
}

beforeEach(() => {
  // jsdom 未实现 window.scrollTo（SelectSheet 滚动锁会调用）：以空实现兜底。
  ;(window as unknown as { scrollTo: () => void }).scrollTo = vi.fn()

  setActivePinia(createPinia())
  h.push.mockReset()
  h.txnListPage.mockReset()
  h.txnListPage.mockResolvedValue({ transactions: octoberTxns() })
  seedAccounts()
})

async function mountSheet(
  query: NlQuery = OCT_QUERY,
  overrides: { open?: boolean; text?: string; statsQuery?: Record<string, string> | null } = {},
): Promise<ReturnType<typeof mount<typeof NlResultSheet>>> {
  const defaultStatsQuery = { from: query.range.from, to: query.range.to, currency: 'CNY' }
  const wrapper = mount(NlResultSheet, {
    props: {
      open: overrides.open ?? true,
      query,
      text: overrides.text ?? '这个月餐饮花了多少',
      // null 是显式值（不渲染次路径），只有 undefined 才回退默认 query。
      statsQuery: overrides.statsQuery === undefined ? defaultStatsQuery : overrides.statsQuery,
    },
  })
  await flushPromises()
  return wrapper
}

describe('分类排行（核心答案）', () => {
  it('多分类金额 / 占比正确，内部转账与收入不计入', async () => {
    const wrapper = await mountSheet()
    const rows = wrapper.findAll('[data-testid="nlr-row"]')
    expect(rows).toHaveLength(2)
    // 排行降序：食品 300（75%）→ 地铁 100（25%）；转账 500 完全不出现。
    expect(rows[0]!.text()).toContain('食品')
    expect(rows[0]!.text()).toContain('¥ 300.00')
    expect(rows[0]!.text()).toContain('75%')
    expect(rows[1]!.text()).toContain('地铁')
    expect(rows[1]!.text()).toContain('¥ 100.00')
    expect(rows[1]!.text()).toContain('25%')
    // 支出合计只算 400（转账 500 不计入）。
    expect(wrapper.find('[data-commodity="CNY"]').text()).toContain('¥ 400.00')
    // 占比条是纯 CSS 宽度（无图表）。
    const bar = rows[0]!.find('.nlr__bar i')
    expect((bar.element as HTMLElement).style.width).toBe('75%')
  })

  it('取数走既有 /api/transactions（不传 limit，全量）', async () => {
    await mountSheet()
    expect(h.txnListPage).toHaveBeenCalledWith({ from: '2025-10-01', to: '2025-11-01' })
  })

  it('分类前缀只在分录级过滤：餐饮范围只剩食品 300', async () => {
    const wrapper = await mountSheet({
      ...OCT_QUERY,
      categoryPrefix: 'Expenses:食品饮料',
      categoryLabel: '餐饮',
    })
    const rows = wrapper.findAll('[data-testid="nlr-row"]')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.text()).toContain('食品')
    expect(rows[0]!.text()).toContain('¥ 300.00')
    expect(rows[0]!.text()).toContain('100%')
    expect(wrapper.find('[data-testid="nlr-scope"]').text()).toContain('餐饮')
  })
})

describe('口径与实际一致', () => {
  it('问句回显 + 口径说明行（仅支出 / 分币种）', async () => {
    const wrapper = await mountSheet()
    expect(wrapper.find('[data-testid="nlr-echo"]').text()).toContain('这个月餐饮花了多少')
    const scope = wrapper.find('[data-testid="nlr-scope"]').text()
    expect(scope).toContain('仅支出')
    expect(scope).toContain('内部转账')
    expect(scope).toContain('分币种')
  })

  it('单月查询展示统计区间且无跨月说明', async () => {
    const wrapper = await mountSheet()
    expect(wrapper.find('[data-testid="nlr-window"]').text()).toContain('2025年10月')
    expect(wrapper.find('[data-testid="nlr-span"]').exists()).toBe(false)
  })

  it('跨月问法：如实说明只统计最后一月（不得让人以为算了三个月）', async () => {
    const wrapper = await mountSheet(SPAN_QUERY)
    const span = wrapper.find('[data-testid="nlr-span"]')
    expect(span.exists()).toBe(true)
    expect(span.text()).toContain('覆盖 3 个月')
    expect(span.text()).toContain('仅统计 2025年10月')
    expect(wrapper.find('[data-testid="nlr-window"]').text()).toContain('2025年10月')
  })
})

describe('路由不变（唯一 push 在次路径）', () => {
  it('加载 / 展示全程零 router.push', async () => {
    const wrapper = await mountSheet()
    expect(h.push).not.toHaveBeenCalled()
    // 关闭也不跳转。
    await wrapper.find('[data-testid="nlr-close"]').trigger('click')
    expect(h.push).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('「在统计页看全部」→ 透传同一 query 跳 /stats（唯一 push 场景）', async () => {
    const statsQuery = { from: '2025-10-01', to: '2025-11-01', scope: 'all', level: 'category', top: '8', currency: 'CNY' }
    const wrapper = await mountSheet(OCT_QUERY, { statsQuery })
    await wrapper.find('[data-testid="nlr-open-stats"]').trigger('click')
    expect(h.push).toHaveBeenCalledTimes(1)
    expect(h.push).toHaveBeenCalledWith({ name: 'stats', query: statsQuery })
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('statsQuery 为 null 时不渲染次路径按钮', async () => {
    const wrapper = await mountSheet(OCT_QUERY, { statsQuery: null })
    expect(wrapper.find('[data-testid="nlr-open-stats"]').exists()).toBe(false)
  })
})

describe('意图差异（承诺与交付一致）', () => {
  it('构成意图：标题为「支出构成」，无能力边界说明', async () => {
    const wrapper = await mountSheet()
    expect(wrapper.text()).toContain('支出构成')
    expect(wrapper.find('[data-testid="nlr-intent-note"]').exists()).toBe(false)
  })

  it('趋势意图：显式降级（P1 支持），文案不出现任何承诺性表述', async () => {
    const wrapper = await mountSheet({ ...SPAN_QUERY, intent: 'expense_trend' })
    expect(wrapper.text()).toContain('P0 分类排行')
    const note = wrapper.find('[data-testid="nlr-intent-note"]')
    expect(note.exists()).toBe(true)
    expect(note.text()).toContain('先给你分类排行')
    expect(note.text()).toContain('P1 支持')
    // 承诺性表述一律不得出现。
    expect(wrapper.text()).not.toContain('趋势图')
    expect(wrapper.text()).not.toContain('对比结果')
  })

  it('对比意图：显式降级（P1 支持），文案不出现承诺性表述', async () => {
    const wrapper = await mountSheet({
      ...SPAN_QUERY,
      intent: 'expense_compare',
      rangeLabel: '上个月与这个月',
    })
    const note = wrapper.find('[data-testid="nlr-intent-note"]')
    expect(note.exists()).toBe(true)
    expect(note.text()).toContain('跨月对比在 P1 支持')
    expect(wrapper.text()).not.toContain('对比结果')
    expect(wrapper.text()).not.toContain('趋势图')
  })

  it('总额意图：标题为「支出合计」', async () => {
    const wrapper = await mountSheet({ ...OCT_QUERY, intent: 'expense_total' })
    expect(wrapper.text()).toContain('支出合计')
  })
})

describe('空态与错误态', () => {
  it('区间无支出 → 空态文案', async () => {
    h.txnListPage.mockResolvedValue({ transactions: [] })
    const wrapper = await mountSheet()
    expect(wrapper.find('[data-testid="nlr-empty"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="nlr-row"]')).toHaveLength(0)
  })

  it('取数失败 → 错误态 + 重试', async () => {
    h.txnListPage.mockRejectedValue(new Error('boom'))
    const wrapper = await mountSheet()
    expect(wrapper.text()).toContain('统计失败')
    h.txnListPage.mockResolvedValue({ transactions: octoberTxns() })
    await wrapper.find('[data-testid="nlr-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="nlr-row"]')).toHaveLength(2)
  })

  it('未打开不加载任何数据', async () => {
    await mountSheet(OCT_QUERY, { open: false })
    expect(h.txnListPage).not.toHaveBeenCalled()
  })
})
