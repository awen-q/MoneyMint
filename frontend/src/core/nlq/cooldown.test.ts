/**
 * 划掉冷却阶梯回归（nlq T02）
 *
 * 覆盖：1 次 → 3 天全拦；2 次 → 7 天仅行为型；5 次 → 14 天静默 + 设置提示；
 * 常提醒档减半向上取整（3→2、7→4、14→7）；有效查询清零；窗口过期回落。
 */
import { describe, expect, it } from 'vitest'

import { cooldownStatus, recordDismiss, recordValidQuery } from './cooldown'
import { defaultPrefState } from './types'

describe('recordDismiss / recordValidQuery', () => {
  it('划掉一次：计数 +1 且记录日期', () => {
    const next = recordDismiss({ dismissCount: 0, lastDismissAt: null, lastValidQueryAt: null }, '2025-11-26')
    expect(next.dismissCount).toBe(1)
    expect(next.lastDismissAt).toBe('2025-11-26')
  })

  it('连续划掉两次：计数累加，日期取最新一次', () => {
    let next = recordDismiss({ dismissCount: 0, lastDismissAt: null, lastValidQueryAt: null }, '2025-11-26')
    next = recordDismiss(next, '2025-11-27')
    expect(next.dismissCount).toBe(2)
    expect(next.lastDismissAt).toBe('2025-11-27')
  })

  it('有效查询清零（lastDismissAt 观测保留）', () => {
    let next = recordDismiss({ dismissCount: 0, lastDismissAt: null, lastValidQueryAt: null }, '2025-11-26')
    next = recordDismiss(next, '2025-11-27')
    next = recordValidQuery(next, '2025-11-28')
    expect(next.dismissCount).toBe(0)
    expect(next.lastValidQueryAt).toBe('2025-11-28')
  })

  it('清零后再划掉从 1 重新爬阶梯', () => {
    let next = recordDismiss({ dismissCount: 0, lastDismissAt: null, lastValidQueryAt: null }, '2025-11-26')
    next = recordValidQuery(next, '2025-11-27')
    next = recordDismiss(next, '2025-12-01')
    const status = cooldownStatus(next, '2025-12-01', 'quiet')
    expect(status.level).toBe('full')
    expect(status.silentUntil).toBe('2025-12-04')
  })
})

describe('冷却阶梯（quiet：3 / 7 / 14 天）', () => {
  const base = { lastValidQueryAt: null }

  it('划掉 1 次 → 3 天内全类型静默（full）', () => {
    const record = { ...base, dismissCount: 1, lastDismissAt: '2025-11-26' }
    expect(cooldownStatus(record, '2025-11-27', 'quiet')).toEqual({
      level: 'full',
      silentUntil: '2025-11-29',
      showOffHint: false,
    })
  })

  it('划掉 1 次满 3 天后过期 → none', () => {
    const record = { ...base, dismissCount: 1, lastDismissAt: '2025-11-26' }
    expect(cooldownStatus(record, '2025-11-29', 'quiet').level).toBe('none')
  })

  it('连续划掉 2 次 → 7 天内仅行为型可出（behaviorOnly）', () => {
    const record = { ...base, dismissCount: 2, lastDismissAt: '2025-11-26' }
    const status = cooldownStatus(record, '2025-11-27', 'quiet')
    expect(status.level).toBe('behaviorOnly')
    expect(status.silentUntil).toBeNull()
  })

  it('behaviorOnly 满 7 天后过期 → none', () => {
    const record = { ...base, dismissCount: 2, lastDismissAt: '2025-11-26' }
    expect(cooldownStatus(record, '2025-12-03', 'quiet').level).toBe('none')
  })

  it('累计划掉 5 次 → 14 天完全静默 + showOffHint', () => {
    const record = { ...base, dismissCount: 5, lastDismissAt: '2025-11-26' }
    const status = cooldownStatus(record, '2025-11-27', 'quiet')
    expect(status.level).toBe('full')
    expect(status.silentUntil).toBe('2025-12-10')
    expect(status.showOffHint).toBe(true)
  })

  it('累计划掉 6 次（清零前继续划）→ 仍是 14 天静默', () => {
    const record = { ...base, dismissCount: 6, lastDismissAt: '2025-11-26' }
    expect(cooldownStatus(record, '2025-11-27', 'quiet').level).toBe('full')
  })

  it('14 天静默过期 → none 但 showOffHint 一并消失', () => {
    const record = { ...base, dismissCount: 5, lastDismissAt: '2025-11-26' }
    expect(cooldownStatus(record, '2025-12-10', 'quiet').showOffHint).toBe(false)
  })

  it('计数为 0 → 恒 none', () => {
    const record = { ...base, dismissCount: 0, lastDismissAt: null }
    expect(cooldownStatus(record, '2025-11-26', 'quiet')).toEqual({
      level: 'none',
      silentUntil: null,
      showOffHint: false,
    })
  })
})

describe('档位差异（normal 减半向上取整）', () => {
  const base = { lastValidQueryAt: null }

  it('normal 划掉 1 次 → 2 天（3/2 向上取整）', () => {
    const record = { ...base, dismissCount: 1, lastDismissAt: '2025-11-26' }
    expect(cooldownStatus(record, '2025-11-27', 'normal').silentUntil).toBe('2025-11-28')
    expect(cooldownStatus(record, '2025-11-28', 'normal').level).toBe('none')
  })

  it('normal 划掉 2 次 → 4 天 behaviorOnly', () => {
    const record = { ...base, dismissCount: 2, lastDismissAt: '2025-11-26' }
    expect(cooldownStatus(record, '2025-11-29', 'normal').level).toBe('behaviorOnly')
    expect(cooldownStatus(record, '2025-11-30', 'normal').level).toBe('none')
  })

  it('normal 累计 5 次 → 7 天静默', () => {
    const record = { ...base, dismissCount: 5, lastDismissAt: '2025-11-26' }
    expect(cooldownStatus(record, '2025-11-27', 'normal').silentUntil).toBe('2025-12-03')
  })

  it('always 不豁免：沿用 quiet 的 3/7/14 全长', () => {
    const one = { ...base, dismissCount: 1, lastDismissAt: '2025-11-26' }
    const five = { ...base, dismissCount: 5, lastDismissAt: '2025-11-26' }
    expect(cooldownStatus(one, '2025-11-27', 'always').silentUntil).toBe('2025-11-29')
    expect(cooldownStatus(five, '2025-11-27', 'always').silentUntil).toBe('2025-12-10')
  })
})

describe('默认状态无冷却', () => {
  it('defaultPrefState → cooldownStatus none', () => {
    const state = defaultPrefState()
    expect(cooldownStatus(state, '2025-11-26', 'quiet').level).toBe('none')
  })
})
