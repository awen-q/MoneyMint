/**
 * 时间表达式解析回归（nlq T01）
 *
 * 覆盖：定稿词表全量、半开区间端点、跨月 / 跨年平移、月末日号夹取、
 * 「11月」目标月取年规则与 1 月问 12 月的中置信降档、多表达式并序扫描。
 */
import { describe, expect, it } from 'vitest'

import {
  dayDiff,
  daysInMonth,
  monthRange,
  monthsWithin,
  parseTimeExpr,
  parseTimeExprs,
  rhythmWindow,
  shiftMonths,
  toDayKey,
  yearRange,
} from './time'

describe('toDayKey / dayDiff / daysInMonth', () => {
  it('toDayKey 输出本地日期零填充串', () => {
    expect(toDayKey(new Date(2025, 10, 5))).toBe('2025-11-05')
    expect(toDayKey(new Date(2025, 0, 13))).toBe('2025-01-13')
  })

  it('dayDiff 跨月跨年按整天计', () => {
    expect(dayDiff('2025-10-31', '2025-11-02')).toBe(2)
    expect(dayDiff('2024-12-31', '2025-01-01')).toBe(1)
    expect(dayDiff('2025-01-01', '2025-01-01')).toBe(0)
    expect(dayDiff('2025-02-31', '2025-03-01')).toBeNull()
  })

  it('daysInMonth 处理闰年', () => {
    expect(daysInMonth(2024, 2)).toBe(29)
    expect(daysInMonth(2025, 2)).toBe(28)
    expect(daysInMonth(2025, 12)).toBe(31)
  })
})

describe('shiftMonths', () => {
  it('普通平移保日号', () => {
    expect(shiftMonths('2025-06-15', -3)).toBe('2025-03-15')
    expect(shiftMonths('2025-06-15', -6)).toBe('2024-12-15')
  })

  it('月末日号夹取（5-31 → 2-28，不滚月）', () => {
    expect(shiftMonths('2025-05-31', -3)).toBe('2025-02-28')
    expect(shiftMonths('2024-03-31', -1)).toBe('2024-02-29')
  })

  it('非法输入返回 null', () => {
    expect(shiftMonths('2025-13-01', 1)).toBeNull()
  })
})

describe('monthRange / yearRange（半开区间）', () => {
  it('月区间 to 为次月 1 日', () => {
    expect(monthRange(2025, 11)).toEqual({ from: '2025-11-01', to: '2025-12-01' })
  })

  it('12 月区间 to 为次年 1 月 1 日（跨年）', () => {
    expect(monthRange(2025, 12)).toEqual({ from: '2025-12-01', to: '2026-01-01' })
  })

  it('年区间为整年半开', () => {
    expect(yearRange(2025)).toEqual({ from: '2025-01-01', to: '2026-01-01' })
  })
})

describe('monthsWithin', () => {
  it('覆盖跨月区间（to 不含当月）', () => {
    expect(monthsWithin('2025-09-15', '2025-12-01')).toEqual([
      '2025-09',
      '2025-10',
      '2025-11',
    ])
  })

  it('同月区间只含一个月', () => {
    expect(monthsWithin('2025-11-01', '2025-12-01')).toEqual(['2025-11'])
  })
})

describe('rhythmWindow', () => {
  it('25~31 号在窗口内，窗口键 = 当月', () => {
    const w = rhythmWindow(new Date(2025, 10, 26))
    expect(w.inWindow).toBe(true)
    expect(w.windowKey).toBe('2025-11')
  })

  it('1~3 号在窗口内，窗口键 = 上个月', () => {
    const w = rhythmWindow(new Date(2025, 11, 2))
    expect(w.inWindow).toBe(true)
    expect(w.windowKey).toBe('2025-11')
  })

  it('4~24 号不在窗口内', () => {
    expect(rhythmWindow(new Date(2025, 10, 15)).inWindow).toBe(false)
    expect(rhythmWindow(new Date(2025, 10, 4)).inWindow).toBe(false)
    expect(rhythmWindow(new Date(2025, 10, 24)).inWindow).toBe(false)
    expect(rhythmWindow(new Date(2025, 10, 25)).inWindow).toBe(true)
  })
})

describe('parseTimeExpr（单表达式）', () => {
  const now = new Date(2025, 5, 15) // 2025-06-15

  it('「这个月」→ 当月半开区间', () => {
    const parsed = parseTimeExpr('这个月钱花哪儿了', now)
    expect(parsed).not.toBeNull()
    expect(parsed?.range).toEqual({ from: '2025-06-01', to: '2025-07-01' })
    expect(parsed?.confidence).toBe(0.95)
    expect(parsed?.explicit).toBe(true)
  })

  it('「本月」同义', () => {
    expect(parseTimeExpr('本月花了多少', now)?.range.from).toBe('2025-06-01')
  })

  it('「上个月」→ 前一自然月', () => {
    expect(parseTimeExpr('上个月花了多少', now)?.range).toEqual({
      from: '2025-05-01',
      to: '2025-06-01',
    })
  })

  it('「今年」→ 整年区间', () => {
    expect(parseTimeExpr('今年花了多少', now)?.range).toEqual({
      from: '2025-01-01',
      to: '2026-01-01',
    })
  })

  it('「去年」→ 上一年区间', () => {
    expect(parseTimeExpr('去年支出', now)?.range).toEqual({
      from: '2024-01-01',
      to: '2025-01-01',
    })
  })

  it('「最近三个月」→ 前两月初到次月初', () => {
    expect(parseTimeExpr('最近三个月支出趋势', now)?.range).toEqual({
      from: '2025-04-01',
      to: '2025-07-01',
    })
  })

  it('「近3个月」同义', () => {
    expect(parseTimeExpr('近3个月花了多少', now)?.range.from).toBe('2025-04-01')
  })

  it('「2024年3月」→ 显式年月高置信', () => {
    const parsed = parseTimeExpr('2024年3月花了多少', now)
    expect(parsed?.range).toEqual({ from: '2024-03-01', to: '2024-04-01' })
    expect(parsed?.label).toBe('2024年3月')
    expect(parsed?.confidence).toBe(0.95)
  })

  it('「2024年」→ 整年区间', () => {
    expect(parseTimeExpr('2024年支出', now)?.range).toEqual({
      from: '2024-01-01',
      to: '2025-01-01',
    })
  })

  it('「11月」目标月 > 当前月 → 取去年，仍高置信（6 月问 11 月）', () => {
    const parsed = parseTimeExpr('11月花了多少', now)
    expect(parsed?.range).toEqual({ from: '2024-11-01', to: '2024-12-01' })
    expect(parsed?.confidence).toBe(0.9)
  })

  it('「11月」目标月 ≤ 当前月 → 取今年（12 月问 11 月）', () => {
    const parsed = parseTimeExpr('11月花了多少', new Date(2025, 11, 1))
    expect(parsed?.range).toEqual({ from: '2025-11-01', to: '2025-12-01' })
    expect(parsed?.confidence).toBe(0.95)
  })

  it('跨年边界：1 月问 12 月 → 去年 12 月，中置信 0.7', () => {
    const parsed = parseTimeExpr('12月花了多少', new Date(2026, 0, 5))
    expect(parsed?.range).toEqual({ from: '2025-12-01', to: '2026-01-01' })
    expect(parsed?.confidence).toBe(0.7)
  })

  it('「最近三个月」标签不含「0月」：2026-12 锚点 → 2026年10月至2026年12月', () => {
    const parsed = parseTimeExpr('最近三个月的支出趋势', new Date(2026, 11, 11))
    expect(parsed?.label).toBe('最近三个月（2026年10月至2026年12月）')
    expect(parsed?.label ?? '').not.toContain('年0月')
  })

  it('1 月锚点跨年：2027-01-15 → 2026年11月至2027年1月', () => {
    const parsed = parseTimeExpr('最近三个月', new Date(2027, 0, 15))
    expect(parsed?.label).toBe('最近三个月（2026年11月至2027年1月）')
    expect(parsed?.range).toEqual({ from: '2026-11-01', to: '2027-02-01' })
  })

  it('无时间词返回 null', () => {
    expect(parseTimeExpr('帮个忙', now)).toBeNull()
  })

  it('非法月份（13 月）不产生解析结果', () => {
    expect(parseTimeExpr('13月花了多少', now)).toBeNull()
  })

  it('「2024年13月」年分支月越界 → 不解析（不部分命中）', () => {
    expect(parseTimeExpr('2024年13月花了多少', now)).toBeNull()
  })
})

describe('parseTimeExprs（多表达式扫描）', () => {
  const now = new Date(2025, 5, 15)

  it('对比句识别两个时间词，按出现序排列', () => {
    const list = parseTimeExprs('这个月和上个月比花得多吗', now)
    expect(list).toHaveLength(2)
    expect(list[0]?.label).toContain('这个月')
    expect(list[1]?.label).toContain('上个月')
  })

  it('「2024年12月」不被拆成两条', () => {
    const list = parseTimeExprs('2024年12月花了多少', now)
    expect(list).toHaveLength(1)
    expect(list[0]?.label).toBe('2024年12月')
  })

  it('同词重复出现各自产出', () => {
    const list = parseTimeExprs('11月和11月对比', now)
    expect(list).toHaveLength(2)
  })
})
