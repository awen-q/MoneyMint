/**
 * 解析器回归集（nlq T01，≥30 条含负例）
 *
 * 定稿要求：负例「帮我记一笔午餐」「删除11月的交易」「谁借了我钱」→
 * tier=none 且 query=null；别名未命中不猜、降级；未识别片段上报不静默。
 */
import { describe, expect, it } from 'vitest'

import { parse } from './parser'
import { SUGGESTED_QUERIES } from './lexicon'
import type { ParseResult } from './types'

/** 固定「今天」：2025-06-15。 */
const NOW = new Date(2025, 5, 15)

function parseOf(text: string, now: Date = NOW): ParseResult {
  return parse(text, now)
}

describe('意图识别（正向）', () => {
  it('01 「这个月钱花哪儿了？」→ 构成 + 当月，high', () => {
    const r = parseOf('这个月钱花哪儿了？')
    expect(r.tier).toBe('high')
    expect(r.query?.intent).toBe('expense_breakdown')
    expect(r.query?.range).toEqual({ from: '2025-06-01', to: '2025-07-01' })
    expect(r.query?.categoryPrefix).toBeNull()
  })

  it('02 「本月花了多少」→ 总额 high', () => {
    const r = parseOf('本月花了多少')
    expect(r.tier).toBe('high')
    expect(r.query?.intent).toBe('expense_total')
  })

  it('03 「上个月花了多少？」→ 总额 + 上月', () => {
    const r = parseOf('上个月花了多少？')
    expect(r.query?.range).toEqual({ from: '2025-05-01', to: '2025-06-01' })
    expect(r.tier).toBe('high')
  })

  it('04 「上月支出多少」→ 总额', () => {
    expect(parseOf('上月支出多少').query?.intent).toBe('expense_total')
  })

  it('05 「11月花了多少」（6 月问）→ 去年 11 月，high', () => {
    const r = parseOf('11月花了多少')
    expect(r.tier).toBe('high')
    expect(r.query?.range).toEqual({ from: '2024-11-01', to: '2024-12-01' })
  })

  it('06 「11月花了多少」（11 月问）→ 今年 11 月', () => {
    const r = parseOf('11月花了多少', new Date(2025, 10, 20))
    expect(r.query?.range).toEqual({ from: '2025-11-01', to: '2025-12-01' })
    expect(r.tier).toBe('high')
  })

  it('07 跨年边界：1 月问「12月花了多少」→ mid 0.7 + 去年 12 月', () => {
    const r = parseOf('12月花了多少', new Date(2026, 0, 5))
    expect(r.tier).toBe('mid')
    expect(r.confidence).toBe(0.7)
    expect(r.query?.range).toEqual({ from: '2025-12-01', to: '2026-01-01' })
    expect(r.explanation).toContain('2025年12月')
  })

  it('08 「2024年3月花了多少」→ 显式年月 high', () => {
    const r = parseOf('2024年3月花了多少')
    expect(r.tier).toBe('high')
    expect(r.query?.range).toEqual({ from: '2024-03-01', to: '2024-04-01' })
  })

  it('09 「今年总支出」→ 年区间 high', () => {
    const r = parseOf('今年总支出')
    expect(r.tier).toBe('high')
    expect(r.query?.range).toEqual({ from: '2025-01-01', to: '2026-01-01' })
  })

  it('10 「去年支出构成」→ 构成 + 去年', () => {
    const r = parseOf('去年支出构成')
    expect(r.query?.intent).toBe('expense_breakdown')
    expect(r.query?.range.from).toBe('2024-01-01')
  })

  it('11 「最近三个月支出趋势」→ 趋势 high', () => {
    const r = parseOf('最近三个月支出趋势')
    expect(r.tier).toBe('high')
    expect(r.query?.intent).toBe('expense_trend')
    expect(r.query?.range).toEqual({ from: '2025-04-01', to: '2025-07-01' })
  })

  it('12 「近3个月花了多少」→ 总额', () => {
    expect(parseOf('近3个月花了多少').query?.intent).toBe('expense_total')
  })

  it('13 「这个月和上个月比花得多吗」→ 对比，并集两月', () => {
    const r = parseOf('这个月和上个月比花得多吗')
    expect(r.query?.intent).toBe('expense_compare')
    expect(r.query?.range).toEqual({ from: '2025-05-01', to: '2025-07-01' })
    expect(r.tier).toBe('high')
  })

  it('14 「11月和12月对比」（6 月问）→ 对比并集（去年 11~12 月）', () => {
    const r = parseOf('11月和12月对比')
    expect(r.query?.intent).toBe('expense_compare')
    expect(r.query?.range).toEqual({ from: '2024-11-01', to: '2025-01-01' })
  })

  it('15 单时间对比句「和上个月比呢？」→ 补隐含下月，mid', () => {
    const r = parseOf('和上个月比呢？')
    expect(r.query?.intent).toBe('expense_compare')
    expect(r.query?.range).toEqual({ from: '2025-05-01', to: '2025-07-01' })
    expect(r.tier).toBe('mid')
  })

  it('16 「这个月花了多少钱？」→ 总额（多少钱 关键词）', () => {
    expect(parseOf('这个月花了多少钱？').query?.intent).toBe('expense_total')
  })

  it('17 「这个月钱都花在哪了」→ 构成（花在哪）', () => {
    expect(parseOf('这个月钱都花在哪了').query?.intent).toBe('expense_breakdown')
  })

  it('18 「这个月的支出结构」→ 构成（结构）', () => {
    expect(parseOf('这个月的支出结构').query?.intent).toBe('expense_breakdown')
  })

  it('19 「这个月支出大头在哪」→ 构成（大头）', () => {
    expect(parseOf('这个月支出大头在哪').query?.intent).toBe('expense_breakdown')
  })
})

describe('无显式时间 → 兜底当月 + mid 确认', () => {
  it('20 「支出构成」无时间 → mid 0.75，range = 当月', () => {
    const r = parseOf('支出构成')
    expect(r.tier).toBe('mid')
    expect(r.confidence).toBe(0.75)
    expect(r.query?.range).toEqual({ from: '2025-06-01', to: '2025-07-01' })
    expect(r.explanation).toContain('这个月')
  })

  it('21 「花了多少」无时间 → mid', () => {
    expect(parseOf('花了多少').tier).toBe('mid')
  })

  it('22 「花了多少」确认条 explanation 含兜底月份', () => {
    expect(parseOf('花了多少').explanation).toContain('2025年6月')
  })
})

describe('分类槽位', () => {
  it('23 「这个月餐饮花了多少」→ 食品饮料，cap mid 0.8', () => {
    const r = parseOf('这个月餐饮花了多少')
    expect(r.query?.categoryPrefix).toBe('Expenses:食品饮料')
    expect(r.query?.categoryLabel).toBe('餐饮')
    expect(r.tier).toBe('mid')
    expect(r.confidence).toBe(0.8)
    expect(r.explanation).toContain('餐饮')
  })

  it('24 「上个月交通花了多少」→ 交通前缀', () => {
    const r = parseOf('上个月交通花了多少')
    expect(r.query?.categoryPrefix).toBe('Expenses:交通')
    expect(r.tier).toBe('mid')
  })

  it('25 「这个月吃饭花了多少」→ 吃饭别名命中', () => {
    expect(parseOf('这个月吃饭花了多少').query?.categoryPrefix).toBe('Expenses:食品饮料')
  })

  it('26 「这个月打车花了多少」→ 打车别名命中', () => {
    expect(parseOf('这个月打车花了多少').query?.categoryPrefix).toBe('Expenses:交通')
  })

  it('27 长别名优先：「点外卖」不被「外卖」抢先（词形等价，均命中食品饮料）', () => {
    expect(parseOf('这个月点外卖花了多少').query?.categoryPrefix).toBe('Expenses:食品饮料')
  })

  it('28 别名 + 构成：「这个月餐饮都花在哪」→ 构成 + 分类', () => {
    const r = parseOf('这个月餐饮都花在哪')
    expect(r.query?.intent).toBe('expense_breakdown')
    expect(r.query?.categoryPrefix).toBe('Expenses:食品饮料')
  })
})

describe('修饰词不误判为未知分类（Bug 回归：主要/大概/差不多…）', () => {
  /** 2026-12-11 实机锚点：问「11 月」→ 2026 年 11 月。 */
  const NOW_DEC = new Date(2026, 11, 11)

  for (const word of ['主要', '大概', '大约', '差不多', '一般', '平时', '分别']) {
    it(`「11 月的钱${word}花在哪儿了？」→ high / breakdown / unmatched 为空`, () => {
      const r = parse(`11 月的钱${word}花在哪儿了？`, NOW_DEC)
      expect(r.tier).toBe('high')
      expect(r.confidence).toBeGreaterThanOrEqual(0.9)
      expect(r.query?.intent).toBe('expense_breakdown')
      expect(r.query?.range).toEqual({ from: '2026-11-01', to: '2026-12-01' })
      expect(r.unmatched).toHaveLength(0)
    })
  }

  it('「这个月主要花在哪儿了」→ 同样 high', () => {
    const r = parse('这个月主要花在哪儿了', NOW_DEC)
    expect(r.tier).toBe('high')
    expect(r.query?.range).toEqual({ from: '2026-12-01', to: '2027-01-01' })
    expect(r.unmatched).toHaveLength(0)
  })

  it('修饰词不误伤分类槽位：「这个月餐饮花了多少」仍是分类 mid', () => {
    const r = parse('这个月餐饮花了多少', NOW_DEC)
    expect(r.query?.categoryPrefix).toBe('Expenses:食品饮料')
    expect(r.tier).toBe('mid')
  })
})

describe('未识别片段（不猜、降级、上报）', () => {
  it('29 「这个月买房花了多少」→ 词典未收录，low + unmatched=[买房]', () => {
    const r = parseOf('这个月买房花了多少')
    expect(r.tier).toBe('low')
    expect(r.query).toBeNull()
    expect(r.unmatched).toContain('买房')
  })

  it('30 「这个月保险花了多少」→ unknown 词表命中，low', () => {
    const r = parseOf('这个月保险花了多少')
    expect(r.tier).toBe('low')
    expect(r.unmatched).toContain('保险')
  })

  it('31 「宠物的支出」→ 通用名词形态降级，low', () => {
    const r = parseOf('宠物的支出')
    expect(r.tier).toBe('low')
    expect(r.unmatched).toContain('宠物')
  })

  it('32 low 档 query=null 且附推荐问法', () => {
    const r = parseOf('宠物花了多少')
    expect(r.query).toBeNull()
    expect(r.suggestions).toEqual(SUGGESTED_QUERIES.slice())
  })
})

describe('负例（定稿回归集）', () => {
  it('33 「帮我记一笔午餐」→ none 且 query=null', () => {
    const r = parseOf('帮我记一笔午餐')
    expect(r.tier).toBe('none')
    expect(r.query).toBeNull()
    expect(r.confidence).toBe(0)
  })

  it('34 「删除11月的交易」→ none（有时间词但无意图）', () => {
    const r = parseOf('删除11月的交易')
    expect(r.tier).toBe('none')
    expect(r.query).toBeNull()
  })

  it('35 「谁借了我钱」→ none', () => {
    const r = parseOf('谁借了我钱')
    expect(r.tier).toBe('none')
    expect(r.query).toBeNull()
  })

  it('36 空串 → none', () => {
    expect(parseOf('').tier).toBe('none')
  })

  it('37 纯英文 → none', () => {
    expect(parseOf('how much did I spend').tier).toBe('none')
  })

  it('38 「12月」单独出现（无意图）→ none', () => {
    expect(parseOf('12月').tier).toBe('none')
  })
})

describe('确认条文案与建议', () => {
  it('39 mid 档 explanation 形如「…的总支出」', () => {
    const r = parseOf('上个月花了多少？')
    expect(r.explanation).toBe('上个月（2025年5月）的总支出')
  })

  it('40 high 档也产出 explanation（供测试 / 未来直跳前预览）', () => {
    expect(parseOf('这个月钱花哪儿了？').explanation).toContain('支出构成')
  })

  it('41 趋势 explanation 不承诺趋势（P0 只出分类排行 + 能力边界）', () => {
    const text = parseOf('最近三个月支出趋势').explanation
    expect(text).toContain('支出分类排行')
    expect(text).toContain('P0 不支持跨月趋势')
    expect(text).not.toContain('趋势图')
  })

  it('42 对比 explanation 不承诺对比（P0 只出分类排行 + 能力边界）', () => {
    const text = parseOf('这个月和上个月比花得多吗').explanation
    expect(text).toContain('支出分类排行')
    expect(text).toContain('P0 不支持跨月对比')
    expect(text).not.toContain('对比结果')
  })

  it('43 none 档 suggestions 为定稿四条', () => {
    expect(parseOf('随便说说').suggestions).toHaveLength(4)
  })

  it('44 「今年总共花了多少？」→ 意图词「总共」不误判为未识别分类（high）', () => {
    const r = parseOf('今年总共花了多少？')
    expect(r.tier).toBe('high')
    expect(r.query?.intent).toBe('expense_total')
    expect(r.unmatched).toHaveLength(0)
  })

  it('45 「一共花了多少」→ 同样不误判', () => {
    const r = parseOf('一共花了多少')
    expect(r.unmatched).toHaveLength(0)
    expect(r.query?.intent).toBe('expense_total')
  })
})
