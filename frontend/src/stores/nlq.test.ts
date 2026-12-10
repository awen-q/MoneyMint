/**
 * 「问一问」状态层回归（nlq T02）
 *
 * 覆盖：initSession / evaluateAmbient / onTxSaved 全链路、一次会话一张、
 * 节律窗口上限（quiet）与每日上限、行为型抢占、冷却阶梯（dismiss → 全拦 →
 * 清零回默认）、off 档全关不累积、三档门禁流（high 直跳 / mid 确认 / low
 * 降级零网络）、时间注入与 localStorage / sessionStorage mock。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TransactionCreateResult } from '@/api/client'
import type { TransactionView, UserInfo } from '@/api/types'
import { NL_PREF_KEY_PREFIX } from '@/core/nlq'
import { useLedgerDataStore } from '@/stores/ledgerData'
import { useNlqStore, resetNlqP90CacheForTest } from '@/stores/nlq'
import { useRecordSheetStore } from '@/stores/recordSheet'
import { useSessionStore } from '@/stores/session'

const h = vi.hoisted(() => ({
  txnListPage: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: vi.fn() },
  transactionApi: { list: vi.fn(), listPage: h.txnListPage },
  authApi: { me: vi.fn(), login: vi.fn(), logout: vi.fn(), changePassword: vi.fn() },
  ledgerApi: { list: vi.fn() },
  setLedgerIdProvider: vi.fn(),
  ApiError: class MockApiError extends Error {},
}))

// ---------- localStorage / sessionStorage mock ----------

const localStorageBacking = new Map<string, string>()
const sessionStorageBacking = new Map<string, string>()

function installStorages(): void {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      return {
        getItem: (key: string): string | null => localStorageBacking.get(key) ?? null,
        setItem: (key: string, value: string): void => {
          localStorageBacking.set(key, value)
        },
        removeItem: (key: string): void => {
          localStorageBacking.delete(key)
        },
        key: (index: number): string | null => Array.from(localStorageBacking.keys())[index] ?? null,
        get length(): number {
          return localStorageBacking.size
        },
        clear: (): void => {
          localStorageBacking.clear()
        },
      }
    },
  })
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() {
      return {
        getItem: (key: string): string | null => sessionStorageBacking.get(key) ?? null,
        setItem: (key: string, value: string): void => {
          sessionStorageBacking.set(key, value)
        },
        removeItem: (key: string): void => {
          sessionStorageBacking.delete(key)
        },
        clear: (): void => {
          sessionStorageBacking.clear()
        },
        key: (index: number): string | null => Array.from(sessionStorageBacking.keys())[index] ?? null,
        get length(): number {
          return sessionStorageBacking.size
        },
      }
    },
  })
}

/** 固定「今天」：2025-11-26（节律窗口内）。 */
const NOW = new Date(2025, 10, 26, 9, 0, 0)

const SELF_USER: UserInfo = {
  id: 7,
  username: 'kou',
  display_name: '寇豆码',
  role: 'owner',
  is_admin: false,
  must_change_password: false,
}

function expenseTxn(uuid: string, date: string, amount: string): TransactionView {
  return {
    id: 0,
    uuid,
    date,
    flag: '*',
    description: '记一笔',
    created_by_name: '寇豆码',
    postings: [
      { account_id: 1, account: 'Expenses:食品饮料:食品', commodity: 'CNY', amount },
      { account_id: 2, account: 'Assets:银行卡', commodity: 'CNY', amount: '-1.00' },
    ],
  }
}

/** 近 3 个月 10 笔历史（每笔 100.00），供 P90 统计。 */
function historyTxns(): TransactionView[] {
  const dates = [
    '2025-08-26', '2025-09-01', '2025-09-10', '2025-09-20', '2025-10-01',
    '2025-10-05', '2025-10-11', '2025-10-15', '2025-11-01', '2025-11-10',
  ]
  return dates.map((date, i) => expenseTxn(`h-${i}`, date, '100.00'))
}

beforeEach(() => {
  localStorageBacking.clear()
  sessionStorageBacking.clear()
  installStorages()
  resetNlqP90CacheForTest()
  setActivePinia(createPinia())
  h.txnListPage.mockReset()
  const session = useSessionStore()
  session.user = SELF_USER
})

afterEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: undefined })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: undefined })
})

describe('initSession / 回访型', () => {
  it('首次使用（无 lastOpenAt）不出回访卡，但记录打开日', () => {
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    expect(nlq.sessionCard).toBeNull()
    expect(nlq.pref.lastOpenAt).toBe('2025-11-26')
    expect(localStorageBacking.get(`${NL_PREF_KEY_PREFIX}7`)).toContain('"lastOpenAt":"2025-11-26"')
  })

  it('距上次打开 ≥3 天 → 回访卡；并记录展示日', () => {
    localStorageBacking.set(
      `${NL_PREF_KEY_PREFIX}7`,
      JSON.stringify({ tier: 'quiet', dismissCount: 0, lastOpenAt: '2025-11-22' }),
    )
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    expect(nlq.sessionCard?.type).toBe('return')
    expect(nlq.pref.lastReturnShownAt).toBe('2025-11-26')
    expect(nlq.panelState).toBe('card')
    expect(sessionStorageBacking.get('fambean.nlquery.session.7')).toBe('1')
  })

  it('距上次打开 2 天（quiet）不出卡', () => {
    localStorageBacking.set(
      `${NL_PREF_KEY_PREFIX}7`,
      JSON.stringify({ tier: 'quiet', dismissCount: 0, lastOpenAt: '2025-11-24' }),
    )
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    expect(nlq.sessionCard).toBeNull()
  })
})

describe('evaluateAmbient / 节律型', () => {
  function ledgerWithCurrentMonthExpense(): void {
    const ledger = useLedgerDataStore()
    ledger.txns = [expenseTxn('m-1', '2025-11-03', '30.00')]
  }

  it('窗口内 + 当月有支出 → 节律卡 + 记录窗口键', () => {
    ledgerWithCurrentMonthExpense()
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.evaluateAmbient(NOW)
    expect(nlq.sessionCard?.type).toBe('rhythm')
    expect(nlq.pref.lastRhythmWindowKey).toBe('2025-11')
  })

  it('幂等：同会话重复评估不再出第二张', () => {
    ledgerWithCurrentMonthExpense()
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.evaluateAmbient(NOW)
    expect(nlq.sessionCard?.type).toBe('rhythm')
    nlq.evaluateAmbient(NOW)
    expect(nlq.sessionCard?.type).toBe('rhythm')
    expect(nlq.sessionCardShown).toBe(true)
  })

  it('quiet 窗口上限：dismiss 后重置会话 flag，同窗口不再出', () => {
    ledgerWithCurrentMonthExpense()
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.evaluateAmbient(NOW)
    nlq.dismiss(NOW)
    expect(nlq.sessionCard).toBeNull()
    // 模拟「新的会话」（内存 flag 复位；划掉计数已为 1，但窗口记录仍在）。
    nlq.sessionCardShown = false
    nlq.evaluateAmbient(NOW)
    expect(nlq.sessionCard).toBeNull()
  })

  it('normal 档窗口内每天可出（换天重置会话后可再出）', () => {
    localStorageBacking.set(
      `${NL_PREF_KEY_PREFIX}7`,
      JSON.stringify({ tier: 'normal', dismissCount: 0, lastRhythmWindowKey: '2025-11', lastRhythmShownAt: '2025-11-25' }),
    )
    ledgerWithCurrentMonthExpense()
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.evaluateAmbient(NOW)
    expect(nlq.sessionCard?.type).toBe('rhythm')
  })

  it('当月无支出不触发起律卡', () => {
    const ledger = useLedgerDataStore()
    ledger.txns = []
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.evaluateAmbient(NOW)
    expect(nlq.sessionCard).toBeNull()
  })

  it('off 档全关（evaluateAmbient / initSession 均不出卡）', () => {
    localStorageBacking.set(
      `${NL_PREF_KEY_PREFIX}7`,
      JSON.stringify({ tier: 'off', dismissCount: 0, lastOpenAt: '2025-08-01' }),
    )
    ledgerWithCurrentMonthExpense()
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.evaluateAmbient(NOW)
    expect(nlq.sessionCard).toBeNull()
    expect(nlq.panelState).toBe('hidden')
  })
})

describe('onTxSaved / 行为型', () => {
  const SAVED: TransactionCreateResult = {
    id: 999,
    uuid: 'u-new',
    date: '2025-11-26',
    postings: 2,
  }

  async function seedBehavior(
    history: TransactionView[],
    savedAmount = '500.00',
    createdBy = '寇豆码',
    covered = true,
  ): Promise<void> {
    const ledger = useLedgerDataStore()
    ledger.txns = [
      ...history,
      expenseTxn('u-new', '2025-11-26', savedAmount),
    ]
    // 窗口覆盖标记：决定 P90 取数走快照（不发请求）还是 listPage。
    if (covered) { ledger.fullReady = true }
    const sheet = useRecordSheetStore()
    sheet.lastSaved = SAVED
    if (createdBy !== '寇豆码') {
      ledger.txns = ledger.txns.map((txn) =>
        txn.uuid === 'u-new' ? { ...txn, created_by_name: createdBy } : txn,
      )
    }
  }

  it('金额 > P90（样本充足）→ 行为卡 + 首句文案', async () => {
    // 快照未覆盖 3 个月窗口 → 走 listPage 全量取数。
    h.txnListPage.mockResolvedValue({ transactions: historyTxns() })
    await seedBehavior([], '500.00', '寇豆码', false)
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    await nlq.onTxSaved(NOW)
    expect(nlq.sessionCard?.type).toBe('behavior')
    expect(nlq.sessionCard?.headline).toBe('这笔食品饮料比平时多不少，要看看这个月食品饮料花了多少吗？')
    expect(nlq.sessionCard?.categoryPrefix).toBe('Expenses:食品饮料')
    expect(h.txnListPage).toHaveBeenCalledWith({ from: '2025-08-26', to: '2025-11-27' })
  })

  it('快照已覆盖窗口时不再发请求', async () => {
    await seedBehavior(historyTxns())
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    await nlq.onTxSaved(NOW)
    expect(nlq.sessionCard?.type).toBe('behavior')
    expect(h.txnListPage).not.toHaveBeenCalled()
  })

  it('金额 ≤ P90 不触发', async () => {
    await seedBehavior(historyTxns(), '100.00')
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    await nlq.onTxSaved(NOW)
    expect(nlq.sessionCard).toBeNull()
  })

  it('样本 < 5 不触发（小样本保护）', async () => {
    await seedBehavior(historyTxns().slice(0, 3))
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    await nlq.onTxSaved(NOW)
    expect(nlq.sessionCard).toBeNull()
  })

  it('非本人记账不触发', async () => {
    await seedBehavior(historyTxns(), '500.00', '家人甲')
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    await nlq.onTxSaved(NOW)
    expect(nlq.sessionCard).toBeNull()
  })

  it('同一 lastSaved 引用（编辑保存）不重复触发', async () => {
    await seedBehavior(historyTxns())
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    await nlq.onTxSaved(NOW)
    expect(nlq.sessionCard?.type).toBe('behavior')
    // 编辑路径：lastSaved 引用不变 + 无新卡。
    nlq.sessionCard = null
    nlq.sessionCardShown = true
    await nlq.onTxSaved(NOW)
    expect(nlq.sessionCard).toBeNull()
  })

  it('行为型抢占默认卡态的节律卡', async () => {
    await seedBehavior(historyTxns())
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.evaluateAmbient(NOW)
    expect(nlq.sessionCard?.type).toBe('rhythm')
    await nlq.onTxSaved(NOW)
    expect(nlq.sessionCard?.type).toBe('behavior')
  })

  it('已展开（input 态）不抢占', async () => {
    await seedBehavior(historyTxns())
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.evaluateAmbient(NOW)
    nlq.openCard()
    await nlq.onTxSaved(NOW)
    expect(nlq.sessionCard?.type).toBe('rhythm')
    expect(nlq.panelState).toBe('input')
  })

  it('划掉 1 次后的 3 天冷却期连行为型也拦', async () => {
    await seedBehavior(historyTxns())
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.dismiss(NOW)
    await nlq.onTxSaved(NOW)
    expect(nlq.sessionCard).toBeNull()
  })
})

describe('冷却阶梯（store 编排）', () => {
  it('dismiss 累积 → 2 次后 behaviorOnly（节律仍拦）', () => {
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.dismiss(NOW)
    nlq.dismiss(NOW)
    expect(nlq.pref.dismissCount).toBe(2)
    expect(nlq.cooldownInfo?.level).toBe('behaviorOnly')
  })

  it('有效查询（high 直跳）清零计数', () => {
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.dismiss(NOW)
    nlq.dismiss(NOW)
    const outcome = nlq.runQuery('这个月钱花哪儿了？', NOW)
    expect(outcome.action).toBe('sheet')
    expect(nlq.pref.dismissCount).toBe(0)
    expect(nlq.pref.lastValidQueryAt).toBe('2025-11-26')
  })

  it('off 档 dismiss 不累积划掉计数', () => {
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.setNlTier('off')
    nlq.dismiss(NOW)
    expect(nlq.pref.dismissCount).toBe(0)
  })

  it('off 档 runQuery 仍可用（主动入口保留）', () => {
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.setNlTier('off')
    const outcome = nlq.runQuery('上个月花了多少？', NOW)
    expect(outcome.action).toBe('sheet')
  })
})

describe('查询链路（三档门禁）', () => {
  it('mid 档 → 确认条，确认后弹结果浮层并带分类前缀', () => {
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    const first = nlq.runQuery('这个月餐饮花了多少', NOW)
    expect(first.action).toBe('confirm')
    expect(nlq.panelState).toBe('confirm')
    expect(nlq.parseResult?.explanation).toContain('餐饮')
    const second = nlq.confirmQuery(NOW)
    expect(second.action).toBe('sheet')
    if (second.action === 'sheet') {
      expect(second.compiled.viewConfig.categoryPrefix).toBe('Expenses:食品饮料')
    }
    expect(nlq.panelState).toBe('hidden')
  })

  it('low 档 → 降级卡片，不发任何请求', () => {
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    const outcome = nlq.runQuery('这个月买房花了多少', NOW)
    expect(outcome.action).toBe('fallback')
    expect(nlq.panelState).toBe('fallback')
    expect(nlq.parseResult?.unmatched).toContain('买房')
    expect(h.txnListPage).not.toHaveBeenCalled()
  })

  it('none 档（无意图）→ 降级 + 推荐问法', () => {
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    const outcome = nlq.runQuery('帮我记一笔午餐', NOW)
    expect(outcome.action).toBe('fallback')
    expect(nlq.parseResult?.tier).toBe('none')
    expect(nlq.parseResult?.query).toBeNull()
  })

  it('[修改] 回输入面板，[收起] 回默认卡态', () => {
    const ledger = useLedgerDataStore()
    ledger.txns = [expenseTxn('m-1', '2025-11-03', '30.00')]
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.evaluateAmbient(NOW)
    expect(nlq.sessionCard?.type).toBe('rhythm')
    nlq.openCard()
    nlq.runQuery('花了多少', NOW)
    expect(nlq.panelState).toBe('confirm')
    nlq.editQuery()
    expect(nlq.panelState).toBe('input')
    nlq.cancelExpand()
    expect(nlq.panelState).toBe('card')
  })

  it('查询完成（sheet 契约）后面板归位；reopenEntry 恢复提问入口', () => {
    const ledger = useLedgerDataStore()
    ledger.txns = [expenseTxn('m-1', '2025-11-03', '30.00')]
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.evaluateAmbient(NOW)
    const outcome = nlq.runQuery('这个月钱花哪儿了？', NOW)
    expect(outcome.action).toBe('sheet')
    expect(nlq.panelState).toBe('hidden')
    // 浮层关闭后恢复入口：有会话卡回默认卡态（同一张卡，不是第二张）。
    nlq.reopenEntry()
    expect(nlq.panelState).toBe('card')
    expect(nlq.sessionCard?.type).toBe('rhythm')
  })

  it('reopenEntry：无会话卡回输入面板；off 档不恢复', () => {
    const nlq = useNlqStore()
    nlq.initSession(NOW)
    nlq.runQuery('这个月钱花哪儿了？', NOW)
    expect(nlq.panelState).toBe('hidden')
    nlq.reopenEntry()
    expect(nlq.panelState).toBe('input')

    const off = useNlqStore()
    off.initSession(NOW)
    off.setNlTier('off')
    off.reopenEntry()
    expect(off.panelState).toBe('hidden')
  })
})
