/**
 * 查询编译回归（nlq T01）
 *
 * 合法槽位 → /stats 结构化参数；非法槽位（脏日期 / 空区间）→ 显式 error，
 * 绝不让脏 from/to 静默漏到路由上。
 */
import { describe, expect, it } from 'vitest'

import { compile, NL_DEFAULT_TOP } from './compile'
import type { NlQuery } from './types'

function queryOf(overrides: Partial<NlQuery> = {}): NlQuery {
  return {
    intent: 'expense_total',
    range: { from: '2025-11-01', to: '2025-12-01' },
    rangeLabel: '2025年11月',
    categoryPrefix: null,
    categoryLabel: null,
    ...overrides,
  }
}

describe('compile（合法槽位）', () => {
  it('基础查询产出 from/to 结构化参数', () => {
    const result = compile(queryOf(), 'CNY')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.apiParams).toEqual({ from: '2025-11-01', to: '2025-12-01' })
    expect(result.viewConfig.scope).toBe('all')
    expect(result.viewConfig.level).toBe('category')
    expect(result.viewConfig.top).toBe(NL_DEFAULT_TOP)
    expect(result.viewConfig.currency).toBe('CNY')
    expect(result.viewConfig.categoryPrefix).toBeNull()
  })

  it('分类槽位透传到 viewConfig.categoryPrefix', () => {
    const result = compile(queryOf({ categoryPrefix: 'Expenses:食品饮料', categoryLabel: '食品饮料' }), null)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.viewConfig.categoryPrefix).toBe('Expenses:食品饮料')
    expect(result.viewConfig.currency).toBeNull()
  })

  it('跨年区间（对比并集）原样编译', () => {
    const result = compile(queryOf({ range: { from: '2024-11-01', to: '2025-01-01' } }), 'CNY')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.apiParams.from).toBe('2024-11-01')
    expect(result.apiParams.to).toBe('2025-01-01')
  })
})

describe('compile（非法槽位显式报错）', () => {
  it('脏日期格式报错', () => {
    const result = compile(queryOf({ range: { from: '2025-11', to: '2025-12-01' } }), 'CNY')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('非法')
  })

  it('空区间（from ≥ to）报错', () => {
    const result = compile(queryOf({ range: { from: '2025-12-01', to: '2025-12-01' } }), 'CNY')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('为空')
  })

  it('from 晚于 to 报错', () => {
    const result = compile(queryOf({ range: { from: '2025-12-01', to: '2025-11-01' } }), 'CNY')
    expect(result.ok).toBe(false)
  })
})
