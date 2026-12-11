/**
 * 批 3 报表聚合回归（P-11）
 *
 * 守住四条：分录级统计、单币种隔离、转账剔除、定点金额无浮点尾差。
 * 与旧版差异（转账按整笔启发式判定）已在批 2.5 裁决为「统计一律分录级」，
 * 这里用混合交易与多币种分录把口径钉死。
 *
 * 原 reports.category.test.ts，2026-12-11 合并（用例逐条搬运，断言零改动）。
 */

import { describe, expect, it } from 'vitest'
import type { SummaryAccount } from './record'
import {
  categoryShares,
  collectCommodities,
  collectTags,
  dateString,
  filterReportTransactions,
  incomeExpenseTotals,
  inBuckets,
  memberContributions,
  periodBuckets,
  pickCommodity,
  shiftPeriod,
  trialBalanceRows,
  trendSeries,
  type ReportTxn,
} from './reports'

const ACCOUNTS: SummaryAccount[] = [
  { id: 1, name: 'Assets:Cash', display_name: '现金', type: 'Assets', balances: { CNY: '1000.00' } },
  { id: 2, name: 'Expenses:Food', display_name: '食品', type: 'Expenses' },
  { id: 3, name: 'Income:Salary', display_name: '薪资', type: 'Income' },
  { id: 4, name: 'Assets:Bank', display_name: '银行', type: 'Assets' },
  { id: 5, name: 'Expenses:Travel', display_name: '交通', type: 'Expenses' },
  { id: 6, name: 'Liabilities:Card', type: 'Liabilities', balances: { CNY: '-120.00' } },
]

function txn(
  id: number,
  date: string,
  who: string,
  postings: Array<{ account_id: number; commodity: string; amount: string }>,
  tags: string[] = [],
): ReportTxn {
  return { id, date, description: `交易${id}`, created_by_name: who, tags, postings }
}

const TXNS: ReportTxn[] = [
  // 支出 10.00 CNY + 浮点尾差用例 0.10 / 0.20
  txn(1, '2026-11-10', '阿文', [
    { account_id: 2, commodity: 'CNY', amount: '10.00' },
    { account_id: 1, commodity: 'CNY', amount: '-10.00' },
  ], ['餐饮']),
  txn(2, '2026-11-10', '阿文', [
    { account_id: 2, commodity: 'CNY', amount: '0.10' },
    { account_id: 5, commodity: 'CNY', amount: '0.20' },
    { account_id: 1, commodity: 'CNY', amount: '-0.30' },
  ], ['餐饮']),
  // 收入 100.00 CNY
  txn(3, '2026-11-11', '小林', [
    { account_id: 3, commodity: 'CNY', amount: '-100.00' },
    { account_id: 1, commodity: 'CNY', amount: '100.00' },
  ]),
  // 纯转账：全部 Assets 分录，收支都不计
  txn(4, '2026-11-11', '小林', [
    { account_id: 1, commodity: 'CNY', amount: '-50.00' },
    { account_id: 4, commodity: 'CNY', amount: '50.00' },
  ]),
  // 外币支出：CNY 统计必须完全忽略
  txn(5, '2026-11-11', '阿文', [
    { account_id: 2, commodity: 'USD', amount: '7.00' },
    { account_id: 1, commodity: 'USD', amount: '-7.00' },
  ]),
]

describe('P-11：时间桶与筛选', () => {
  it('周桶固定 7 天且以周一为起点', () => {
    const buckets = periodBuckets('week', new Date(2026, 10, 11))
    expect(buckets.length).toBe(7)
    expect(buckets[0].label).toBe('周一')
    expect(buckets[6].label).toBe('周日')
    expect(buckets[0].key).toBe('2026-11-09')
    expect(buckets[6].key).toBe('2026-11-15')
  })

  it('月桶按当月天数（2026 年 2 月 28 天）、年桶 12 个月', () => {
    expect(periodBuckets('month', new Date(2026, 1, 1)).length).toBe(28)
    expect(periodBuckets('year', new Date(2026, 1, 1)).length).toBe(12)
  })

  it('年桶用 YYYY-MM 前缀比较，周/月用完整日期', () => {
    const year = periodBuckets('year', new Date(2026, 0, 1))
    const month = periodBuckets('month', new Date(2026, 10, 1))
    expect(inBuckets('2026-11-11', year, 'year')).toBe(true)
    expect(inBuckets('2025-11-11', year, 'year')).toBe(false)
    expect(inBuckets('2026-11-11', month, 'month')).toBe(true)
    expect(inBuckets('2026-12-01', month, 'month')).toBe(false)
  })

  it('dateString 用本地时区，shiftPeriod 按周期平移', () => {
    expect(dateString(new Date(2026, 10, 11))).toBe('2026-11-11')
    expect(dateString(shiftPeriod('week', new Date(2026, 10, 11), -1))).toBe('2026-11-04')
    expect(dateString(shiftPeriod('month', new Date(2026, 0, 15), 1))).toBe('2026-02-15')
  })

  it('标签下钻与时间区间同时生效', () => {
    const month = periodBuckets('month', new Date(2026, 10, 1))
    expect(filterReportTransactions(TXNS, month, 'month', '').length).toBe(5)
    expect(filterReportTransactions(TXNS, month, 'month', '餐饮').length).toBe(2)
    expect(filterReportTransactions(TXNS, periodBuckets('month', new Date(2026, 9, 1)), 'month', '').length).toBe(0)
    expect(collectTags(TXNS)).toEqual(['餐饮'])
  })
})

describe('P-11：分录级收支与币种隔离', () => {
  it('CNY 收入 100.00、支出 10.30，纯转账不计入', () => {
    const totals = incomeExpenseTotals(TXNS, ACCOUNTS, 'CNY')
    expect(totals.income).toBe('100.00')
    expect(totals.expense).toBe('10.30')
  })

  it('退款冲减带符号：支出 +100 与 -30 → 70；收入 -100 与 +20 → 80', () => {
    const refundTxns: ReportTxn[] = [
      txn(11, '2026-11-12', '阿文', [
        { account_id: 2, commodity: 'CNY', amount: '100.00' },
        { account_id: 1, commodity: 'CNY', amount: '-100.00' },
      ]),
      txn(12, '2026-11-12', '阿文', [
        { account_id: 2, commodity: 'CNY', amount: '-30.00' },
        { account_id: 1, commodity: 'CNY', amount: '30.00' },
      ]),
      txn(13, '2026-11-12', '小林', [
        { account_id: 3, commodity: 'CNY', amount: '-100.00' },
        { account_id: 1, commodity: 'CNY', amount: '100.00' },
      ]),
      txn(14, '2026-11-12', '小林', [
        { account_id: 3, commodity: 'CNY', amount: '20.00' },
        { account_id: 1, commodity: 'CNY', amount: '-20.00' },
      ]),
    ]
    const totals = incomeExpenseTotals(refundTxns, ACCOUNTS, 'CNY')
    expect(totals.expense).toBe('70.00')
    expect(totals.income).toBe('80.00')
  })

  it('负合计允许存在：Income +20（退款超收入）→ 收入 -20.00，不取绝对值', () => {
    const only = [
      txn(15, '2026-11-12', '小林', [
        { account_id: 3, commodity: 'CNY', amount: '20.00' },
        { account_id: 1, commodity: 'CNY', amount: '-20.00' },
      ]),
    ]
    expect(incomeExpenseTotals(only, ACCOUNTS, 'CNY').income).toBe('-20.00')
  })

  it('分类聚合带符号：退款负分录冲减分类合计', () => {
    const refundTxns: ReportTxn[] = [
      txn(21, '2026-11-12', '阿文', [
        { account_id: 2, commodity: 'CNY', amount: '100.00' },
        { account_id: 1, commodity: 'CNY', amount: '-100.00' },
      ]),
      txn(22, '2026-11-12', '阿文', [
        { account_id: 2, commodity: 'CNY', amount: '-30.00' },
        { account_id: 1, commodity: 'CNY', amount: '30.00' },
      ]),
    ]
    const shares = categoryShares(refundTxns, ACCOUNTS, 'CNY')
    expect(shares[0].label).toBe('食品')
    expect(shares[0].amount).toBe('70.00')
  })

  it('0.10 + 0.20 = 0.30，无浮点尾差（AC-22）', () => {
    const onlySmall = [TXNS[1]]
    expect(incomeExpenseTotals(onlySmall, ACCOUNTS, 'CNY').expense).toBe('0.30')
  })

  it('USD 统计只含 USD 分录，绝不跨币种求和', () => {
    const usd = incomeExpenseTotals(TXNS, ACCOUNTS, 'USD')
    expect(usd.expense).toBe('7.00')
    expect(usd.income).toBe('0.00')
    expect(incomeExpenseTotals(TXNS, ACCOUNTS, 'CNY').expense).toBe('10.30')
  })

  it('主币种选支出绝对额最大的币种，无数据时回退默认', () => {
    expect(pickCommodity(TXNS, ACCOUNTS, 'CNY')).toBe('CNY')
    expect(pickCommodity([], ACCOUNTS, 'CNY')).toBe('CNY')
    expect(collectCommodities(TXNS, 'CNY')).toEqual(['CNY', 'USD'])
  })

  it('趋势序列与桶等长，且按日期归桶', () => {
    const month = periodBuckets('month', new Date(2026, 10, 1))
    const series = trendSeries(TXNS, ACCOUNTS, 'CNY', month, 'month')
    expect(series.income.length).toBe(30)
    expect(series.income[9]).toBe('0.00')
    expect(series.expense[9]).toBe('10.30')
    expect(series.income[10]).toBe('100.00')
  })
})

describe('P-11：分类 / 成员 / 试算平衡', () => {
  it('分类占比按金额降序，比例合计约 1', () => {
    const shares = categoryShares(TXNS, ACCOUNTS, 'CNY')
    expect(shares[0].label).toBe('食品')
    expect(shares[0].amount).toBe('10.10')
    expect(shares[1].amount).toBe('0.20')
    const total = shares.reduce((sum, item) => sum + item.ratio, 0)
    expect(total).toBeCloseTo(1, 6)
  })

  it('成员贡献按记账人聚合笔数与支出金额', () => {
    const members = memberContributions(TXNS, ACCOUNTS, 'CNY')
    const a = members.find((item) => item.name === '阿文')
    const b = members.find((item) => item.name === '小林')
    expect(a?.count).toBe(3)
    expect(a?.amount).toBe('10.30')
    expect(b?.count).toBe(2)
    expect(b?.amount).toBe('0.00')
  })

  it('试算平衡只列该币种有余额的账户，负债保留负号', () => {
    const rows = trialBalanceRows(ACCOUNTS, 'CNY')
    expect(rows.length).toBe(2)
    expect(rows[0].label).toBe('现金')
    expect(rows[1].balance).toBe('-120.00')
    expect(trialBalanceRows(ACCOUNTS, 'USD')).toEqual([])
  })
})

describe('reports.category.test.ts（2026-12-11 合并）', () => {
const ACCOUNTS: SummaryAccount[] = [
  { id: 1, name: 'Assets:Cash', display_name: '现金', type: 'Assets' },
  // 两个同名不同 id 的分类账户 —— T39 要解决的正是这个场景
  { id: 10, name: 'Expenses:Food:A', display_name: '餐饮', type: 'Expenses' },
  { id: 11, name: 'Expenses:Food:B', display_name: '餐饮', type: 'Expenses' },
  { id: 20, name: 'Income:Salary', display_name: '工资', type: 'Income' },
]

function txn(id: number, date: string, postings: ReportTxn['postings']): ReportTxn {
  return { id, date, description: `t${id}`, created_by_name: '阿文', postings }
}

const TXNS: ReportTxn[] = [
  txn(1, '2026-11-01', [
    { account_id: 10, commodity: 'CNY', amount: '30.00' },
    { account_id: 1, commodity: 'CNY', amount: '-30.00' },
  ]),
  txn(2, '2026-11-02', [
    { account_id: 11, commodity: 'CNY', amount: '70.00' },
    { account_id: 1, commodity: 'CNY', amount: '-70.00' },
  ]),
  txn(3, '2026-11-03', [
    { account_id: 10, commodity: 'CNY', amount: '50.00' },
    { account_id: 1, commodity: 'CNY', amount: '-50.00' },
  ]),
  txn(4, '2026-11-04', [
    { account_id: 20, commodity: 'CNY', amount: '-900.00' },
    { account_id: 1, commodity: 'CNY', amount: '900.00' },
  ]),
  // 外币交易：CNY 口径下必须被隔离
  txn(5, '2026-11-05', [
    { account_id: 10, commodity: 'USD', amount: '9.00' },
    { account_id: 1, commodity: 'USD', amount: '-9.00' },
  ]),
]

describe('categoryShares：按 account id 聚合（T39）', () => {
  it('同名子账户分成两行，不合并', () => {
    const rows = categoryShares(TXNS, ACCOUNTS, 'CNY')
    expect(rows).toHaveLength(2)
    // 金额降序：id 11 的 70 在 id 10 的 80 之后 → 实际 id10=80(id 1+3)
    expect(rows.map((row) => row.id).sort((a, b) => Number(a) - Number(b))).toEqual([10, 11])
    const first = rows[0]
    expect(first.id).toBe(10)
    expect(first.amount).toBe('80.00')
    expect(first.count).toBe(2)
  })

  it('label 仍是展示名（既有字段语义未变）', () => {
    const rows = categoryShares(TXNS, ACCOUNTS, 'CNY')
    for (const row of rows) {
      expect(row.label).toBe('餐饮')
    }
  })

  it('count 是交易笔数（去重 txn），不是分录数', () => {
    const rows = categoryShares(TXNS, ACCOUNTS, 'CNY')
    const id10 = rows.find((row) => row.id === 10)
    expect(id10 === undefined ? -1 : id10.count).toBe(2)
  })

  it('kind 参数切换收入侧，并回填到每行', () => {
    const rows = categoryShares(TXNS, ACCOUNTS, 'CNY', 8, 'Income')
    expect(rows).toHaveLength(1)
    expect(rows[0].kind).toBe('Income')
    expect(rows[0].id).toBe(20)
    expect(rows[0].label).toBe('工资')
    // 收入分录取反后为正（fava 口径）
    expect(rows[0].amount).toBe('900.00')
  })

  it('币种隔离：USD 交易不进 CNY 口径', () => {
    const rows = categoryShares(TXNS, ACCOUNTS, 'CNY')
    let total = 0
    for (const row of rows) {
      total += Number(row.amount)
    }
    expect(total).toBe(150)
    const usd = categoryShares(TXNS, ACCOUNTS, 'USD')
    expect(usd).toHaveLength(1)
    expect(usd[0].amount).toBe('9.00')
  })

  it('账户查不到的分录被排除（不是「未分类」行）—— 既有 matches 语义', () => {
    // `matches()` 要求 account 存在且 type 命中，因此未知 account_id 的分录
    // 在过滤阶段就被剔除。`id: null` 的「未分类」分支是防御性代码（当前不可达），
    // 这里把**真实行为**钉住，避免将来有人误以为会出一行「未分类」。
    const orphan = [txn(9, '2026-11-06', [{ account_id: 999, commodity: 'CNY', amount: '5.00' }])]
    const rows = categoryShares([...TXNS, ...orphan], ACCOUNTS, 'CNY')
    expect(rows.find((row) => row.id === null)).toBeUndefined()
    let total = 0
    for (const row of rows) {
      total += Number(row.amount)
    }
    expect(total).toBe(150)
  })

  it('既有三个字段仍齐备（旧报表页已下线，但字段契约仍被统计页消费）', () => {
    const rows = categoryShares(TXNS, ACCOUNTS, 'CNY')
    for (const row of rows) {
      expect(typeof row.label).toBe('string')
      expect(typeof row.amount).toBe('string')
      expect(typeof row.ratio).toBe('number')
      expect(row.ratio).toBeGreaterThanOrEqual(0)
      expect(row.ratio).toBeLessThanOrEqual(1)
    }
  })
})
})
