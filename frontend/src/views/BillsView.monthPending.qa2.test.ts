// @vitest-environment jsdom
/**
 * Round 2 攻击用例（`monthPending` 离线例外修复）——只打「四态判据被写宽」的风险。
 *
 * 修复：`monthPending` 在 `session.isOffline` 时直接 false，避免「离线切到未缓存月 →
 * 永久骨架屏 + 无重试入口」。风险是判据被写宽后，**在线态**或**误判离线**时提前
 * 落到 empty（「当前月份没有记录。」）——那是**断言数据不存在**，比骨架屏更误导。
 *
 * 四个用例：
 * 1. 在线回归护栏：offline=false + 该月窗口未拉 → 仍然是 loading（不变）；
 * 2. 离线 + 未缓存月 → 不再是永久骨架，落 empty（修复目标）；
 * 3. 离线 + 当月有缓存数据（windowMonths 命中 / fullReady）→ 必须是 ready，不许误判 empty；
 * 4. 离线标志误报（网络其实通、窗口在途）→ 事实记录：会先闪一下「本月没有记录」。
 */
import { createPinia, setActivePinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AccountView, TransactionListPage, TransactionView } from '@/api/types'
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
]

/** 2026-11 的一笔（当月/基线）。 */
const NOV_TXN: TransactionView = {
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
}

/** 聚合骨架态的读屏文案（showMonthSkeleton 分支），与 !loaded 的通用 loading 文案不同。 */
const LOADING_TEXT = '正在聚合当月数据'
const EMPTY_TEXT = '当前月份没有记录'
/** 离线 + 该月从未拉到时的空态文案（P2-2：不能说「本月没有记录」）。 */
const OFFLINE_EMPTY_TEXT = '该月数据尚未缓存'

let pinia: ReturnType<typeof createPinia>
let data: ReturnType<typeof useLedgerDataStore>
let session: ReturnType<typeof useSessionStore>

async function settle(): Promise<void> {
  await flushPromises()
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
  await flushPromises()
}

interface Setup {
  offline: boolean
  fullReady: boolean
  windowMonths: string[]
  txns: TransactionView[]
}

function mountBills(setup: Setup): ReturnType<typeof mount> {
  const sync = useSyncStore()
  vi.spyOn(sync, 'loadQueues').mockResolvedValue(undefined)
  vi.spyOn(sync, 'getCachedAccounts').mockResolvedValue([])
  sync.pendingItems = []
  sync.pendingCount = 0

  data.accounts = ACCOUNTS
  data.txns = setup.txns
  data.loaded = true
  data.loading = false
  data.error = ''
  data.fullReady = setup.fullReady
  data.stale = false
  // windowMonths 不可写：用 setWindowMonth 的幂等分支之外的方式无法构造，
  // 因此这里用 hasMonthWindow 打桩表达「该月窗口是否已拉到」。
  const windows = setup.windowMonths
  vi.spyOn(data, 'hasMonthWindow').mockImplementation((prefix: string) => windows.indexOf(prefix) >= 0)
  vi.spyOn(data, 'ensure').mockResolvedValue(undefined)
  vi.spyOn(data, 'setWindowMonth').mockResolvedValue(undefined)
  vi.spyOn(data, 'reload').mockResolvedValue(undefined)

  session.status = 'authenticated'
  session.user = {
    id: 1,
    username: 'awen',
    role: '',
    is_admin: false,
    must_change_password: false,
  }
  session.offline = setup.offline

  return mount(BillsView, {
    global: { plugins: [pinia], stubs: { TrendChart: TrendStub } },
  })
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  localStorage.clear()
  for (const fn of Object.values(h)) {
    fn.mockReset()
  }
  h.accountList.mockResolvedValue({ accounts: ACCOUNTS })
  h.txnList.mockResolvedValue({ transactions: [NOV_TXN] })
  h.txnListPage.mockResolvedValue({ transactions: [] })
  h.ledgerList.mockResolvedValue({ ledgers: [] })
  h.identityCheck.mockResolvedValue({ balanced: true, diffs: [] })
  h.me.mockResolvedValue({ user: null })

  session = useSessionStore()
  session.ledgerId = 7
  data = useLedgerDataStore()
  usePeriodStore().setBillsMonth(2026, 11)
})

describe('monthPending 离线例外', () => {
  it('在线 + 该月窗口未拉 → 仍是 loading（回归护栏，判据不得被写宽）', async () => {
    const wrapper = mountBills({ offline: false, fullReady: false, windowMonths: ['2026-10'], txns: [] })
    await settle()

    expect(wrapper.text()).toContain(LOADING_TEXT)
    expect(wrapper.text()).not.toContain(EMPTY_TEXT)
  })

  it('离线 + 切到未缓存月 → 不再永久骨架，落 empty（修复目标）', async () => {
    const wrapper = mountBills({ offline: true, fullReady: false, windowMonths: ['2026-10'], txns: [] })
    await settle()

    expect(wrapper.text()).not.toContain(LOADING_TEXT)
    // P2-2 落地后：落空态的判据不变，但文案改成「该月数据尚未缓存」——
    // 离线时我们并不知道那个月真的没记过账，不能说「当前月份没有记录」。
    expect(wrapper.text()).not.toContain(EMPTY_TEXT)
    expect(wrapper.text()).toContain(OFFLINE_EMPTY_TEXT)
  })

  it('离线 + 当月窗口已拉到且有数据 → 必须 ready，不许被误判成 empty', async () => {
    const wrapper = mountBills({
      offline: true,
      fullReady: false,
      windowMonths: ['2026-11'],
      txns: [NOV_TXN],
    })
    await settle()

    expect(wrapper.text()).toContain('超市采购')
    expect(wrapper.text()).not.toContain(EMPTY_TEXT)
    expect(wrapper.findAll('.metrics__card')).toHaveLength(4)
  })

  it('离线 + 全量快照就绪 → 走原逻辑（fullReady 命中，不依赖离线例外）', async () => {
    const wrapper = mountBills({ offline: true, fullReady: true, windowMonths: [], txns: [NOV_TXN] })
    await settle()

    expect(wrapper.text()).toContain('超市采购')
    expect(wrapper.text()).not.toContain(EMPTY_TEXT)
  })

  it('（事实记录）离线标志误报时，在途窗口会先显示「当前月份没有记录」', async () => {
    // 网络其实是通的，窗口请求在途；但 offline 标志还没被 handleOnline 清掉。
    // 同上：闸门对象存 resolver，避开 TS 对闭包内赋值的 never 窄化。
    const gate: { resolve: ((page: TransactionListPage) => void) | null } = { resolve: null }
    h.txnListPage.mockImplementation(
      () =>
        new Promise<TransactionListPage>((resolve) => {
          gate.resolve = resolve
        }),
    )

    session.status = 'authenticated'
    session.user = { id: 1, username: 'awen', role: '', is_admin: false, must_change_password: false }
    session.offline = true
    data.accounts = ACCOUNTS
    data.txns = []
    data.loaded = true
    data.error = ''
    data.fullReady = false
    data.stale = false
    const wrapper = mount(BillsView, {
      global: { plugins: [pinia], stubs: { TrendChart: TrendStub } },
    })
    await settle()

    // 事实：窗口仍在途，页面已落空态。P2-2 之后文案是离线的
    // 「该月数据尚未缓存」，不再断言一个我们并不知道的事实。
    expect(wrapper.text()).not.toContain(EMPTY_TEXT)
    expect(wrapper.text()).toContain(OFFLINE_EMPTY_TEXT)

    // 窗口回来后自愈（不是永久错）。
    gate.resolve?.({ transactions: [NOV_TXN] })
    await settle()
    expect(wrapper.text()).toContain('超市采购')
  })
})
