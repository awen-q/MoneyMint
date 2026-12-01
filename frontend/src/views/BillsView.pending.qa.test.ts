// @vitest-environment jsdom
/**
 * 独立 QA 攻击用例（P0-3 / C 待同步交易合并 + B 离线提示条）——账单页渲染层。
 *
 * 只打「脏队列 / 语义冲突 / 数字对齐」三类，不复刻实现者的用例：
 * 1. **脏行必须整行丢弃**：`postings: []`、分录缺字段、date 形状错、非交易实体。
 *    半截行（有备注没金额、有金额没方向）比不显示更危险。
 * 2. **合成 id 边界**：`syntheticId` 恒负、不为 0 / -0；`isSyntheticId` 只认负整数。
 * 3. **合并优先级**：同 uuid 只出一行且取服务端值；dead 不进列表。
 * 4. **（红）合计口径**：待同步行会进列表，但**不进支出 / 收入合计**——
 *    因为 `monthTotals` 用 `posting.account` 的根前缀（Expenses/Income）分类，
 *    而合并时把 `account` 填成了 `display_name`（中文显示名），根前缀丢失。
 *    症状：用户离线记一笔 32 元，列表里看得到，卡头「支出」不变、日历当天无点。
 * 5. **离线提示条可达性**：`data.stale === true` 且当月有数据时必须出现
 *    `.js-offline-cache`，且不与错误态互斥冲突。
 */
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isSyntheticId, syntheticId } from '@/core/sync/accountAdapter'
import type { LocalAccount, PendingEntry } from '@/core/sync/models'
import type { AccountView, TransactionView } from '@/api/types'
import { useLedgerDataStore } from '@/stores/ledgerData'
import { usePeriodStore } from '@/stores/period'
import { useSessionStore } from '@/stores/session'
import { useSyncStore } from '@/stores/sync'

import BillsView from './BillsView.vue'

enableAutoUnmount(afterEach)

const h = vi.hoisted(() => ({
  accountList: vi.fn(),
  txnList: vi.fn(),
  txnListPage: vi.fn(),
  me: vi.fn(),
  ledgerList: vi.fn(),
  identityCheck: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  changePassword: vi.fn(),
  setLedgerIdProvider: vi.fn(),
  push: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.accountList },
  transactionApi: { list: h.txnList, listPage: h.txnListPage },
  authApi: { me: h.me, login: h.login, logout: h.logout, changePassword: h.changePassword },
  ledgerApi: { list: h.ledgerList },
  identityApi: { check: h.identityCheck },
  syncApi: { pull: vi.fn().mockResolvedValue({ changes: [] }), push: vi.fn().mockResolvedValue({}) },
  setLedgerIdProvider: h.setLedgerIdProvider,
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: h.push }),
}))

const TrendStub = {
  name: 'TrendChart',
  props: ['title', 'chartLabel', 'labels', 'series', 'commodity', 'masked', 'state'],
  template:
    '<div class="trend-stub" :data-series="JSON.stringify(series)" :data-labels="JSON.stringify(labels)" />',
}

const ACCOUNTS: AccountView[] = [
  { id: 1, name: 'Assets:Bank', uuid: 'uuid-bank', type: 'Assets', open_date: '2026-01-01', sort_order: 1 },
  { id: 2, name: 'Expenses:Food', uuid: 'uuid-food', type: 'Expenses', open_date: '2026-01-01', sort_order: 2 },
  { id: 3, name: 'Income:Salary', uuid: 'uuid-salary', type: 'Income', open_date: '2026-01-01', sort_order: 3 },
]

/** 当月已同步的一笔支出 100（合计基线）。 */
const SERVER_TXNS: TransactionView[] = [
  {
    id: 101,
    uuid: 't-101',
    date: '2026-11-10',
    flag: '*',
    description: '超市采购',
    created_by_name: '林小满',
    postings: [
      { account_id: 2, account: 'Expenses:Food', commodity: 'CNY', amount: '100.00' },
      { account_id: 1, account: 'Assets:Bank', commodity: 'CNY', amount: '-100.00' },
    ],
  },
]

/** 本地账户：**带 display_name**（真实家庭账本的常态：ASCII 名 + 中文显示名）。 */
const LOCAL_ACCOUNTS: LocalAccount[] = [
  {
    uuid: 'uuid-bank',
    name: 'Assets:Bank',
    display_name: '储蓄银行',
    type: 'Assets',
    open_date: '2026-01-01',
  },
  {
    uuid: 'uuid-food',
    name: 'Expenses:Food',
    display_name: '餐饮',
    type: 'Expenses',
    open_date: '2026-01-01',
  },
  {
    uuid: 'uuid-salary',
    name: 'Income:Salary',
    display_name: '工资',
    type: 'Income',
    open_date: '2026-01-01',
  },
]

function pendingEntry(
  uuid: string,
  date: string,
  postings: unknown,
  options: { state?: 'pending' | 'dead'; entityType?: string; description?: string } = {},
): PendingEntry {
  return {
    id: 1,
    ledger_id: 7,
    state: options.state ?? 'pending',
    attempts: 0,
    next_retry_at: 0,
    change: {
      entity_type: (options.entityType ?? 'transaction') as PendingEntry['change']['entity_type'],
      op: 'create',
      key: uuid,
      entity: {
        uuid,
        date,
        flag: '*',
        description: options.description ?? '离线记的账',
        postings,
        tags: ['餐饮'],
      },
    },
  }
}

/** 离线支出 32（资金账户在前，与 RecordSheet 的 postings 顺序一致）。 */
function pendingExpense(uuid: string, date: string, amount = '32.00'): PendingEntry {
  return pendingEntry(uuid, date, [
    { account_uuid: 'uuid-food', commodity: 'CNY', amount },
    { account_uuid: 'uuid-bank', commodity: 'CNY', amount: `-${amount}` },
  ])
}

let pinia: ReturnType<typeof createPinia>
let data: ReturnType<typeof useLedgerDataStore>

async function settle(): Promise<void> {
  await flushPromises()
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
  await flushPromises()
}

interface MountOptions {
  txns?: TransactionView[]
  pending?: PendingEntry[]
  accounts?: LocalAccount[]
  stale?: boolean
}

async function mountBills(options: MountOptions = {}): Promise<ReturnType<typeof mount>> {
  const sync = useSyncStore()
  vi.spyOn(sync, 'loadQueues').mockResolvedValue(undefined)
  vi.spyOn(sync, 'getCachedAccounts').mockResolvedValue(options.accounts ?? LOCAL_ACCOUNTS)
  sync.pendingItems = options.pending ?? []
  sync.pendingCount = (options.pending ?? []).length

  data.txns = options.txns ?? SERVER_TXNS
  data.accounts = ACCOUNTS
  data.loaded = true
  data.loading = false
  data.error = ''
  data.fullReady = true
  data.stale = options.stale ?? false
  vi.spyOn(data, 'ensure').mockResolvedValue(undefined)

  const wrapper = mount(BillsView, {
    global: { plugins: [pinia], stubs: { TrendChart: TrendStub } },
  })
  await settle()
  return wrapper
}

/** 按内容定位行（列表按日期倒序 + pending 排前，下标算术一改数据就静默指错行）。 */
function rowContaining(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('.bills__row').filter((row) => row.text().includes(text))
}

/** 卡头指标文本（0=收入 / 1=支出 / 2=结余 / 3=笔数）。 */
function metricText(wrapper: ReturnType<typeof mount>, index: number): string {
  return wrapper.findAll('.metrics__card')[index]?.text() ?? ''
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  localStorage.clear()
  for (const fn of Object.values(h)) {
    fn.mockReset()
  }
  h.accountList.mockResolvedValue({ accounts: ACCOUNTS })
  h.txnList.mockResolvedValue({ transactions: SERVER_TXNS })
  h.txnListPage.mockResolvedValue({ transactions: [] })
  h.ledgerList.mockResolvedValue({ ledgers: [] })
  h.identityCheck.mockResolvedValue({ balanced: true, diffs: [] })
  h.me.mockResolvedValue({ user: null })

  const session = useSessionStore()
  session.ledgerId = 7
  data = useLedgerDataStore()
  usePeriodStore().setBillsMonth(2026, 11)
})

describe('攻击 1：脏队列不得渲染出半截行', () => {
  it('postings 为空数组 → 整行丢弃（不显示「离线记的账」这种无金额行）', async () => {
    const wrapper = await mountBills({
      pending: [pendingEntry('loc-empty', '2026-11-18', [])],
    })

    expect(wrapper.findAll('.bills__row')).toHaveLength(SERVER_TXNS.length)
    expect(wrapper.text()).not.toContain('离线记的账')
    expect(wrapper.text()).not.toContain('待同步')
  })

  it('分录缺 amount / account_uuid → 整行丢弃', async () => {
    const missingAmount = pendingEntry('loc-a', '2026-11-18', [
      { account_uuid: 'uuid-food', commodity: 'CNY' },
    ])
    const missingUuid = pendingEntry('loc-b', '2026-11-17', [
      { commodity: 'CNY', amount: '12.00' },
    ])
    const wrapper = await mountBills({ pending: [missingAmount, missingUuid] })

    expect(wrapper.findAll('.bills__row')).toHaveLength(SERVER_TXNS.length)
    expect(wrapper.text()).not.toContain('待同步')
  })

  it('date 形状不合法（2026-11-8 / 空串）→ 整行丢弃', async () => {
    const wrapper = await mountBills({
      pending: [
        pendingExpense('loc-c', '2026-11-8'),
        pendingExpense('loc-d', ''),
      ],
    })

    expect(wrapper.findAll('.bills__row')).toHaveLength(SERVER_TXNS.length)
    expect(wrapper.text()).not.toContain('待同步')
  })

  it('非交易实体（entity_type=account）→ 不进账单', async () => {
    const wrapper = await mountBills({
      pending: [pendingEntry('loc-acc', '2026-11-18', [
        { account_uuid: 'uuid-food', commodity: 'CNY', amount: '1.00' },
      ], { entityType: 'account' })],
    })

    expect(wrapper.findAll('.bills__row')).toHaveLength(SERVER_TXNS.length)
    expect(wrapper.text()).not.toContain('待同步')
  })

  it('dead 状态不进列表（死信混进账单会让人以为记账成功了）', async () => {
    const wrapper = await mountBills({
      pending: [pendingEntry('loc-dead', '2026-11-18', [
        { account_uuid: 'uuid-food', commodity: 'CNY', amount: '9.00' },
        { account_uuid: 'uuid-bank', commodity: 'CNY', amount: '-9.00' },
      ], { state: 'dead' })],
    })

    expect(wrapper.findAll('.bills__row')).toHaveLength(SERVER_TXNS.length)
    expect(wrapper.text()).not.toContain('待同步')
  })
})

describe('攻击 2：合成 id 边界', () => {
  it('syntheticId 恒为负的安全整数，绝不为 0 / -0 / 正数', () => {
    const inputs = ['', 'loc-abc', 'uuid-food', '0', '-1', '中文账户', 'x'.repeat(4096)]
    for (const input of inputs) {
      const id = syntheticId(input)
      expect(Number.isSafeInteger(id)).toBe(true)
      expect(id).toBeLessThan(0)
      expect(Object.is(id, -0)).toBe(false)
      expect(isSyntheticId(id)).toBe(true)
    }
  })

  it('isSyntheticId 不把 0 / 正数 / 小数当成本机行（0 会漏 → 这里显式钉住）', () => {
    expect(isSyntheticId(0)).toBe(false)
    expect(isSyntheticId(1)).toBe(false)
    expect(isSyntheticId(-1)).toBe(true)
    expect(isSyntheticId(-1.5)).toBe(false)
  })
})

describe('攻击 3：合并优先级与点击行为', () => {
  it('同 uuid 同时在 pending 与服务端 → 只出一行，取服务端金额（不带「待同步」）', async () => {
    const wrapper = await mountBills({
      pending: [
        pendingEntry(SERVER_TXNS[0].uuid, SERVER_TXNS[0].date, [
          { account_uuid: 'uuid-food', commodity: 'CNY', amount: '999.00' },
          { account_uuid: 'uuid-bank', commodity: 'CNY', amount: '-999.00' },
        ], { description: '超市采购' }),
      ],
    })

    expect(wrapper.findAll('.bills__row')).toHaveLength(SERVER_TXNS.length)
    expect(wrapper.text()).not.toContain('待同步')
    expect(wrapper.text()).toContain('100.00')
    expect(wrapper.text()).not.toContain('999.00')
  })

  it('待同步行点击不跳详情；已同步行照旧跳（按文本定位，不靠下标）', async () => {
    const wrapper = await mountBills({
      pending: [pendingExpense('loc-abc123', '2026-11-18')],
    })

    const pendingRows = rowContaining(wrapper, '离线记的账')
    expect(pendingRows).toHaveLength(1)
    await pendingRows[0].find('.txn-row').trigger('click')
    expect(h.push).not.toHaveBeenCalled()

    const syncedRows = rowContaining(wrapper, '超市采购')
    expect(syncedRows).toHaveLength(1)
    await syncedRows[0].find('.txn-row').trigger('click')
    expect(h.push).toHaveBeenCalledTimes(1)
    expect(h.push.mock.calls[0]?.[0]).toMatchObject({
      name: 'transaction-detail',
      query: { id: String(SERVER_TXNS[0].id) },
    })
  })
})

/**
 * 攻击 4（Round 1 红 → Round 2 已修复）：待同步行的「金额进列表、却不进合计」。
 *
 * 根因：`pendingTxns` 把 `posting.account` 填成「显示名」（`display_name ?? name`），
 * 但 `monthTotals` / `daySeries`（core/bill.ts:166-172）靠 `posting.account` 的
 * **根前缀** `Expenses:` / `Income:` 分类。显示名（「餐饮」）没有前缀 → 既不计支出
 * 也不计收入；而笔数 `count` 仍然 +1。于是卡头出现「4 笔，支出 100」这种自相矛盾。
 */
describe('攻击 4：待同步行与合计的一致性', () => {
  it('离线记的 32 元支出应计入「支出」合计', async () => {
    const wrapper = await mountBills({
      pending: [pendingExpense('loc-abc123', '2026-11-18', '32.00')],
    })

    // 前提：这一行确实渲染出来了（否则下面就是在测空气）。
    expect(rowContaining(wrapper, '离线记的账')).toHaveLength(1)

    // 期望：支出合计 = 服务端 100 + 离线 32 = 132.00（离线记的账必须和在线一样进合计）。
    // 注：修复前这里先断言过「合计仍是 100.00」作为缺陷现状基线，但那条基线与
    // 随后的 132.00 期望互斥（同一断言在两态下必有一态失败），已按修复后的口径
    // 收敛成单条期望——判据未放宽，132.00 仍然只有真正修好才可能成立。
    expect(metricText(wrapper, 1)).toContain('132.00')
  })

  it('离线支出行的金额符号必须是负号（不能把支出显示成正向 +32.00）', async () => {
    const wrapper = await mountBills({
      pending: [pendingExpense('loc-abc123', '2026-11-18', '32.00')],
    })

    const pendingRow = rowContaining(wrapper, '离线记的账')[0]
    const text = pendingRow?.text() ?? ''
    // 期望：支出是负号（与已同步行「-¥100.00」同口径），且副行应能看出分类。
    expect(text).toContain('-')
    expect(text).not.toContain('+')
  })

  it('同一笔在「无 display_name」时却会计入（说明缺陷来自显示名丢失根前缀，而非待同步行被排除）', async () => {
    const wrapper = await mountBills({
      pending: [pendingExpense('loc-abc123', '2026-11-18', '32.00')],
      accounts: LOCAL_ACCOUNTS.map((account) => ({ ...account, display_name: undefined })),
    })

    // 无 display_name → posting.account = 'Expenses:Food' → 根前缀在 → 计入 132.00。
    expect(rowContaining(wrapper, '离线记的账')).toHaveLength(1)
    expect(metricText(wrapper, 1)).toContain('132.00')
  })
})

describe('攻击 5：离线缓存提示条可达性', () => {
  it('stale=true 且当月有数据 → 渲染 .js-offline-cache，且不出现错误态', async () => {
    const wrapper = await mountBills({ stale: true })

    const banner = wrapper.find('.js-offline-cache')
    expect(banner.exists()).toBe(true)
    expect(banner.text()).toContain('离线')
    // 数据照常渲染（不是错误页）。
    expect(wrapper.find('.metrics').exists()).toBe(true)
    expect(rowContaining(wrapper, '超市采购')).toHaveLength(1)
  })

  it('stale=false 时不出提示条（离线提示不能常驻）', async () => {
    const wrapper = await mountBills({ stale: false })

    expect(wrapper.find('.js-offline-cache').exists()).toBe(false)
  })
})
