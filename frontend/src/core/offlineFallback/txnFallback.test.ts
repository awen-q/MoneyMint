// @vitest-environment jsdom
/**
 * 交易离线读兜底契约（P1 / T01）
 *
 * 真实 localStorage 写入窗口缓存（白名单裁剪由 `writeTxnWindowCache` 负责），
 * 本套件只验证「按数字 id 精确查找 / 三态区分 / IDB 全量投影」。
 */
import type { TransactionView } from '@/api/types'
import { syntheticId } from '@/core/sync/accountAdapter'
import type { LocalTxn } from '@/core/sync/models'
import {
  TXN_WINDOW_TTL_MS,
  txnWindowKey,
  writeTxnWindowCache,
} from '@/core/txnWindowCache'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  accountViewsForCachedTxn,
  findTxnInIdbByUuid,
  findTxnInWindowCache,
  kindFromAccountName,
  localTxnToTransactionView,
  localTxnsToAccountRows,
} from './txnFallback'

const LEDGER_ID = 7

function makeTxn(overrides: Partial<TransactionView> = {}): TransactionView {
  const base: TransactionView = {
    id: 1,
    uuid: 'txn-1',
    date: '2026-03-15',
    flag: '*',
    description: '午餐',
    created_by_name: '阿文',
    tags: ['餐饮'],
    postings: [
      { account_id: 11, account: 'Assets:Cash', commodity: 'CNY', amount: '-32.00' },
      { account_id: 12, account: 'Expenses:Food', commodity: 'CNY', amount: '32.00' },
    ],
  }
  return { ...base, ...overrides }
}

function seedRaw(payload: unknown): void {
  localStorage.setItem(txnWindowKey(LEDGER_ID), JSON.stringify(payload))
}

function localTxn(overrides: Partial<LocalTxn> = {}): LocalTxn {
  const base: LocalTxn = {
    uuid: 'txn-local-1',
    date: '2026-03-15',
    flag: '*',
    description: '午餐',
    tags: [],
    postings: [
      { account_uuid: 'uuid-cash', commodity: 'CNY', amount: '-32.00' },
      { account_uuid: 'uuid-food', commodity: 'CNY', amount: '32.00' },
    ],
  }
  return { ...base, ...overrides }
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  localStorage.clear()
})

describe('findTxnInWindowCache：数字 id 精确查找', () => {
  it('命中时返回原始行，分录保留 Beancount 全名与真实数字 id', () => {
    writeTxnWindowCache(LEDGER_ID, '2026-03', [
      makeTxn({ id: 5, uuid: 'txn-5', description: '第一条' }),
      makeTxn({ id: 9, uuid: 'txn-9', description: '目标交易' }),
    ])
    const lookup = findTxnInWindowCache(LEDGER_ID, 9)
    expect(lookup.state).toBe('hit')
    if (lookup.state !== 'hit') return
    expect(lookup.txn.uuid).toBe('txn-9')
    expect(lookup.txn.description).toBe('目标交易')
    expect(lookup.txn.postings.map((item) => item.account)).toEqual([
      'Assets:Cash',
      'Expenses:Food',
    ])
    expect(lookup.txn.postings[0]?.account_id).toBe(11)
  })

  it('更早月 / 400 行裁剪导致 id 不在缓存 → not_cached', () => {
    const rows: TransactionView[] = Array.from({ length: 400 }, (_, index) =>
      makeTxn({ id: index + 1, uuid: `txn-${index + 1}`, date: '2026-03-20' }),
    )
    writeTxnWindowCache(LEDGER_ID, '2026-03', rows)
    expect(findTxnInWindowCache(LEDGER_ID, 401).state).toBe('not_cached')
    expect(findTxnInWindowCache(LEDGER_ID, 0).state).toBe('not_cached')
  })

  it('合法空月（txns: []）→ not_cached，而不是 no_source', () => {
    writeTxnWindowCache(LEDGER_ID, '2026-03', [])
    expect(readRawTxns()).toEqual([])
    expect(findTxnInWindowCache(LEDGER_ID, 123).state).toBe('not_cached')
  })

  it('禁止用第一条交易兜底：查不到 id 绝不返回任意行', () => {
    writeTxnWindowCache(LEDGER_ID, '2026-03', [
      makeTxn({ id: 5, uuid: 'first', description: '不该被展示' }),
      makeTxn({ id: 7, uuid: 'second', description: '也不该被展示' }),
    ])
    const lookup = findTxnInWindowCache(LEDGER_ID, 999)
    expect(lookup.state).toBe('not_cached')
    expect('txn' in lookup).toBe(false)
  })

  it('无缓存 / TTL 过期 / 脏 JSON → no_source', () => {
    expect(findTxnInWindowCache(LEDGER_ID, 1).state).toBe('no_source')

    writeTxnWindowCache(LEDGER_ID, '2026-03', [makeTxn()])
    seedRaw({ month: '2026-03', savedAt: Date.now() - TXN_WINDOW_TTL_MS - 1000, txns: [makeTxn()] })
    expect(findTxnInWindowCache(LEDGER_ID, 1).state).toBe('no_source')

    seedRaw('{not-json')
    expect(findTxnInWindowCache(LEDGER_ID, 1).state).toBe('no_source')
  })
})

/** 读取原始缓存载荷，仅用于断言「合法空月」确实落盘了空数组。 */
function readRawTxns(): unknown[] {
  const raw = localStorage.getItem(txnWindowKey(LEDGER_ID))
  if (raw === null) return []
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null || !('txns' in parsed)) return []
  const txns: unknown = (parsed as { txns: unknown }).txns
  return Array.isArray(txns) ? txns : []
}

describe('accountViewsForCachedTxn：分录 → 只读账户视图', () => {
  it('id 保留真实正数、name 为全名、type 由前缀推断、balances 为空', () => {
    const views = accountViewsForCachedTxn(makeTxn())
    expect(views).toHaveLength(2)
    expect(views[0]).toEqual({
      id: 11,
      uuid: '',
      name: 'Assets:Cash',
      type: 'Assets',
      open_date: '',
      sort_order: 0,
      balances: {},
    })
    expect(views[1]?.id).toBe(12)
    expect(views[1]?.type).toBe('Expenses')
    expect(views.every((item) => item.id > 0)).toBe(true)
  })

  it('按 account_id 去重，重复分录只留第一行', () => {
    const txn = makeTxn({
      postings: [
        { account_id: 11, account: 'Assets:Cash', commodity: 'CNY', amount: '-32.00' },
        { account_id: 11, account: 'Assets:Cash', commodity: 'CNY', amount: '-1.00' },
        { account_id: 12, account: 'Income:Salary', commodity: 'CNY', amount: '33.00' },
      ],
    })
    const views = accountViewsForCachedTxn(txn)
    expect(views.map((item) => item.id)).toEqual([11, 12])
    expect(views[1]?.type).toBe('Income')
  })
})

describe('localTxnsToAccountRows：按 account_uuid 过滤 IDB 全量交易', () => {
  it('只产出目标账户的分录，显示名来自映射，金额取该分录本身', () => {
    const locals = [
      localTxn(),
      localTxn({
        uuid: 'txn-local-2',
        date: '2026-03-16',
        description: '工资',
        postings: [
          { account_uuid: 'uuid-cash', commodity: 'CNY', amount: '100.00' },
          { account_uuid: 'uuid-salary', commodity: 'CNY', amount: '-100.00' },
        ],
      }),
    ]
    const names = new Map([
      ['uuid-cash', 'Assets:Cash'],
      ['uuid-food', 'Expenses:Food'],
      ['uuid-salary', 'Income:Salary'],
    ])
    const rows = localTxnsToAccountRows(locals, names, 'uuid-cash')
    expect(rows).toEqual([
      {
        uuid: 'txn-local-1',
        date: '2026-03-15',
        description: '午餐',
        kind: 'transfer',
        amount: '-32.00',
        commodity: 'CNY',
      },
      {
        uuid: 'txn-local-2',
        date: '2026-03-16',
        description: '工资',
        kind: 'transfer',
        amount: '100.00',
        commodity: 'CNY',
      },
    ])
  })

  it('映射缺失时用 uuid 兜底，未知前缀按 expense 归类', () => {
    const rows = localTxnsToAccountRows([localTxn()], new Map(), 'uuid-food')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.kind).toBe('expense')
    expect(rows[0]?.amount).toBe('32.00')
  })

  it('目标 uuid 不存在时返回空数组，不抛错', () => {
    expect(localTxnsToAccountRows([localTxn()], new Map(), 'missing')).toEqual([])
  })
})

describe('kindFromAccountName：前缀口径', () => {
  it('五大类映射到现有 UI 的 TransactionKind，未知回退 expense', () => {
    expect(kindFromAccountName('Expenses:Food')).toBe('expense')
    expect(kindFromAccountName('Income:Salary')).toBe('income')
    expect(kindFromAccountName('Assets:Cash')).toBe('transfer')
    expect(kindFromAccountName('Liabilities:Card')).toBe('transfer')
    expect(kindFromAccountName('Equity:Opening')).toBe('opening')
    expect(kindFromAccountName('Unknown:Thing')).toBe('expense')
    expect(kindFromAccountName('')).toBe('expense')
  })
})

// ---------- 追加：月份守卫 / IDB uuid / 五缺口投影 / AC-TD2a ----------

describe('findTxnInWindowCache：月份守卫（追加）', () => {
  it('按 id 命中但 date 不在 cache.month → not_cached，不得当 hit', () => {
    seedRaw({
      month: '2026-03',
      savedAt: Date.now(),
      txns: [makeTxn({ id: 5, uuid: 'cross-month', date: '2026-04-02' })],
    })
    const lookup = findTxnInWindowCache(LEDGER_ID, 5)
    expect(lookup.state).toBe('not_cached')
    expect('txn' in lookup).toBe(false)
  })
})

describe('findTxnInIdbByUuid：IDB 全量按 uuid 精确查找（追加）', () => {
  it('跨全月命中更早月份的交易，无月份过滤', () => {
    const older = localTxn({ uuid: 'uuid-older', date: '2026-02-03', description: '上月的交易' })
    const rows = [localTxn({ uuid: 'uuid-current' }), older]
    expect(findTxnInIdbByUuid(rows, 'uuid-older')).toBe(older)
    expect(findTxnInIdbByUuid(rows, 'uuid-older')?.date).toBe('2026-02-03')
  })

  it('uuid 缺失 / 未命中返回 null', () => {
    const rows = [localTxn()]
    expect(findTxnInIdbByUuid(rows, '')).toBeNull()
    expect(findTxnInIdbByUuid(rows, 'missing')).toBeNull()
  })
})

describe('localTxnToTransactionView：五缺口处理（追加）', () => {
  it('合成负数 id、规范全名、reversal_of 映射、无 can_edit、空 created_by_name', () => {
    const local = localTxn({
      uuid: 'txn-local-1',
      flag: '?',
      tags: ['餐饮'],
      reversed_of: 'orig-uuid',
      reversed_by: 'rev-uuid',
      postings: [
        { account_uuid: 'uuid-food', commodity: 'CNY', amount: '32.00' },
        { account_uuid: 'unknown-uuid', commodity: 'CNY', amount: '-32.00' },
      ],
    })
    const view = localTxnToTransactionView(local, new Map([['uuid-food', 'Expenses:Food']]))

    expect(view.id).toBe(syntheticId('txn-local-1'))
    expect(view.id).toBeLessThan(0)
    expect(view.uuid).toBe('txn-local-1')
    expect(view.postings[0]).toEqual({
      account_id: syntheticId('uuid-food'),
      account: 'Expenses:Food',
      commodity: 'CNY',
      amount: '32.00',
    })
    expect(view.postings[0]?.account_id).toBeLessThan(0)
    // 查不到名称映射时保留 uuid 原值，绝不伪造 Expenses: 前缀。
    expect(view.postings[1]?.account).toBe('unknown-uuid')
    expect(view.postings[1]?.account).not.toContain('Expenses:')
    expect(view.reversal_of).toBe('orig-uuid')
    expect(view.reversed_by).toBe('rev-uuid')
    expect('can_edit' in view).toBe(false)
    expect(view.created_by_name).toBe('')
    expect(view.flag).toBe('*')
    expect(view.tags).toEqual(['餐饮'])
    expect(view.description).toBe('午餐')
    expect(view.date).toBe('2026-03-15')
  })

  it('created_by_name 透传，flag 归一为 !，冲正标记缺失不写键', () => {
    const view = localTxnToTransactionView(
      localTxn({ flag: '!', created_by_name: '阿文' }),
      new Map(),
    )
    expect(view.flag).toBe('!')
    expect(view.created_by_name).toBe('阿文')
    expect('reversal_of' in view).toBe(false)
    expect('reversed_by' in view).toBe(false)
  })
})

describe('AC-TD2a：按 id 查窗口缓存不得被 IDB 数据兜底（追加）', () => {
  it('IDB 里有交易但窗口缓存无此 id → not_cached', () => {
    writeTxnWindowCache(LEDGER_ID, '2026-03', [makeTxn({ id: 5, uuid: 'txn-in-window' })])
    const idbRows = [localTxn({ uuid: 'txn-local-1', date: '2026-02-01' })]
    expect(findTxnInIdbByUuid(idbRows, 'txn-local-1')).not.toBeNull()

    const lookup = findTxnInWindowCache(LEDGER_ID, 999)
    expect(lookup.state).toBe('not_cached')
    expect('txn' in lookup).toBe(false)
  })
})
