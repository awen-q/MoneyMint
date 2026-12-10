/**
 * 触发引擎回归（nlq T02）
 *
 * 覆盖：优先级矩阵（behavior > rhythm > return）、一次会话一张、行为型抢占
 * 条件、节律窗口与档位上限、回访间隔与每日上限、样本 <5 不触发、档位 off、
 * 冷却档 interaction、P90 取位。
 */
import { describe, expect, it } from 'vitest'

import { evaluateTrigger, percentile90 } from './trigger'
import { defaultPrefState, type BehaviorFacts, type CooldownStatus, type TriggerContext } from './types'

/** 基础上下文：quiet 档、无冷却、无会话卡。 */
function ctxOf(overrides: Partial<TriggerContext> = {}): TriggerContext {
  return {
    now: new Date(2025, 10, 26),
    tier: 'quiet',
    sessionCardShown: false,
    currentCardType: null,
    currentPanel: 'hidden',
    behavior: null,
    rhythm: null,
    returnFacts: null,
    shownToday: { rhythm: false, return: false },
    shownThisWindow: false,
    cooldown: { level: 'none', silentUntil: null, showOffHint: false },
    ...overrides,
  }
}

function behaviorOf(overrides: Partial<BehaviorFacts> = {}): BehaviorFacts {
  return {
    savedAmount: '200.00',
    categoryPrefix: 'Expenses:食品饮料',
    categoryLabel: '食品饮料',
    p90: '100.00',
    sampleCount: 10,
    isSelfRecorded: true,
    ...overrides,
  }
}

describe('percentile90', () => {
  it('样本 < 5 返回 null（小样本保护）', () => {
    expect(percentile90(['10.00', '20.00', '30.00'])).toBeNull()
    expect(percentile90(['10.00', '20.00', '30.00', '40.00'])).toBeNull()
    expect(percentile90([])).toBeNull()
  })

  it('n=5：ceil(4.5)-1 = 4 → 取最大值', () => {
    expect(percentile90(['10.00', '20.00', '30.00', '40.00', '50.00'])).toBe('50.00')
  })

  it('n=10：ceil(9)-1 = 8 → 第 9 小', () => {
    const amounts = ['10.00', '20.00', '30.00', '40.00', '50.00', '60.00', '70.00', '80.00', '90.00', '100.00']
    expect(percentile90(amounts)).toBe('90.00')
  })

  it('乱序输入排序后取位正确（Money 定点比较）', () => {
    const amounts = ['55.10', '12.00', '90.00', '33.33', '77.50', '8.88']
    expect(percentile90(amounts)).toBe('90.00')
  })

  it('负值样本按数值排序（负金额透传，不做 abs）', () => {
    expect(percentile90(['-5.00', '1.00', '2.00', '3.00', '4.00'])).toBe('4.00')
  })
})

describe('行为型触发', () => {
  it('金额 > P90 且样本充足 → behavior', () => {
    const d = evaluateTrigger(ctxOf({ behavior: behaviorOf() }))
    expect(d?.type).toBe('behavior')
    expect(d?.headline).toBe('这笔食品饮料比平时多不少，要看看这个月食品饮料花了多少吗？')
    expect(d?.categoryPrefix).toBe('Expenses:食品饮料')
  })

  it('金额 = P90 不触发（严格大于）', () => {
    expect(evaluateTrigger(ctxOf({ behavior: behaviorOf({ savedAmount: '100.00' }) }))).toBeNull()
  })

  it('金额 < P90 不触发', () => {
    expect(evaluateTrigger(ctxOf({ behavior: behaviorOf({ savedAmount: '99.99' }) }))).toBeNull()
  })

  it('样本 < 5（p90=null）不触发', () => {
    expect(evaluateTrigger(ctxOf({ behavior: behaviorOf({ p90: null, sampleCount: 4 }) }))).toBeNull()
  })

  it('非本人记账不触发', () => {
    expect(evaluateTrigger(ctxOf({ behavior: behaviorOf({ isSelfRecorded: false }) }))).toBeNull()
  })

  it('会话已出行为卡 → 不再出第二张', () => {
    const d = evaluateTrigger(
      ctxOf({ behavior: behaviorOf(), sessionCardShown: true, currentCardType: 'behavior', currentPanel: 'card' }),
    )
    expect(d).toBeNull()
  })

  it('会话已出节律卡且未展开未划掉（默认卡态）→ 行为型抢占', () => {
    const d = evaluateTrigger(
      ctxOf({ behavior: behaviorOf(), sessionCardShown: true, currentCardType: 'rhythm', currentPanel: 'card' }),
    )
    expect(d?.type).toBe('behavior')
  })

  it('会话已出节律卡且已展开（input 态）→ 不抢占', () => {
    const d = evaluateTrigger(
      ctxOf({ behavior: behaviorOf(), sessionCardShown: true, currentCardType: 'rhythm', currentPanel: 'input' }),
    )
    expect(d).toBeNull()
  })

  it('会话已出节律卡且已划掉（hidden 态）→ 不抢占', () => {
    const d = evaluateTrigger(
      ctxOf({ behavior: behaviorOf(), sessionCardShown: true, currentCardType: 'rhythm', currentPanel: 'hidden' }),
    )
    expect(d).toBeNull()
  })

  it('behaviorOnly 冷却（划掉 2 次）→ 行为型仍可出', () => {
    const d = evaluateTrigger(
      ctxOf({
        behavior: behaviorOf(),
        cooldown: { level: 'behaviorOnly', silentUntil: null, showOffHint: false },
      }),
    )
    expect(d?.type).toBe('behavior')
  })

  it('full 冷却（划掉 1 次）→ 行为型也被拦', () => {
    expect(
      evaluateTrigger(ctxOf({ behavior: behaviorOf(), cooldown: { level: 'full', silentUntil: '2025-11-28', showOffHint: false } })),
    ).toBeNull()
  })
})

describe('节律型触发', () => {
  it('窗口内 + 当月有支出 → rhythm（quiet）', () => {
    const d = evaluateTrigger(
      ctxOf({ rhythm: { inWindow: true, hasMonthExpense: true } }),
    )
    expect(d?.type).toBe('rhythm')
    expect(d?.headline).toBe('快月底了，看看这个月钱花哪儿了？')
  })

  it('窗口外不触发', () => {
    expect(evaluateTrigger(ctxOf({ rhythm: { inWindow: false, hasMonthExpense: true } }))).toBeNull()
  })

  it('当月无支出不触发', () => {
    expect(evaluateTrigger(ctxOf({ rhythm: { inWindow: true, hasMonthExpense: false } }))).toBeNull()
  })

  it('quiet：窗口内已出过一次（shownThisWindow）→ 不再出', () => {
    expect(
      evaluateTrigger(ctxOf({ rhythm: { inWindow: true, hasMonthExpense: true }, shownThisWindow: true })),
    ).toBeNull()
  })

  it('normal：窗口内每天可出（窗口已出过但今天没出 → 可出）', () => {
    const d = evaluateTrigger(
      ctxOf({
        tier: 'normal',
        rhythm: { inWindow: true, hasMonthExpense: true },
        shownThisWindow: true,
      }),
    )
    expect(d?.type).toBe('rhythm')
  })

  it('normal：今天已出过节律卡 → 不再出（每日上限）', () => {
    expect(
      evaluateTrigger(
        ctxOf({
          tier: 'normal',
          rhythm: { inWindow: true, hasMonthExpense: true },
          shownToday: { rhythm: true, return: false },
        }),
      ),
    ).toBeNull()
  })

  it('always：取消每日上限之外无额外豁免——今天已出仍拦（上限由 store 的会话一张兜底）', () => {
    expect(
      evaluateTrigger(
        ctxOf({
          tier: 'always',
          rhythm: { inWindow: true, hasMonthExpense: true },
          shownToday: { rhythm: true, return: false },
        }),
      ),
    ).toBeNull()
  })

  it('off：全关', () => {
    expect(evaluateTrigger(ctxOf({ tier: 'off', rhythm: { inWindow: true, hasMonthExpense: true } }))).toBeNull()
  })

  it('冷却 behaviorOnly → 节律被拦', () => {
    expect(
      evaluateTrigger(
        ctxOf({
          rhythm: { inWindow: true, hasMonthExpense: true },
          cooldown: { level: 'behaviorOnly', silentUntil: null, showOffHint: false },
        }),
      ),
    ).toBeNull()
  })
})

describe('回访型触发', () => {
  it('quiet：距上次打开 ≥3 天 → return', () => {
    const d = evaluateTrigger(ctxOf({ returnFacts: { daysSinceOpen: 3 } }))
    expect(d?.type).toBe('return')
    expect(d?.headline).toBe('好几天没来了，要看看最近的钱去哪儿了吗？')
  })

  it('quiet：距上次打开 2 天不触发', () => {
    expect(evaluateTrigger(ctxOf({ returnFacts: { daysSinceOpen: 2 } }))).toBeNull()
  })

  it('normal / always：间隔减半为 2 天', () => {
    expect(evaluateTrigger(ctxOf({ tier: 'normal', returnFacts: { daysSinceOpen: 2 } }))?.type).toBe('return')
    expect(evaluateTrigger(ctxOf({ tier: 'always', returnFacts: { daysSinceOpen: 2 } }))?.type).toBe('return')
    expect(evaluateTrigger(ctxOf({ tier: 'normal', returnFacts: { daysSinceOpen: 1 } }))).toBeNull()
  })

  it('首次使用（无上次打开记录）不触发', () => {
    expect(evaluateTrigger(ctxOf({ returnFacts: { daysSinceOpen: null } }))).toBeNull()
  })

  it('今天已出过回访卡 → 不再出', () => {
    expect(
      evaluateTrigger(ctxOf({ returnFacts: { daysSinceOpen: 3 }, shownToday: { rhythm: false, return: true } })),
    ).toBeNull()
  })

  it('节律与回访同时满足 → 节律优先', () => {
    const d = evaluateTrigger(
      ctxOf({ rhythm: { inWindow: true, hasMonthExpense: true }, returnFacts: { daysSinceOpen: 5 } }),
    )
    expect(d?.type).toBe('rhythm')
  })

  it('行为型与节律同时满足 → 行为优先', () => {
    const d = evaluateTrigger(
      ctxOf({ behavior: behaviorOf(), rhythm: { inWindow: true, hasMonthExpense: true } }),
    )
    expect(d?.type).toBe('behavior')
  })

  it('off 档回访不触发', () => {
    expect(evaluateTrigger(ctxOf({ tier: 'off', returnFacts: { daysSinceOpen: 30 } }))).toBeNull()
  })
})

describe('默认偏好', () => {
  it('defaultPrefState 为 quiet 档全零计数', () => {
    const state = defaultPrefState()
    expect(state.tier).toBe('quiet')
    expect(state.dismissCount).toBe(0)
    expect(state.lastDismissAt).toBeNull()
  })
})
