// @vitest-environment jsdom
/**
 * Round 2 攻击用例（合计/符号修复）——补 Round 1 只覆盖「支出」的缺口。
 *
 * Round 1 抓到的是支出行符号反、支出合计漏算。修复方式是：
 * `posting.account` 改存**规范全名**（`Expenses:Food`）+ 渲染账户表并入
 * `localToAccountView(local)`（`id === syntheticId(uuid)`，与 pending行同源）。
 *
 * 本文件验证修复是否只对「支出」有效，还是对**收入 / 转账**也成立：
 * 1. 离线**收入**：行内金额带 `+`、计入「收入」合计、不进「支出」合计；
 * 2. 离线**转账**：金额取转出方绝对值且不带符号、带「转账」徽章；
 * 3. 合成 id 严格同源：同一 uuid 在 `postings[].account_id` 与 `accounts[].id`
 *    两侧必须一致（否则 `displayEntryOf` 查不到类型，符号又错回去）；
 * 4. `cachedAccounts` 为空时的降级形态（只记录，见报告里的可达性判定）。
 */
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { syntheticId, localToAccountView } from '@/core/sync/accountAdapter'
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

vi.mock('vue-router', () => ({ useRouter: () => ({ push: h.push }) }))

const TrendStub = {
  name: 'TrendChart',
  props: ['title', 'chartLabel', 'labels', 'series', 'commodity', 'masked', 'state'],
  template: '<div class="trend-stub" />',
}

const ACCOUNTS: AccountView[] = [
  { id: 1, name: 'Assets:Bank', uuid: 'uuid-bank', type: 'Assets', open_date: '2026-01-01', sort_order: 1 },
  { id: 2, name: 'Expenses:Food', uuid: 'uuid-food', type: 'Expenses', open_date: '2026-01-01', sort_order: 2 },
  { id: 3, name: 'Income:Salary', uuid: 'uuid-salary', type: 'Income', open_date: '2026-01-01', sort_order: 3 },
  { id: 4, name: 'Assets:Cash', uuid: 'uuid-cash', type: 'Assets', open_date: '2026-01-01', sort_order: 4 },
]

/** 当月已同步：一笔支出 100（合计基线：支出 100 / 收入 0）。 */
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

/** 本地账户：带中文 display_name（真实账本常态），规范名带 Expenses:/Income: 前缀。 */
const LOCAL_ACCOUNTS: LocalAccount[] = ACCOUNTS.map((account) => ({
  uuid: account.uuid,
  name: account.name,
  display_name:
    account.name === 'Assets:Bank'
      ? '储蓄银行'
      : account.name === 'Expenses:Food'
        ? '餐饮'
        : account.name === 'Income:Salary'
          ? '工资'
          : '现金',
  type: account.type,
  open_date: '2026-01-01',
}))

/** 按 RecordSheet `buildPostings` 的真实顺序造 pending 条目（分类分录在前、资金分录在后）。 */
function pendingTxn(uuid: string, date: string, postings: Array<[string, string]>): PendingEntry {
  return {
    id: 1,
    ledger_id: 7,
    state: 'pending',
    attempts: 0,
    next_retry_at: 0,
    change: {
      entity_type: 'transaction',
      op: 'create',
      key: uuid,
      entity: {
        uuid,
        date,
        flag: '*',
        description: '离线记的账',
        postings: postings.map(([accountUuid, amount]) => ({
          account_uuid: accountUuid,
          commodity: 'CNY',
          amount,
        })),
        tags: [],
      },
    },
  }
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

async function mountBills(
  pending: PendingEntry[],
  accounts: LocalAccount[] = LOCAL_ACCOUNTS,
): Promise<ReturnType<typeof mount>> {
  const sync = useSyncStore()
  vi.spyOn(sync, 'loadQueues').mockResolvedValue(undefined)
  vi.spyOn(sync, 'getCachedAccounts').mockResolvedValue(accounts)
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

function rowContaining(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('.bills__row').filter((row) => row.text().includes(text))
}

/** 0=收入 / 1=支出 / 2=结余 / 3=笔数 */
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

describe('修复后：离线收入行（Round 1 未覆盖的方向）', () => {
  it('收入 500：行内带 + 号、计入收入合计 500、不进支出合计', async () => {
    const wrapper = await mountBills([
      pendingTxn('loc-income', '2026-11-18', [
        ['uuid-salary', '-500.00'], // 分类分录（Income 侧为负）
        ['uuid-bank', '500.00'], // 资金分录
      ]),
    ])

    const rows = rowContaining(wrapper, '离线记的账')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.text()).toContain('+')
    expect(metricText(wrapper, 0)).toContain('500.00') // 收入
    expect(metricText(wrapper, 1)).toContain('100.00') // 支出仍只有服务端那笔
    expect(metricText(wrapper, 1)).not.toContain('600')
  })
})

describe('修复后：离线转账行', () => {
  it('转账 200：金额取转出方绝对值且不带符号，带「转账」徽章', async () => {
    const wrapper = await mountBills([
      pendingTxn('loc-transfer', '2026-11-19', [
        ['uuid-bank', '-200.00'],
        ['uuid-cash', '200.00'],
      ]),
    ])

    const rows = rowContaining(wrapper, '离线记的账')
    expect(rows).toHaveLength(1)
    const text = rows[0]?.text() ?? ''
    // 转账不带正负号（与已同步转账行同口径），且必须被识别成转账而不是支出。
    expect(text).toContain('200.00')
    expect(text).not.toContain('-')
    expect(text).not.toContain('+')
    expect(text).toContain('转账')
    // 转账既不算支出也不算收入。
    expect(metricText(wrapper, 1)).toContain('100.00')
    expect(metricText(wrapper, 0)).toContain('0.00')
  })
})

describe('合成 id 同源：pending 行与渲染账户表必须是同一套 id', () => {
  it('localToAccountView(account).id === syntheticId(account.uuid)（否则类型查不到、符号又错）', () => {
    for (const account of LOCAL_ACCOUNTS) {
      expect(localToAccountView(account).id).toBe(syntheticId(account.uuid))
    }
    // 同一 uuid 从两个方向算出的 id 必须一致，且与服务端真实 id 不冲突。
    for (const account of ACCOUNTS) {
      expect(syntheticId(account.uuid)).not.toBe(account.id)
      expect(syntheticId(account.uuid)).toBeLessThan(0)
    }
  })

  it('支出行的分类副行显示中文显示名（说明 account_id 确实命中了并入的本地账户）', async () => {
    const wrapper = await mountBills([
      pendingTxn('loc-expense', '2026-11-20', [
        ['uuid-food', '12.00'],
        ['uuid-bank', '-12.00'],
      ]),
    ])

    const rows = rowContaining(wrapper, '离线记的账')
    expect(rows).toHaveLength(1)
    // 分类 meta 来自 accounts 查表 + accountLabel（display_name 优先）= 餐饮。
    expect(rows[0]?.text()).toContain('餐饮')
    // 支出合计 = 100 + 12 = 112.00。
    expect(metricText(wrapper, 1)).toContain('112.00')
  })
})

describe('降级形态：cachedAccounts 为空（记录事实，不作为放行判据）', () => {
  it('本地账户不可读时：行仍渲染，但金额方向与合计退回旧行为（无 type 可查）', async () => {
    const wrapper = await mountBills(
      [
        pendingTxn('loc-expense', '2026-11-20', [
          ['uuid-food', '12.00'],
          ['uuid-bank', '-12.00'],
        ]),
      ],
      [],
    )

    const rows = rowContaining(wrapper, '离线记的账')
    // 行仍在（宁可显示也不吞掉用户刚记的账）。
    expect(rows).toHaveLength(1)
    // 事实：拿不到账户类型时，展示金额落回 postings[0] → 支出显示成 +12.00。
    expect(rows[0]?.text()).toContain('+')
    // 事实：合计也没有它（根前缀丢了）。
    expect(metricText(wrapper, 1)).toContain('100.00')
  })
})
