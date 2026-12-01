// @vitest-environment jsdom
/**
 * QA3 独立复核（架构终审轻项）：`BillsView` 的待同步过滤必须看 `op`，**但不能写宽**。
 *
 * 现状：`pendingTxns` 的唯一入队点是 RecordSheet 的「记账」，今天只会产生 `op=create`。
 * 但 `PendingChange.op` 是可选字段，引擎按 `op ?? 'create'` 推送 —— P1 一旦打开离线
 * 改账 / 删账，不拦 `delete` / `update` 的后果是：
 * - `delete` 会被渲染成一条「待同步」的**新增**行（用户以为删除没生效）；
 * - `update` 会被静默藏起来（用户以为修改没生效），而且两行同名不同额会撞 uuid。
 *
 * 另一边同样危险：护栏若写成 `entry.change.op !== 'create'`（不判 undefined），
 * P1 之前落库的**整批老队列**（没有 op 字段）会被判成「非新增」并静默丢弃 ——
 * 用户离线记的账在账单页凭空消失。所以判据必须是
 * `op !== undefined && op !== 'create'`。
 *
 * 本文件钉住四个方向：delete 拦 / update 拦 / undefined 放行 / create 放行，
 * 外加两条「不能读错字段」的回归：`change.entity_type` 才是真相源，
 * `entry.entity_type`（P1 才补的可观测副本）缺失或错值都不得丢行。
 */
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { LocalAccount, PendingChange, PendingEntry } from '@/core/sync/models'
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
  template: '<div class="trend-stub" />',
}

const ACCOUNTS: AccountView[] = [
  { id: 1, name: 'Assets:Bank', uuid: 'uuid-bank', type: 'Assets', open_date: '2026-01-01', sort_order: 1 },
  { id: 2, name: 'Expenses:Food', uuid: 'uuid-food', type: 'Expenses', open_date: '2026-01-01', sort_order: 2 },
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

const LOCAL_ACCOUNTS: LocalAccount[] = [
  { uuid: 'uuid-bank', name: 'Assets:Bank', display_name: '储蓄银行', type: 'Assets', open_date: '2026-01-01' },
  { uuid: 'uuid-food', name: 'Expenses:Food', display_name: '餐饮', type: 'Expenses', open_date: '2026-01-01' },
]

/** 造一条待推行；`op` 传 undefined 时**不写该字段**（模拟 P1 之前落库的老队列）。 */
function entryWith(op: PendingChange['op'] | undefined, uuid: string, amount = '32.00'): PendingEntry {
  const change: PendingChange = {
    entity_type: 'transaction',
    key: uuid,
    entity: {
      uuid,
      date: '2026-11-18',
      flag: '*',
      description: `行-${uuid}`,
      postings: [
        { account_uuid: 'uuid-food', commodity: 'CNY', amount },
        { account_uuid: 'uuid-bank', commodity: 'CNY', amount: `-${amount}` },
      ],
      tags: [],
    },
  }
  if (op !== undefined) {
    change.op = op
  }
  return { id: 1, ledger_id: 7, state: 'pending', attempts: 0, next_retry_at: 0, change }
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

async function mountBills(pending: PendingEntry[]): Promise<ReturnType<typeof mount>> {
  const sync = useSyncStore()
  vi.spyOn(sync, 'loadQueues').mockResolvedValue(undefined)
  vi.spyOn(sync, 'getCachedAccounts').mockResolvedValue(LOCAL_ACCOUNTS)
  sync.pendingItems = pending
  sync.pendingCount = pending.length

  data.txns = SERVER_TXNS
  data.accounts = ACCOUNTS
  data.loaded = true
  data.loading = false
  data.error = ''
  data.fullReady = true
  data.stale = false
  vi.spyOn(data, 'ensure').mockResolvedValue(undefined)

  const wrapper = mount(BillsView, {
    global: { plugins: [pinia], stubs: { TrendChart: TrendStub } },
  })
  await settle()
  return wrapper
}

function rowCount(wrapper: ReturnType<typeof mount>, text: string): number {
  return wrapper.findAll('.bills__row').filter((row) => row.text().includes(text)).length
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

  useSessionStore().ledgerId = 7
  data = useLedgerDataStore()
  usePeriodStore().setBillsMonth(2026, 11)
})

describe('待同步过滤：op 护栏', () => {
  it('op=delete → 不渲染（删除不得显示成一条待同步的新增行）', async () => {
    const wrapper = await mountBills([entryWith('delete', 'loc-del')])

    expect(rowCount(wrapper, '行-loc-del')).toBe(0)
    expect(wrapper.findAll('.bills__row')).toHaveLength(SERVER_TXNS.length)
    // 合计也不能被这条幽灵行污染。
    expect(metricText(wrapper, 1)).toContain('100.00')
  })

  it('op=update → 不渲染（修改不得以新增身份出现在账单里）', async () => {
    const wrapper = await mountBills([entryWith('update', 'loc-upd', '77.00')])

    expect(rowCount(wrapper, '行-loc-upd')).toBe(0)
    expect(wrapper.findAll('.bills__row')).toHaveLength(SERVER_TXNS.length)
    expect(metricText(wrapper, 1)).toContain('100.00')
  })

  it('op=close → 不渲染（账户关户不是账单行）', async () => {
    const wrapper = await mountBills([entryWith('close', 'loc-close')])

    expect(rowCount(wrapper, '行-loc-close')).toBe(0)
    expect(wrapper.findAll('.bills__row')).toHaveLength(SERVER_TXNS.length)
  })

  it('op 缺失（P1 之前落库的老队列）→ **必须照样渲染**（护栏不能把老数据整批丢掉）', async () => {
    const wrapper = await mountBills([entryWith(undefined, 'loc-legacy')])

    expect(rowCount(wrapper, '行-loc-legacy')).toBe(1)
    expect(wrapper.findAll('.bills__row')).toHaveLength(SERVER_TXNS.length + 1)
    // 老队列的支出同样要进合计与收入/支出分类（32 元 + 基线 100 元）。
    expect(metricText(wrapper, 1)).toContain('132.00')
  })

  it('op=create → 渲染（正例不能误伤）', async () => {
    const wrapper = await mountBills([entryWith('create', 'loc-new')])

    expect(rowCount(wrapper, '行-loc-new')).toBe(1)
    expect(metricText(wrapper, 1)).toContain('132.00')
  })

  it('混合队列：delete 被拦、create 与老行照常 → 只有两行待同步，合计 164.00', async () => {
    const wrapper = await mountBills([
      entryWith('create', 'loc-a', '32.00'),
      entryWith('delete', 'loc-b', '999.00'),
      entryWith(undefined, 'loc-c', '32.00'),
    ])

    expect(wrapper.findAll('.bills__row')).toHaveLength(SERVER_TXNS.length + 2)
    expect(rowCount(wrapper, '999.00')).toBe(0)
    expect(metricText(wrapper, 1)).toContain('164.00')
  })
})

describe('待同步过滤：真相源必须是 change（不能读可观测副本）', () => {
  it('entry.entity_type 缺失 → 仍按 change.entity_type 渲染（老行没有该副本）', async () => {
    const entry = entryWith(undefined, 'loc-noobs')
    delete entry.entity_type
    const wrapper = await mountBills([entry])

    expect(rowCount(wrapper, '行-loc-noobs')).toBe(1)
  })

  it('entry.entity_type 写错（account）但 change.entity_type=transaction → 仍渲染', async () => {
    const entry = entryWith('create', 'loc-badobs')
    entry.entity_type = 'account'
    const wrapper = await mountBills([entry])

    expect(rowCount(wrapper, '行-loc-badobs')).toBe(1)
  })
})
