/**
 * 记一笔金额平衡与净资产符号口径用例（AC-12 / AC-22 / AC-23 前置）
 *
 * 全部金额走 core/Money 定点运算，禁止裸浮点参与。
 *
 * 原 record.edge.test.ts，2026-12-11 合并（用例逐条搬运，断言零改动）。
 */

import { describe, expect, it } from 'vitest'
import {
  accountLabel,
  accountOptionLabel,
  balanceDiffByCommodity,
  buildPostings,
  computeBalanceSummary,
  displayEntryOf,
  displayKindOf,
  evaluateAmountExpression,
  accountRunningBalances,
  indentOptionLabel,
  postingsBalanced,
  todayString,
  transactionKind,
  transferAmount,
  postingAmountForAccount,
  transferRoute,
  type PostingLike,
  type RecordForm,
  type SummaryAccount,
} from './record'
import { Money } from './Money'

const accounts: SummaryAccount[] = [
  {
    id: 1,
    name: 'Assets:Cash',
    display_name: '招商储蓄',
    type: 'Assets',
    balances: { CNY: '-38.50' },
  },
  {
    id: 2,
    name: 'Expenses:Food',
    display_name: '食品饮料',
    type: 'Expenses',
    balances: { CNY: '38.50' },
  },
  {
    id: 3,
    name: 'Income:Salary',
    display_name: '薪资收入',
    type: 'Income',
    balances: { CNY: '-9500.00' },
  },
  {
    id: 4,
    name: 'Liabilities:CreditCard',
    display_name: '信用卡',
    type: 'Liabilities',
    balances: { CNY: '-2340.50' },
  },
  {
    id: 5,
    name: 'Assets:Bank',
    display_name: '工商银行',
    type: 'Assets',
    balances: { CNY: '12000.00' },
  },
]

function form(overrides: Partial<RecordForm> = {}): RecordForm {
  return {
    kind: 'expense',
    amountExpression: '38.50',
    date: '2026-11-09',
    description: '午餐',
    tags: [],
    categoryAccountId: 2,
    fundAccountId: 1,
    transferFromAccountId: null,
    transferToAccountId: null,
    ...overrides,
  }
}

describe('金额表达式定点求值', () => {
  it('0.1+0.2 无浮点尾差（AC-22）', () => {
    expect(evaluateAmountExpression('0.1+0.2').toString()).toBe('0.30')
    expect(evaluateAmountExpression('12.5-2.5').toString()).toBe('10.00')
    expect(evaluateAmountExpression('.5+12.').toString()).toBe('12.50')
    expect(evaluateAmountExpression('0.1+0.2+0.3').toString()).toBe('0.60')
  })

  it('非法表达式直接抛错，绝不静默按 0 处理', () => {
    expect(() => evaluateAmountExpression('1e3')).toThrow(RangeError)
    expect(() => evaluateAmountExpression('1+')).toThrow(RangeError)
    expect(() => evaluateAmountExpression('+1')).toThrow(RangeError)
    expect(() => evaluateAmountExpression('')).toThrow(RangeError)
  })

  it('四则运算从左到右顺序求值，不启用乘除优先级（§5-E）', () => {
    expect(evaluateAmountExpression('1+2*3').toString()).toBe('9.00')
    expect(evaluateAmountExpression('12/2*3').toString()).toBe('18.00')
    expect(evaluateAmountExpression('86.5*2').toString()).toBe('173.00')
    expect(evaluateAmountExpression('1*2').toString()).toBe('2.00')
    expect(evaluateAmountExpression('9/2').toString()).toBe('4.50')
    expect(evaluateAmountExpression('10-2/4').toString()).toBe('2.00')
  })

  it('每步舍入到两位定点再参与下一步：100/3*3 = 99.99', () => {
    // 100/3 → 33.33（HALF_UP），33.33*3 → 99.99；若全精度链则得 100.00。
    expect(evaluateAmountExpression('100/3*3').toString()).toBe('99.99')
    expect(evaluateAmountExpression('1/3*3').toString()).toBe('0.99')
  })

  it('除数为 0 抛「除数不能为 0」，绝不静默返回 0 / NaN', () => {
    expect(() => evaluateAmountExpression('9/0')).toThrow('除数不能为 0')
    expect(() => evaluateAmountExpression('9/0.00')).toThrow('除数不能为 0')
    expect(() => evaluateAmountExpression('1+2/0')).toThrow('除数不能为 0')
    expect(() => evaluateAmountExpression('8/2/0')).toThrow('除数不能为 0')
  })

  it('连续运算符、以运算符结尾、以运算符开头一律抛错', () => {
    const illegal = ['1++2', '1--2', '1+-2', '1**2', '1+*2', '1//2', '1*/2', '1*', '1/', '*1', '/1']
    for (const expr of illegal) {
      expect(() => evaluateAmountExpression(expr), `表达式 ${expr} 应被拒绝`).toThrow(RangeError)
    }
  })
})

describe('记一笔分录平衡与符号口径', () => {
  it('支出：Expenses +amount / 资金账户 -amount，且配平', () => {
    const postings = buildPostings(form(), accounts, 'CNY')
    expect(postings).toHaveLength(2)
    expect(postings[0].accountId).toBe(2)
    expect(postings[0].amount).toBe('38.50')
    expect(postings[1].accountId).toBe(1)
    expect(postings[1].amount).toBe('-38.50')
    expect(postingsBalanced(postings)).toBe(true)
  })

  it('收入：Income -amount / 资金账户 +amount，且配平', () => {
    const postings = buildPostings(
      form({ kind: 'income', amountExpression: '100.00', categoryAccountId: 3 }),
      accounts,
      'CNY',
    )
    expect(postings[0].amount).toBe('-100.00')
    expect(postings[1].amount).toBe('100.00')
    expect(postingsBalanced(postings)).toBe(true)
  })

  it('转账：转出 -amount / 转入 +amount，且配平', () => {
    const postings = buildPostings(
      form({
        kind: 'transfer',
        amountExpression: '2000.00',
        transferFromAccountId: 1,
        transferToAccountId: 5,
      }),
      accounts,
      'CNY',
    )
    expect(postings[0].accountId).toBe(1)
    expect(postings[0].amount).toBe('-2000.00')
    expect(postings[1].accountId).toBe(5)
    expect(postings[1].amount).toBe('2000.00')
    expect(postingsBalanced(postings)).toBe(true)
  })

  it('拒绝同一账户转账、跨币种转账与零金额', () => {
    expect(() =>
      buildPostings(
        form({ kind: 'transfer', transferFromAccountId: 1, transferToAccountId: 1 }),
        accounts,
        'CNY',
      ),
    ).toThrow(RangeError)
    const mixed: SummaryAccount[] = [
      { id: 1, name: 'Assets:Cash', type: 'Assets', commodity_restriction: 'CNY' },
      { id: 5, name: 'Assets:USD', type: 'Assets', commodity_restriction: 'USD' },
    ]
    expect(() =>
      buildPostings(
        form({ kind: 'transfer', transferFromAccountId: 1, transferToAccountId: 5 }),
        mixed,
        'CNY',
      ),
    ).toThrow(RangeError)
    expect(() => buildPostings(form({ amountExpression: '0' }), accounts, 'CNY')).toThrow(
      RangeError,
    )
  })

  it('缺账户 / 账户不在当前账本时给出可定位的校验错误', () => {
    expect(() => buildPostings(form({ fundAccountId: null }), accounts, 'CNY')).toThrow(
      RangeError,
    )
    expect(() => buildPostings(form({ categoryAccountId: 999 }), accounts, 'CNY')).toThrow(
      RangeError,
    )
  })
})

describe('首页最近流水展示语义（转账 / 支出 / 收入）', () => {
  const viewAccounts: SummaryAccount[] = [
    { id: 1, name: 'Assets:Cash', display_name: '招商储蓄', type: 'Assets' },
    { id: 2, name: 'Assets:Bank', display_name: '工商银行', type: 'Assets' },
    { id: 3, name: 'Liabilities:Card', display_name: '信用卡', type: 'Liabilities' },
    { id: 4, name: 'Expenses:Food', display_name: '食品饮料', type: 'Expenses' },
    { id: 5, name: 'Income:Salary', display_name: '薪资收入', type: 'Income' },
    { id: 6, name: 'Equity:Opening', display_name: '期初余额', type: 'Equity' },
  ]
  const posting = (account_id: number, amount: string): PostingLike => ({
    account_id,
    amount,
  })

  it('转账：分录全为资金账户 → transfer，金额取转出方绝对值且为正', () => {
    const postings = [posting(1, '-100.00'), posting(2, '100.00')]
    expect(transactionKind(postings, viewAccounts)).toBe('transfer')
    expect(transferAmount(postings, viewAccounts)).toBe('100.00')
    expect(transferAmount(postings, viewAccounts).charAt(0)).not.toBe('-')
    expect(transferRoute(postings, viewAccounts)).toBe('招商储蓄 → 工商银行')
  })

  it('转账：信用卡（Liabilities）转出同样按绝对值展示', () => {
    const postings = [posting(3, '-38.50'), posting(2, '38.50')]
    expect(transactionKind(postings, viewAccounts)).toBe('transfer')
    expect(transferAmount(postings, viewAccounts)).toBe('38.50')
    expect(transferRoute(postings, viewAccounts)).toBe('信用卡 → 工商银行')
  })

  it('支出：含 Expenses → expense（与转账明确区分）', () => {
    const postings = [posting(4, '38.50'), posting(1, '-38.50')]
    expect(transactionKind(postings, viewAccounts)).toBe('expense')
  })

  it('收入：含 Income → income', () => {
    const postings = [posting(5, '-9500.00'), posting(1, '9500.00')]
    expect(transactionKind(postings, viewAccounts)).toBe('income')
  })

  it('混合 / 异常回退 expense（未知账户类型、空分录、账户未加载）；Equity 期初返回 opening（批 2.5）', () => {
    // 未知账户类型（Equity 归入 opening，见下一条断言；此处用真正未知的类型）。
    expect(
      transactionKind([posting(998, '1.00'), posting(1, '-1.00')], viewAccounts),
    ).toBe('expense')
    expect(transactionKind([], viewAccounts)).toBe('expense')
    expect(transactionKind([posting(999, '-1.00')], viewAccounts)).toBe('expense')
  })

  it('批 2.5：含 Equity 分录的期初交易 → opening（优先级最高，禁止被标成支出）', () => {
    // viewAccounts[?] 无 Equity：局部补充 Equity 账户定义。
    const withEquity: SummaryAccount[] = [
      ...viewAccounts,
      { id: 6, name: 'Equity:Opening-Balances', type: 'Equity' },
    ]
    expect(
      transactionKind([posting(6, '12500.00'), posting(1, '12500.00')], withEquity),
    ).toBe('opening')
    // 混合 Expenses + Equity 时 opening 仍优先（期初冲正场景）。
    expect(
      transactionKind(
        [posting(6, '12500.00'), posting(4, '100.00'), posting(1, '12600.00')],
        withEquity,
      ),
    ).toBe('opening')
  })

  it('转账金额无负值分录时回退第一条资金分录绝对值，非法金额容错为 0.00', () => {
    expect(
      transferAmount([posting(1, '100.00'), posting(2, '-100.00')], viewAccounts),
    ).toBe('100.00')
    expect(transferAmount([posting(1, 'oops')], viewAccounts)).toBe('0.00')
    expect(transferAmount([], viewAccounts)).toBe('0.00')
  })
})

describe('首页净资产口径', () => {
  it('ΣAssets + ΣLiabilities，负债与净资产为负时保留负号（AC-12 / §6.4）', () => {
    const summary = computeBalanceSummary(accounts, 'CNY')
    // Assets: -38.50 + 12000.00 = 11961.50；Liabilities: -2340.50。
    expect(summary.assetTotal).toBe('11961.50')
    expect(summary.liabilityTotal).toBe('-2340.50')
    expect(summary.netWorthTotal).toBe('9621.00')
    expect(summary.netWorth.CNY).toBe('9621.00')

    const negative = computeBalanceSummary(
      [
        { id: 1, name: 'Assets:Cash', type: 'Assets', balances: { CNY: '100.00' } },
        { id: 2, name: 'Liabilities:Loan', type: 'Liabilities', balances: { CNY: '-500.00' } },
      ],
      'CNY',
    )
    expect(negative.netWorthTotal).toBe('-400.00')
    expect(negative.netWorthTotal.charAt(0)).toBe('-')
  })

  it('账本默认币种无余额时回退到首个有数据的币种，避免首页误显示 0.00', () => {
    const summary = computeBalanceSummary(
      [
        {
          id: 1,
          name: 'Assets:Cash',
          type: 'Assets',
          balances: { USD: '12.00' },
        },
      ],
      'CNY',
    )
    expect(summary.commodity).toBe('USD')
    expect(summary.netWorthTotal).toBe('12.00')
  })

  it('多币种分组求和、非法余额按 0 容错，Expenses / Income 不计入净资产', () => {
    const summary = computeBalanceSummary(
      [
        { id: 1, name: 'Assets:Cash', type: 'Assets', balances: { CNY: '0.10', USD: '1.00' } },
        { id: 2, name: 'Assets:Bank', type: 'Assets', balances: { CNY: '0.20' } },
        { id: 3, name: 'Liabilities:Card', type: 'Liabilities', balances: { CNY: 'oops' } },
        { id: 4, name: 'Expenses:Food', type: 'Expenses', balances: { CNY: '999.00' } },
        { id: 5, name: 'Income:Salary', type: 'Income', balances: { CNY: '-999.00' } },
      ],
      'CNY',
    )
    expect(summary.assetTotal).toBe('0.30')
    expect(summary.liabilityTotal).toBe('0.00')
    expect(summary.netWorthTotal).toBe('0.30')
    expect(summary.netWorth.USD).toBe('1.00')
  })
})

describe('日期', () => {
  it('按本地时区补零，不依赖 toISOString 造成跨日', () => {
    expect(todayString(new Date(2026, 10, 9, 23, 30))).toBe('2026-11-09')
    expect(todayString(new Date(2026, 0, 5, 8, 0))).toBe('2026-01-05')
  })
})

describe('批 2.5：混合交易回退 / 账户 journal / 高级双录配平', () => {
  const viewAccounts: SummaryAccount[] = [
    { id: 1, name: 'Assets:Cash', display_name: '招商储蓄', type: 'Assets' },
    { id: 2, name: 'Assets:Bank', display_name: '工商银行', type: 'Assets', commodity_restriction: 'USD' },
    { id: 3, name: 'Liabilities:Card', display_name: '信用卡', type: 'Liabilities' },
    { id: 4, name: 'Expenses:Food', display_name: '食品饮料', type: 'Expenses' },
    { id: 5, name: 'Income:Salary', display_name: '薪资收入', type: 'Income' },
  ]
  const posting = (account_id: number, amount: string, commodity?: string) => ({
    account_id,
    amount,
    commodity,
  })

  it('混合交易（Expenses + Income）displayEntryOf 优先取正号资金分录（净收款）', () => {
    const entry = displayEntryOf(
      [
        posting(4, '-50.00', 'CNY'),
        posting(5, '-30.00', 'CNY'),
        posting(1, '80.00', 'CNY'),
      ],
      viewAccounts,
    )
    expect(entry).toEqual({ amount: '80.00', commodity: 'CNY' })
    // kind 整笔启发式仍标 expense（badge 用），统计不受影响。
    expect(
      transactionKind(
        [posting(4, '-50.00', 'CNY'), posting(5, '-30.00', 'CNY'), posting(1, '80.00', 'CNY')],
        viewAccounts,
      ),
    ).toBe('expense')
  })

  it('displayEntryOf 币种取代表分录自身（非主币种不错标）', () => {
    const entry = displayEntryOf(
      [posting(2, '-100.00', 'USD'), posting(4, '100.00', 'USD')],
      viewAccounts,
    )
    expect(entry.commodity).toBe('USD')
    // 转账：转出方分录的币种。
    const transfer = displayEntryOf(
      [posting(1, '-200.00', 'CNY'), posting(2, '200.00', 'CNY')],
      viewAccounts,
    )
    expect(transfer).toEqual({ amount: '200.00', commodity: 'CNY' })
  })

  it('postingAmountForAccount：负债 / Income 账户按分录原值原符号（账户侧 journal）', () => {
    const txn = {
      postings: [posting(3, '3200.00', 'CNY'), posting(1, '-3200.00', 'CNY')],
    }
    // 信用卡（负债）分录原值为正（还款减少负债）。
    expect(postingAmountForAccount(txn, 3)).toBe('3200.00')
    expect(postingAmountForAccount(txn, 1)).toBe('-3200.00')
    expect(postingAmountForAccount(txn, 999)).toBe('0.00')
  })

  it('accountRunningBalances：仅主币种累计（取舍见函数注释），按日期升序', () => {
    const txns = [
      { id: 3, date: '2026-11-03', postings: [posting(3, '-500.00', 'CNY')] },
      { id: 1, date: '2026-11-01', postings: [posting(3, '3200.00', 'CNY')] },
      { id: 2, date: '2026-11-02', postings: [posting(3, '100.00', 'USD')] },
    ]
    const balances = accountRunningBalances(txns, 3, 'CNY')
    expect(balances[1]).toBe('3200.00')
    expect(balances[2]).toBe('3200.00') // USD 分录不计入主币种 running balance
    expect(balances[3]).toBe('2700.00')
  })

  it('balanceDiffByCommodity：按币种分组合计，差额明细供高级双录渲染', () => {
    expect(
      balanceDiffByCommodity([
        { commodity: 'CNY', amount: '100.00' },
        { commodity: 'CNY', amount: '-100.00' },
      ]),
    ).toEqual([])
    expect(balanceDiffByCommodity([
      { commodity: 'CNY', amount: '100.00' },
      { commodity: 'CNY', amount: '-30.00' },
      { commodity: 'USD', amount: '-5.00' },
      { commodity: 'USD', amount: '-5.00' },
    ])).toEqual([
      { commodity: 'CNY', diff: '70.00' },
      { commodity: 'USD', diff: '-10.00' },
    ])
  })
})

describe('展示类型 displayKindOf：还款主体 + 小额优惠（Bug2）', () => {
  const kindAccounts: SummaryAccount[] = [
    { id: 1, name: 'Assets:Bank', type: 'Assets' },
    { id: 2, name: 'Liabilities:CreditCard', type: 'Liabilities' },
    { id: 3, name: 'Income:Discount', type: 'Income' },
    { id: 4, name: 'Expenses:Food', type: 'Expenses' },
    { id: 5, name: 'Equity:Opening', type: 'Equity' },
  ]
  const posting = (account_id: number, amount: string): PostingLike => ({
    account_id,
    amount,
  })
  /** 还款主体：Assets -4997 / Liabilities +5000 / Income -3。 */
  const compound = [
    posting(1, '-4997.00'),
    posting(2, '5000.00'),
    posting(3, '-3.00'),
  ]

  it('复合交易：原始 transactionKind 仍为 income，展示类型降格为 transfer', () => {
    expect(transactionKind(compound, kindAccounts)).toBe('income')
    expect(displayKindOf(compound, kindAccounts)).toBe('transfer')
    // 展示金额复用 transferAmount 口径（取转出方绝对值），但 postings 未被改写。
    expect(displayEntryOf(compound, kindAccounts)).toEqual({ amount: '4997.00', commodity: '' })
    expect(compound.map((p) => p.amount)).toEqual(['-4997.00', '5000.00', '-3.00'])
  })

  it('五类不退化：退款 / 期初 / 纯收入 / 纯支出 / 转账', () => {
    // 退款：同时含 Expenses + Income（transactionKind 已是 expense）。
    const refund = [posting(1, '100.00'), posting(4, '-105.00'), posting(3, '5.00')]
    expect(displayKindOf(refund, kindAccounts)).toBe('expense')
    // 期初：含 Equity。
    const opening = [posting(1, '1000.00'), posting(5, '-1000.00')]
    expect(displayKindOf(opening, kindAccounts)).toBe('opening')
    // 纯收入 / 纯支出 / 转账。
    expect(displayKindOf([posting(1, '100.00'), posting(3, '-100.00')], kindAccounts)).toBe('income')
    expect(displayKindOf([posting(1, '-100.00'), posting(4, '100.00')], kindAccounts)).toBe('expense')
    expect(displayKindOf([posting(1, '-100.00'), posting(2, '100.00')], kindAccounts)).toBe('transfer')
  })

  it('五条条件任一不满足就不降格，且金额比较走 Money decimal', () => {
    // 优惠不小于最小资金分录：主体就是收入。
    expect(
      displayKindOf([posting(1, '-3.00'), posting(2, '5000.00'), posting(3, '-3.00')], kindAccounts),
    ).toBe('income')
    // Income 为正（真实收入）。
    expect(
      displayKindOf([posting(1, '-4997.00'), posting(2, '5000.00'), posting(3, '3.00')], kindAccounts),
    ).toBe('income')
    // 两条 Income 分录。
    expect(
      displayKindOf(
        [posting(1, '-4997.00'), posting(2, '5000.00'), posting(3, '-2.00'), posting(3, '-1.00')],
        kindAccounts,
      ),
    ).toBe('income')
    // 只有一条资金分录（没有一负一正）。
    expect(
      displayKindOf([posting(1, '-4997.00'), posting(3, '4997.00')], kindAccounts),
    ).toBe('income')
    // 非法金额保守不降格。
    expect(
      displayKindOf([posting(1, 'oops'), posting(2, '5000.00'), posting(3, '-3.00')], kindAccounts),
    ).toBe('income')
    // 小数精度：0.01 < 0.02 成立（证明未用浮点近似）。
    expect(
      displayKindOf([posting(1, '-0.02'), posting(2, '0.03'), posting(3, '-0.01')], kindAccounts),
    ).toBe('transfer')
  })
})

describe('账户选项标签（父下拉可辨识化地基）', () => {
  it('显示名非空：文案为「显示名（全名）」（全角括号，与全站中文文案一致）', () => {
    expect(accountOptionLabel({ name: 'Expenses:Food', display_name: '餐饮' })).toBe(
      '餐饮（Expenses:Food）',
    )
  })

  it('display_name 缺失或空串：退回裸全名', () => {
    expect(accountOptionLabel({ name: 'Assets:Item3' })).toBe('Assets:Item3')
    expect(accountOptionLabel({ name: 'Assets:Item3', display_name: '' })).toBe('Assets:Item3')
  })

  it('indentOptionLabel：depth 0 无前缀；depth 2 前缀为两个全角空格 U+3000', () => {
    expect(indentOptionLabel('Assets:Bank', 0)).toBe('Assets:Bank')
    expect(indentOptionLabel('Assets:Bank:CMB', 2)).toBe('\u3000\u3000Assets:Bank:CMB')
  })
})

describe('record.edge.test.ts（2026-12-11 合并）', () => {
function account(
  id: number,
  type: string,
  balances?: Record<string, string>,
  commodityRestriction?: string,
): SummaryAccount {
  return {
    id,
    name: `${type}:A${id}`,
    display_name: `账户${id}`,
    type,
    commodity_restriction: commodityRestriction,
    balances,
  }
}

function form(overrides: Partial<RecordForm> = {}): RecordForm {
  return {
    kind: 'expense',
    amountExpression: '38.50',
    date: '2026-11-10',
    description: '午餐',
    tags: [],
    categoryAccountId: 2,
    fundAccountId: 1,
    transferFromAccountId: null,
    transferToAccountId: null,
    ...overrides,
  }
}

const baseAccounts: SummaryAccount[] = [
  account(1, 'Assets', { CNY: '12000.00' }),
  account(2, 'Expenses', { CNY: '38.50' }),
  account(3, 'Income', { CNY: '-9500.00' }),
  account(4, 'Liabilities', { CNY: '-2340.50' }),
  account(5, 'Assets', { CNY: '-38.50' }),
]

describe('边界 A：金额表达式定点求值（AC-22）', () => {
  it('0.1+0.2 与长链小数运算全程无浮点尾差', () => {
    expect(evaluateAmountExpression('0.1+0.2').toString()).toBe('0.30')
    expect(evaluateAmountExpression('0.1+0.2+0.3').toString()).toBe('0.60')
    expect(evaluateAmountExpression('0.1+0.2+0.3+0.4+0.5').toString()).toBe('1.50')
    expect(evaluateAmountExpression('12.5-2.5').toString()).toBe('10.00')
    expect(evaluateAmountExpression('0.3-0.1').toString()).toBe('0.20')
    // 99999999.99 + 0.01 不得出现 100000000.00000001 之类尾差
    expect(evaluateAmountExpression('99999999.99+0.01').toString()).toBe('100000000.00')
  })

  it('表达式结果取绝对值（方向由三 Tab 决定），键盘输入形态可识别', () => {
    expect(evaluateAmountExpression('1-2').toString()).toBe('1.00')
    expect(evaluateAmountExpression('5-8+1').toString()).toBe('2.00')
    expect(evaluateAmountExpression('.5').toString()).toBe('0.50')
    expect(evaluateAmountExpression('12.').toString()).toBe('12.00')
  })

  it('P2 四则扩展：顺序求值、逐步定点、除零报错（§5-E）', () => {
    // 1*2 现为合法表达式（旧基线「必抛」口径已废止）。
    expect(evaluateAmountExpression('1*2').toString()).toBe('2.00')
    // 从左到右、不做乘除优先级。
    expect(evaluateAmountExpression('1+2*3').toString()).toBe('9.00')
    expect(evaluateAmountExpression('86.5*2').toString()).toBe('173.00')
    expect(evaluateAmountExpression('100/3*3').toString()).toBe('99.99')
    // 除零必须给出明确文案，不静默兜底。
    expect(() => evaluateAmountExpression('9/0')).toThrow('除数不能为 0')
    expect(() => evaluateAmountExpression('9/0')).toThrow(RangeError)
  })

  it('四则结果进入分录仍为定点且配平（账芯口径不变）', () => {
    const postings = buildPostings(form({ amountExpression: '86.5*2' }), baseAccounts, 'CNY')
    expect(postings).toHaveLength(2)
    expect(postings[0].amount).toBe('173.00')
    expect(postings[1].amount).toBe('-173.00')
    expect(postingsBalanced(postings)).toBe(true)
  })

  it('非法表达式一律抛 RangeError，绝不静默按 0 处理', () => {
    const illegal = [
      '1e3',
      '1..2',
      '1.2.3',
      '1+',
      '+1',
      '-1',
      '1-',
      '',
      'abc',
      '1+*2', // 连续运算符
      '1//2',
      '1*', // 以运算符结尾
      '1/',
      ' 0.1 + 0.2 ', // 含空格：字符集校验拒绝
      '1--2',
    ]
    for (const expr of illegal) {
      expect(() => evaluateAmountExpression(expr), `表达式 ${expr} 应被拒绝`).toThrow(
        RangeError,
      )
    }
  })
})

describe('边界 B：三 Tab 分录符号与配平恒等式', () => {
  it('支出 / 收入 / 转账三条路径都生成两条且 Σpostings 恒为 0', () => {
    const cases: Array<RecordForm> = [
      form({ kind: 'expense' }),
      form({ kind: 'income', categoryAccountId: 3 }),
      form({
        kind: 'transfer',
        transferFromAccountId: 1,
        transferToAccountId: 5,
      }),
    ]
    for (const f of cases) {
      const postings = buildPostings(f, baseAccounts, 'CNY')
      expect(postings).toHaveLength(2)
      expect(postingsBalanced(postings)).toBe(true)
      // 独立复算：两条分录金额定点求和必须为 0。
      let sum = Money.zero()
      for (const p of postings) {
        sum = sum.plus(Money.from(p.amount))
      }
      expect(sum.isZero()).toBe(true)
      // 一正一负，方向由 kind 决定。
      const a = Money.from(postings[0].amount)
      const b = Money.from(postings[1].amount)
      expect(a.negated().toString()).toBe(b.toString())
    }
  })

  it('支出 Expenses 为正、资金账户为负；收入 Income 为负、资金账户为正', () => {
    const expense = buildPostings(form({ kind: 'expense' }), baseAccounts, 'CNY')
    expect(Money.from(expense[0].amount).isNegative()).toBe(false)
    expect(Money.from(expense[1].amount).isNegative()).toBe(true)

    const income = buildPostings(
      form({ kind: 'income', categoryAccountId: 3 }),
      baseAccounts,
      'CNY',
    )
    expect(Money.from(income[0].amount).isNegative()).toBe(true)
    expect(Money.from(income[1].amount).isNegative()).toBe(false)
  })

  it('postingsBalanced 能识别不配平的分录', () => {
    expect(
      postingsBalanced([
        { accountId: 1, accountName: 'A', commodity: 'CNY', amount: '10.00' },
        { accountId: 2, accountName: 'B', commodity: 'CNY', amount: '-9.99' },
      ]),
    ).toBe(false)
  })

  it('同账户转账拒绝', () => {
    expect(() =>
      buildPostings(
        form({ kind: 'transfer', transferFromAccountId: 1, transferToAccountId: 1 }),
        baseAccounts,
        'CNY',
      ),
    ).toThrow(RangeError)
  })

  it('跨币种拒绝：转账两端、分类与资金账户币种不一致都拒绝', () => {
    const mixed: SummaryAccount[] = [
      account(1, 'Assets', undefined, 'CNY'),
      account(5, 'Assets', undefined, 'USD'),
      account(2, 'Expenses', undefined, 'USD'),
    ]
    expect(() =>
      buildPostings(
        form({
          kind: 'transfer',
          transferFromAccountId: 1,
          transferToAccountId: 5,
        }),
        mixed,
        'CNY',
      ),
    ).toThrow(RangeError)
    expect(() =>
      buildPostings(
        form({ kind: 'expense', categoryAccountId: 2, fundAccountId: 1 }),
        mixed,
        'CNY',
      ),
    ).toThrow(RangeError)
  })

  it('零金额 / 缺账户 / 账户不在账本内一律拒绝', () => {
    expect(() => buildPostings(form({ amountExpression: '0' }), baseAccounts, 'CNY')).toThrow(
      RangeError,
    )
    expect(() =>
      buildPostings(form({ amountExpression: '0.001' }), baseAccounts, 'CNY'),
    ).toThrow(RangeError)
    expect(() => buildPostings(form({ fundAccountId: null }), baseAccounts, 'CNY')).toThrow(
      RangeError,
    )
    expect(() => buildPostings(form({ categoryAccountId: 999 }), baseAccounts, 'CNY')).toThrow(
      RangeError,
    )
  })
})

describe('边界 C：computeBalanceSummary 严格 ΣAssets + ΣLiabilities（AC-12）', () => {
  it('负债与净资产为负时保留负号，绝不 abs', () => {
    const summary = computeBalanceSummary(baseAccounts, 'CNY')
    // 12000.00 + (-38.50) = 11961.50；Liabilities = -2340.50
    expect(summary.assetTotal).toBe('11961.50')
    expect(summary.liabilityTotal).toBe('-2340.50')
    expect(summary.netWorthTotal).toBe('9621.00')
    expect(summary.liabilityTotal.charAt(0)).toBe('-')

    const negative = computeBalanceSummary(
      [
        account(1, 'Assets', { CNY: '100.00' }),
        account(2, 'Liabilities', { CNY: '-500.00' }),
      ],
      'CNY',
    )
    expect(negative.netWorthTotal).toBe('-400.00')
    expect(negative.netWorthTotal.charAt(0)).toBe('-')
    expect(negative.liabilityTotal).toBe('-500.00')
  })

  it('对每个币种独立满足 net === assets + liabilities 恒等式，且不含 Expenses/Income', () => {
    const accounts: SummaryAccount[] = [
      account(1, 'Assets', { CNY: '0.10', USD: '1.00', JPY: '-30.00' }),
      account(2, 'Assets', { CNY: '0.20', USD: '2.50' }),
      account(3, 'Liabilities', { CNY: '-0.05', USD: '-0.25' }),
      account(4, 'Liabilities', { CNY: '-1000.00', JPY: '5.00' }),
      account(5, 'Expenses', { CNY: '999.00', USD: '888.00' }),
      account(6, 'Income', { CNY: '-999.00', USD: '-888.00' }),
      account(7, 'Equity', { CNY: '777.00' }),
    ]
    const summary = computeBalanceSummary(accounts, 'CNY')

    // 0.1 + 0.2 无尾差
    expect(summary.assets.CNY).toBe('0.30')
    expect(summary.liabilities.CNY).toBe('-1000.05')
    expect(summary.netWorth.CNY).toBe('-999.75')

    const codes = new Set<string>([
      ...Object.keys(summary.assets),
      ...Object.keys(summary.liabilities),
      ...Object.keys(summary.netWorth),
    ])
    for (const code of codes) {
      const a = Money.from(summary.assets[code] === undefined ? '0' : summary.assets[code])
      const l = Money.from(
        summary.liabilities[code] === undefined ? '0' : summary.liabilities[code],
      )
      const expected = a.plus(l).toString()
      expect(
        summary.netWorth[code],
        `币种 ${code} 的净资产不等于 ΣAssets+ΣLiabilities`,
      ).toBe(expected)
    }
    // Expenses / Income / Equity 的余额不得混进任何汇总桶。
    expect(summary.assets.USD).toBe('3.50')
    expect(summary.liabilities.USD).toBe('-0.25')
  })

  it('空币种回退 CNY；默认币种无数据时回退首个有数据的币种', () => {
    const cnyOnly = computeBalanceSummary([account(1, 'Assets', { CNY: '12.34' })], '')
    expect(cnyOnly.commodity).toBe('CNY')
    expect(cnyOnly.netWorthTotal).toBe('12.34')

    const usdOnly = computeBalanceSummary([account(1, 'Assets', { USD: '9.87' })], '')
    expect(usdOnly.commodity).toBe('USD')
    expect(usdOnly.netWorthTotal).toBe('9.87')

    const empty = computeBalanceSummary([], '')
    expect(empty.commodity).toBe('CNY')
    expect(empty.netWorthTotal).toBe('0.00')
  })

  it('allowFallback: false —— 用户选定的币种无数据时给 0.00，不回退（明细仍完整）', () => {
    const accounts = [account(1, 'Assets', { CNY: '100.00' })]
    const summary = computeBalanceSummary(accounts, 'USD', { allowFallback: false })
    // 口径不切换：标题说 USD，数字就必须是 USD 的
    expect(summary.commodity).toBe('USD')
    expect(summary.assetTotal).toBe('0.00')
    expect(summary.netWorthTotal).toBe('0.00')
    // 但**明细不能被抹掉**：CNY 的真实余额仍在
    expect(summary.assets.CNY).toBe('100.00')
    expect(summary.netWorth.CNY).toBe('100.00')
  })

  it('不传 opts 时保持旧行为：默认币种无数据 → 回退首个有数据的币种', () => {
    const accounts = [account(1, 'Assets', { CNY: '100.00' })]
    expect(computeBalanceSummary(accounts, 'USD').commodity).toBe('CNY')
    expect(computeBalanceSummary(accounts, 'USD', { allowFallback: true }).commodity).toBe('CNY')
    expect(computeBalanceSummary(accounts, 'USD').assetTotal).toBe('100.00')
  })

  it('allowFallback: false 且该币种有数据时，与默认行为结果一致', () => {
    const accounts = [
      account(1, 'Assets', { CNY: '100.00' }),
      account(2, 'Liabilities', { CNY: '-30.00' }),
    ]
    const strict = computeBalanceSummary(accounts, 'CNY', { allowFallback: false })
    const legacy = computeBalanceSummary(accounts, 'CNY')
    expect(strict).toEqual(legacy)
  })

  it('非法余额字符串按 0 容错，不抛错、不污染其它币种', () => {
    const summary = computeBalanceSummary(
      [
        account(1, 'Assets', { CNY: 'oops', USD: '5.00' }),
        account(2, 'Liabilities', { CNY: '1e5' }),
      ],
      'CNY',
    )
    expect(summary.assetTotal).toBe('0.00')
    expect(summary.liabilityTotal).toBe('0.00')
    expect(summary.netWorth.USD).toBe('5.00')
  })
})
})
