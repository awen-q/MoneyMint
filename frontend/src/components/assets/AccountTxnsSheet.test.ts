// @vitest-environment jsdom
/**
 * 账户交易抽屉（资产行下钻，方案 B）回归。
 *
 * 分页三件事照抄 `SearchView.test.ts` 的口径（同一套服务端键集分页契约）：
 * 1. 首屏带 `limit: 20` 且**不带** cursor，`with=summary`；「共 N 笔」取服务端总数，
 *    不拿本页行数冒充；
 * 2. 「加载更多」带上次 `next_cursor`，`account` 原样带上，追加而不是替换；
 * 3. **乱序丢弃（gen）**：换账户后先发后到的慢响应不得覆盖后发的快响应 ——
 *    `AbortController` 只取消在飞请求，已回包的响应仍需按代际丢弃。
 *
 * 另守两条本组件独有的护栏：
 * - 关闭后不再请求、在途响应作废（抽屉关着还在改列表是纯 bug）；
 * - `has_more=true` 但 `next_cursor` 为空 → 按到底处理（否则「加载更多」死循环）。
 */
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TransactionListPage, TransactionView } from '@/api/types'
import { useLedgerDataStore } from '@/stores/ledgerData'

import AccountTxnsSheet from './AccountTxnsSheet.vue'

const h = vi.hoisted(() => ({
  listPage: vi.fn(),
  list: vi.fn(),
  accountList: vi.fn(),
  ledgerList: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  transactionApi: { list: h.list, listPage: h.listPage },
  accountApi: { list: h.accountList },
  ledgerApi: { list: h.ledgerList },
  authApi: { me: vi.fn(), login: vi.fn(), logout: vi.fn(), changePassword: vi.fn() },
  setLedgerIdProvider: vi.fn(),
}))

enableAutoUnmount(afterEach)

function makeTxn(id: number): TransactionView {
  return {
    id,
    uuid: `txn-${id}`,
    date: '2026-11-16',
    flag: '*',
    description: `交易 ${id}`,
    created_by_name: '阿文',
    postings: [
      { account_id: 1, account: 'Assets:Bank', commodity: 'CNY', amount: '-10.00' },
      { account_id: 2, account: 'Expenses:Food', commodity: 'CNY', amount: '10.00' },
    ],
  }
}

function page(ids: number[], extra: Partial<TransactionListPage> = {}): TransactionListPage {
  return { transactions: ids.map(makeTxn), ...extra }
}

/** 手动可控的 Promise：用于构造乱序响应。 */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolveFn: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve
  })
  return { promise, resolve: resolveFn }
}

type Props = {
  open: boolean
  accountId: number | null
  accountLabel: string
  commodity: string
  amount: string
  closed: boolean
}

function mountSheet(overrides: Partial<Props> = {}): VueWrapper {
  const pinia = createPinia()
  setActivePinia(pinia)
  const data = useLedgerDataStore()
  data.accounts = [
    {
      id: 1,
      uuid: 'u-bank',
      name: 'Assets:Bank',
      display_name: '银行卡',
      type: 'Assets',
      open_date: '2026-01-01',
      sort_order: 1,
      balances: { CNY: '1200.00' },
    },
  ]
  data.txns = []
  data.loaded = true
  return mount(AccountTxnsSheet, {
    props: {
      open: overrides.open ?? true,
      accountId: overrides.accountId === undefined ? 1 : overrides.accountId,
      accountLabel: overrides.accountLabel ?? '银行卡',
      commodity: overrides.commodity ?? 'CNY',
      amount: overrides.amount ?? '1200.00',
      closed: overrides.closed ?? false,
    },
    global: { plugins: [pinia] },
  })
}

beforeEach(() => {
  localStorage.clear()
  document.body.innerHTML = ''
  document.body.style.position = ''
  document.body.style.top = ''
  document.body.style.left = ''
  document.body.style.right = ''
  document.body.style.width = ''
  document.body.style.overflow = ''
  Object.defineProperty(window, 'scrollTo', { value: vi.fn(), writable: true, configurable: true })
  h.listPage.mockReset()
  h.list.mockReset()
  h.accountList.mockReset()
  h.ledgerList.mockReset()
  h.list.mockResolvedValue({ transactions: [] })
  h.accountList.mockResolvedValue({ accounts: [] })
  h.ledgerList.mockResolvedValue({ ledgers: [] })
})

describe('AccountTxnsSheet：首屏与分页', () => {
  it('首屏按 {account, limit:20, with:summary} 请求，不带 cursor；「共 N 笔」取服务端总数', async () => {
    h.listPage.mockResolvedValue(
      page([11, 12, 13], { total: 57, has_more: true, next_cursor: 'c1' }),
    )
    const wrapper = mountSheet()
    await flushPromises()

    expect(h.listPage).toHaveBeenCalledTimes(1)
    const query = h.listPage.mock.calls[0][0] as Record<string, unknown>
    expect(query.account).toBe(1)
    expect(query.limit).toBe(20)
    expect(query.cursor).toBeUndefined()
    expect(query.with).toBe('summary')

    expect(wrapper.findAll('.atx__item')).toHaveLength(3)
    // 57 来自服务端 total，不是本页 3 行
    expect(wrapper.find('.atx__count').text()).toBe('共 57 笔')
    expect(wrapper.find('.atx__balance').text()).toContain('1,200.00')
  })

  it('「加载更多」带上次 next_cursor，account 原样带上，追加后无重复 id', async () => {
    h.listPage.mockResolvedValueOnce(page([1, 2], { total: 4, has_more: true, next_cursor: 'c1' }))
    const wrapper = mountSheet()
    await flushPromises()
    expect(wrapper.findAll('.atx__item')).toHaveLength(2)

    h.listPage.mockResolvedValueOnce(page([3, 4], { total: 4, has_more: false }))
    await wrapper.find('.atx__more-btn').trigger('click')
    await flushPromises()

    const second = h.listPage.mock.calls[1][0] as Record<string, unknown>
    expect(second.cursor).toBe('c1')
    expect(second.account).toBe(1)
    expect(second.limit).toBe(20)
    // 翻页不再带 with=summary（总数与筛选口径与页无关）
    expect(second.with).toBeUndefined()

    // 追加而不是替换
    expect(wrapper.findAll('.atx__item')).toHaveLength(4)
    expect(wrapper.find('.atx__more').exists()).toBe(false)
  })

  it('乱序响应丢弃：换账户后慢响应不得覆盖快响应', async () => {
    const slow = deferred<TransactionListPage>()
    const fast = deferred<TransactionListPage>()
    h.listPage.mockResolvedValueOnce(page([1], { total: 1, has_more: false }))

    const wrapper = mountSheet()
    await flushPromises()

    h.listPage.mockImplementationOnce(() => slow.promise)
    h.listPage.mockImplementationOnce(() => fast.promise)

    // 切到第二个账户（页面属性变化 → 重新走首屏），两笔请求先后发出
    await wrapper.setProps({ accountId: 2, accountLabel: '另一张卡' })
    await wrapper.setProps({ accountId: 3, accountLabel: '第三张卡' })

    fast.resolve(page([33], { total: 1, has_more: false }))
    await flushPromises()
    expect(wrapper.findAll('.atx__item')).toHaveLength(1)
    expect(wrapper.text()).toContain('交易 33')

    // 慢的旧请求现在才回来：必须被代际丢弃
    slow.resolve(page([22, 23], { total: 2, has_more: false }))
    await flushPromises()
    expect(wrapper.findAll('.atx__item')).toHaveLength(1)
    expect(wrapper.text()).toContain('交易 33')
    expect(wrapper.text()).not.toContain('交易 22')
  })

  it('has_more=true 但 next_cursor 为空 → 按到底处理，不再显示「加载更多」', async () => {
    h.listPage.mockResolvedValueOnce(page([7], { total: 9, has_more: true }))
    const wrapper = mountSheet()
    await flushPromises()

    expect(wrapper.findAll('.atx__item')).toHaveLength(1)
    expect(wrapper.find('.atx__more').exists()).toBe(false)
  })
})

describe('AccountTxnsSheet：四态与关闭', () => {
  it('首屏加载中出骨架与读屏文案，落数据后消失', async () => {
    const pending = deferred<TransactionListPage>()
    h.listPage.mockImplementationOnce(() => pending.promise)
    const wrapper = mountSheet()

    expect(wrapper.find('.atx__skeleton').exists()).toBe(true)
    expect(wrapper.text()).toContain('正在加载账户交易记录')
    expect(wrapper.find('.atx__list').exists()).toBe(false)

    pending.resolve(page([5], { total: 1, has_more: false }))
    await flushPromises()

    expect(wrapper.find('.atx__skeleton').exists()).toBe(false)
    expect(wrapper.findAll('.atx__item')).toHaveLength(1)
  })

  it('首屏失败 → 行内错误 + 重试按钮，点重试重新走首屏', async () => {
    h.listPage.mockRejectedValueOnce(new Error('boom'))
    const wrapper = mountSheet()
    await flushPromises()

    const alert = wrapper.find('.atx__error')
    expect(alert.exists()).toBe(true)
    expect(alert.text()).toContain('boom')

    h.listPage.mockResolvedValueOnce(page([9], { total: 1, has_more: false }))
    await wrapper.find('.atx__retry').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.atx__item')).toHaveLength(1)
  })

  it('无交易 → 空态文案（不是空白）', async () => {
    h.listPage.mockResolvedValueOnce(page([], { total: 0, has_more: false }))
    const wrapper = mountSheet()
    await flushPromises()

    expect(wrapper.find('.atx__empty').text()).toBe('该账户还没有交易记录')
    expect(wrapper.find('.atx__list').exists()).toBe(false)
  })

  it('open=false 不渲染 dialog，也不发请求', async () => {
    const wrapper = mountSheet({ open: false })
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(h.listPage).not.toHaveBeenCalled()
  })

  it('关闭：遮罩点击走 close 事件，并作废在途请求', async () => {
    const pending = deferred<TransactionListPage>()
    h.listPage.mockImplementationOnce(() => pending.promise)
    const wrapper = mountSheet()
    expect(h.listPage).toHaveBeenCalledTimes(1)

    await wrapper.find('.ss-mask').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)

    // 关掉后在途响应回来也不得再落地（组件已按 gen 丢弃）
    await wrapper.setProps({ open: false })
    pending.resolve(page([1, 2, 3], { total: 3, has_more: false }))
    await flushPromises()
    expect(wrapper.findAll('.atx__item')).toHaveLength(0)
  })
})

describe('AccountTxnsSheet：行与出口', () => {
  it('点交易行 → 先 close 再 open-detail（id 正数才跳）', async () => {
    h.listPage.mockResolvedValueOnce(page([21], { total: 1, has_more: false }))
    const wrapper = mountSheet()
    await flushPromises()

    await wrapper.find('.txn-row').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.emitted('open-detail')).toEqual([[21]])
  })

  it('负 id（离线兜底交易）不跳详情，也不关抽屉', async () => {
    h.listPage.mockResolvedValueOnce(page([-5], { total: 1, has_more: false }))
    const wrapper = mountSheet()
    await flushPromises()

    await wrapper.find('.txn-row').trigger('click')
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(wrapper.emitted('open-detail')).toBeUndefined()
  })

  it('底部「账户详情与设置」→ 先 close 再 open-detail-page', async () => {
    h.listPage.mockResolvedValueOnce(page([], { total: 0, has_more: false }))
    const wrapper = mountSheet()
    await flushPromises()

    await wrapper.find('.atx__detail').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.emitted('open-detail-page')).toHaveLength(1)
  })

  it('关户账户显示「已关户」chip，多币种账户显示「含全部币种」', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const data = useLedgerDataStore()
    data.accounts = [
      {
        id: 1,
        uuid: 'u-bank',
        name: 'Assets:Bank',
        display_name: '银行卡',
        type: 'Assets',
        open_date: '2026-01-01',
        sort_order: 1,
        close_date: '2026-10-01',
        balances: { CNY: '1200.00', USD: '150.00' },
      },
    ]
    data.loaded = true
    h.listPage.mockResolvedValueOnce(page([], { total: 0, has_more: false }))

    const wrapper = mount(AccountTxnsSheet, {
      props: {
        open: true,
        accountId: 1,
        accountLabel: '银行卡',
        commodity: 'CNY',
        amount: '1200.00',
        closed: true,
      },
      global: { plugins: [pinia] },
    })
    await flushPromises()

    const chips = wrapper.findAll('.atx__chip').map((chip) => chip.text())
    expect(chips).toContain('已关户')
    expect(chips).toContain('含全部币种')
  })
})

/**
 * QA 独立复核补充：两条**行为**断言（不是"渲染了"）。
 * 1. 数据污染：抽屉分页结果只活在组件内，绝不回写 `ledgerData.txns`
 *    （回写会让统计页/账单页把同一笔算两次）；
 * 2. 加载更多失败：已加载行必须原样留在屏幕上（不清空、不退回骨架），
 *    错误只出现在「加载更多」按钮下方。
 */
describe('AccountTxnsSheet：数据隔离与加载更多失败', () => {
  it('分页结果不回写 ledgerData.txns（只读 accounts）', async () => {
    h.listPage.mockResolvedValueOnce(page([11, 12], { total: 2, has_more: false }))
    const wrapper = mountSheet()
    await flushPromises()

    const store = useLedgerDataStore()
    expect(wrapper.findAll('.atx__item')).toHaveLength(2)
    // 抽屉拉到的两笔不得出现在全量交易里
    expect(store.txns).toEqual([])
    wrapper.unmount()
  })

  it('加载更多失败：保留已加载行，只出错误文案，不退回骨架 / 空态', async () => {
    h.listPage.mockResolvedValueOnce(page([1, 2], { total: 4, has_more: true, next_cursor: 'c1' }))
    const wrapper = mountSheet()
    await flushPromises()
    expect(wrapper.findAll('.atx__item')).toHaveLength(2)

    h.listPage.mockRejectedValueOnce(new Error('more-fail'))
    await wrapper.find('.atx__more-btn').trigger('click')
    await flushPromises()

    // 原有两行还在，骨架与空态都没有出现
    expect(wrapper.findAll('.atx__item')).toHaveLength(2)
    expect(wrapper.find('.atx__skeleton').exists()).toBe(false)
    expect(wrapper.find('.atx__empty').exists()).toBe(false)
    // 错误挂在按钮下方，且可再点重试
    expect(wrapper.find('.atx__more-error').text()).toContain('more-fail')
    expect(wrapper.find('.atx__more-btn').exists()).toBe(true)
    wrapper.unmount()
  })
})

/**
 * S1 / S2 回归（QA 探针发现的两处功能缺陷）。
 *
 * S1：刷新触发点是 `open` 的 false→true 边沿，不是「账户 id 变了」。否则
 *     「看抽屉 → 关闭 → 记一笔 → 回来点同一行」永远看不到新交易（行余额却已更新）。
 * S2：加载中 / 错误态的头部不能再渲染「已加载 0 笔」——那是把「还不知道」写成「结论」。
 */
describe('AccountTxnsSheet：重开刷新（S1）与计数文案（S2）', () => {
  it('关闭 → 重开同一账户：无条件重拉，旧行留屏过渡，响应落地后整体替换', async () => {
    h.listPage.mockResolvedValueOnce(page([1], { total: 1, has_more: false }))
    const wrapper = mountSheet()
    await flushPromises()
    expect(h.listPage).toHaveBeenCalledTimes(1)

    // 关闭（父级 open=false；真实调用还会把 accountId 置空，这里先只关不复位 id，
    // 专门覆盖「同账户重开」这条最容易漏的路径）
    await wrapper.setProps({ open: false })
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)

    const pending = deferred<TransactionListPage>()
    h.listPage.mockImplementationOnce(() => pending.promise)
    await wrapper.setProps({ open: true })

    // 核心断言：id 没变也必须重拉（旧实现这里会跳过，列表永远停在 1 笔）
    expect(h.listPage).toHaveBeenCalledTimes(2)
    const second = h.listPage.mock.calls[1][0] as Record<string, unknown>
    expect(second.account).toBe(1)
    expect(second.cursor).toBeUndefined()

    // 过渡期：旧行仍在、不闪骨架（刷新而不是重新加载）
    expect(wrapper.find('.atx__skeleton').exists()).toBe(false)
    expect(wrapper.findAll('.atx__item')).toHaveLength(1)
    expect(wrapper.text()).toContain('交易 1')

    // 新响应落地：整体替换（新记的那笔出现，且不会与旧行拼成重复）
    pending.resolve(page([2, 1], { total: 2, has_more: false }))
    await flushPromises()
    expect(wrapper.findAll('.atx__item')).toHaveLength(2)
    expect(wrapper.text()).toContain('交易 2')
    expect(wrapper.find('.atx__count').text()).toBe('共 2 笔')
  })

  it('打开状态下换账户：清空旧行重拉（不能短暂显示上一个账户的流水）', async () => {
    h.listPage.mockResolvedValueOnce(page([1], { total: 1, has_more: false }))
    const wrapper = mountSheet()
    await flushPromises()
    expect(wrapper.text()).toContain('交易 1')

    const pending = deferred<TransactionListPage>()
    h.listPage.mockImplementationOnce(() => pending.promise)
    await wrapper.setProps({ accountId: 2, accountLabel: '另一张卡' })

    // 换账户必须立刻清空（骨架），而不是留着账户 1 的行
    expect(wrapper.find('.atx__skeleton').exists()).toBe(true)
    expect(wrapper.findAll('.atx__item')).toHaveLength(0)

    pending.resolve(page([3], { total: 1, has_more: false }))
    await flushPromises()
    expect(wrapper.text()).toContain('交易 3')
    expect(wrapper.text()).not.toContain('交易 1')
  })

  it('首屏加载中头部显示「正在加载…」，不出现「已加载 0 笔」', async () => {
    const pending = deferred<TransactionListPage>()
    h.listPage.mockImplementationOnce(() => pending.promise)
    const wrapper = mountSheet()

    expect(wrapper.find('.atx__count').text()).toBe('正在加载…')
    expect(wrapper.text()).not.toContain('已加载 0 笔')

    pending.resolve(page([], { total: 0, has_more: false }))
    await flushPromises()
    // 落地后 0 是「结论」而不是猜测，这时才允许显示
    expect(wrapper.find('.atx__count').text()).toBe('共 0 笔')
  })

  it('错误态头部不渲染计数（错误块已说明原因，旁边挂数字像结论）', async () => {
    h.listPage.mockRejectedValueOnce(new Error('boom'))
    const wrapper = mountSheet()
    await flushPromises()

    expect(wrapper.find('.atx__error').exists()).toBe(true)
    expect(wrapper.find('.atx__count').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('已加载 0 笔')
  })
})
