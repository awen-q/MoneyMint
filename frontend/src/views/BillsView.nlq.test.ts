// @vitest-environment jsdom
/**
 * BillsView × NlQueryCard 挂载位置回归（nlq Round 3，必修 2）
 *
 * 两条验收：
 * 1. **ready 态**：卡片渲染在 StateCard 插槽内、指标带（`.metrics`）之后、
 *    折线卡（`.bills__card--chart`）之前 —— 回访/节律提醒不用滚过整月列表；
 * 2. **非 ready 态**（空账本）：StateCard 不渲染默认插槽，卡片由插槽外的
 *    兜底实例渲染 —— 空账本回访卡仍能出；两种形态**互斥、同屏仅一个实例**。
 */
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AccountView, TransactionView } from '@/api/types'
import { NL_PREF_KEY_PREFIX } from '@/core/nlq'
import { useLedgerDataStore } from '@/stores/ledgerData'
import { useNlqStore } from '@/stores/nlq'
import { usePeriodStore } from '@/stores/period'
import { useSessionStore } from '@/stores/session'

import StateCard from '@/components/shell/StateCard.vue'

import BillsView from './BillsView.vue'

enableAutoUnmount(afterEach)

const h = vi.hoisted(() => ({
  accountList: vi.fn(),
  txnList: vi.fn(),
  txnListPage: vi.fn(),
  identityCheck: vi.fn(),
  me: vi.fn(),
  ledgerList: vi.fn(),
  push: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.accountList },
  transactionApi: { list: h.txnList, listPage: h.txnListPage },
  authApi: { me: h.me, login: vi.fn(), logout: vi.fn(), changePassword: vi.fn() },
  ledgerApi: { list: h.ledgerList },
  identityApi: { check: h.identityCheck },
  setLedgerIdProvider: vi.fn(),
  ApiError: class MockApiError extends Error {},
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: h.push, replace: h.push }),
  useRoute: () => ({ query: {}, params: {} }),
}))

const TrendStub = { template: '<div class="trend-stub" />' }

/** 固定「今天」：2026-11-26（节律窗口内）；上次打开 2026-11-20 → 回访卡。 */
const NOW = new Date(2026, 10, 26, 9, 0, 0)

const ACCOUNTS: AccountView[] = [
  {
    id: 1,
    name: 'Assets:Bank',
    uuid: 'uuid-1',
    type: 'Assets',
    open_date: '2026-01-01',
    sort_order: 0,
    balances: { CNY: '1000.00' },
  },
  {
    id: 2,
    name: 'Expenses:Food',
    uuid: 'uuid-2',
    type: 'Expenses',
    open_date: '2026-01-01',
    sort_order: 1,
  },
]

const NOV_TXN: TransactionView = {
  id: 101,
  uuid: 't-101',
  date: '2026-11-05',
  flag: '*',
  description: '午饭',
  created_by_name: '林小满',
  postings: [
    { account_id: 2, account: 'Expenses:Food', commodity: 'CNY', amount: '38.00' },
    { account_id: 1, account: 'Assets:Bank', commodity: 'CNY', amount: '-38.00' },
  ],
}

function seedPref(): void {
  localStorage.setItem(
    `${NL_PREF_KEY_PREFIX}guest`,
    JSON.stringify({ tier: 'quiet', dismissCount: 0, lastOpenAt: '2026-11-20' }),
  )
}

let pinia: ReturnType<typeof createPinia>

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  localStorage.clear()
  // sessionStorage 也要清：会话镜像（fambean.nlquery.session.*）会跨用例残留，
  // 不清的话第二个用例的 initSession 会误判「本会话已出过卡」而不出回访卡。
  sessionStorage.clear()
  pinia = createPinia()
  setActivePinia(pinia)
  for (const spy of Object.values(h)) {
    spy.mockReset()
  }
  h.accountList.mockResolvedValue({ accounts: ACCOUNTS })
  h.txnList.mockResolvedValue({ transactions: [NOV_TXN] })
  h.txnListPage.mockResolvedValue({ transactions: [NOV_TXN] })
  h.identityCheck.mockResolvedValue({
    balanced: true,
    diffs: [],
    posting_count: 2,
    checked_at: '2026-11-25T00:00:00Z',
    duration_ms: 1,
  })
  h.me.mockResolvedValue({ user: null })
  h.ledgerList.mockResolvedValue({ ledgers: [] })

  const session = useSessionStore()
  session.ledgerId = 7
  usePeriodStore().setBillsMonth(2026, 11)
  seedPref()
  // 会话初始化（App.vue 的等价调用）→ 距上次打开 6 天 → 回访卡入 sessionCard。
  useNlqStore().initSession(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('NlQueryCard 挂载位置（互斥、单实例）', () => {
  it('ready 态：卡片在指标带之后、折线卡之前，且输出在 StateCard 插槽内', async () => {
    const data = useLedgerDataStore()
    data.txns = [NOV_TXN]
    data.accounts = ACCOUNTS
    data.loaded = true
    data.error = ''
    data.fullReady = true
    vi.spyOn(data, 'ensure').mockResolvedValue(undefined)

    const wrapper = mount(BillsView, {
      global: { plugins: [pinia], stubs: { TrendChart: TrendStub } },
    })
    await flushPromises()

    const cards = wrapper.findAll('[data-testid="nlq-card"]')
    expect(cards).toHaveLength(1)
    const cardEl = cards[0]!.element

    // 位置：.metrics 之后、折线卡之前（同一文档流顺序）。
    const metrics = wrapper.find('.metrics').element
    const chart = wrapper.find('.bills__card--chart').element
    expect(metrics.compareDocumentPosition(cardEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(cardEl.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // 在 StateCard 插槽内（ready 态的实例）。
    const stateCard = wrapper.findComponent(StateCard)
    expect(stateCard.exists()).toBe(true)
    expect(stateCard.element.contains(cardEl)).toBe(true)
  })

  it('空账本（非 ready）：卡片由 StateCard 外的兜底实例渲染，仍只有一张', async () => {
    const data = useLedgerDataStore()
    data.txns = []
    data.accounts = ACCOUNTS
    data.loaded = true
    data.error = ''
    data.fullReady = true
    vi.spyOn(data, 'ensure').mockResolvedValue(undefined)

    const wrapper = mount(BillsView, {
      global: { plugins: [pinia], stubs: { TrendChart: TrendStub } },
    })
    await flushPromises()

    // 空态：StateCard 只渲染空占位（默认插槽内容不出现）。
    expect(wrapper.find('.metrics').exists()).toBe(false)
    const cards = wrapper.findAll('[data-testid="nlq-card"]')
    expect(cards).toHaveLength(1)
    // 卡片在 StateCard 之外（兜底实例），回访卡不被空态吞掉。
    const stateCard = wrapper.findComponent(StateCard)
    expect(stateCard.element.contains(cards[0]!.element)).toBe(false)
    expect(cards[0]!.text()).toContain('好几天没来了')
  })
})
