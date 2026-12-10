/**
 * 「问一问」触发引擎（纯函数，now 由调用方注入）
 *
 * 三类触发与互斥（product 定稿，优先级 behavior > rhythm > return）：
 * - 行为型：仅记账人本人，本笔金额 > 该分类二级前缀近 3 个月单笔 P90，
 *   样本 < 5 不触发（小样本保护，由 percentile90 返回 null 表达）；
 * - 节律型：25 号 ~ 次月 3 号窗口 + 当月 ≥1 笔支出；
 * - 回访型：距上次打开 ≥3 天（normal / always ≥2 天）。
 *
 * 互斥与抢占：
 * - 一次前台会话最多 1 张（sessionCardShown）；
 * - 行为型可在当前节律 / 回访卡**未展开且未划掉**（默认卡态）时抢占；
 * - 节律 / 回访不抢占任何卡，也不在冷却期内出现。
 *
 * 金额只走 core/Money 比较，域内禁浮点金额运算。
 */
import { Money } from '../Money'
import type {
  BehaviorFacts,
  CooldownStatus,
  NlTier,
  TriggerContext,
  TriggerDecision,
  TriggerType,
} from './types'

// ---------- 定稿文案（首句） ----------

export const RHYTHM_HEADLINE = '快月底了，看看这个月钱花哪儿了？'
export const RETURN_HEADLINE = '好几天没来了，要看看最近的钱去哪儿了吗？'

/** 行为型首句（{分类} 为展示名）。 */
export function behaviorHeadline(categoryLabel: string): string {
  return `这笔${categoryLabel}比平时多不少，要看看这个月${categoryLabel}花了多少吗？`
}

// ---------- P90 ----------

/**
 * 单笔金额的 P90：升序排序取第 `ceil(0.9*n)` 个（下标 `ceil(0.9*n)-1`）。
 *
 * 样本 < 5 返回 null（小样本保护——5 笔以内的「比平时多」毫无统计意义）。
 * 排序比较用 Money（定点），禁止 parseFloat。
 */
export function percentile90(amounts: readonly string[]): string | null {
  const n = amounts.length
  if (n < 5) {
    return null
  }
  const sorted = amounts.slice().sort((left, right) => {
    // Money 定点比较升序：left < right 时 left 排前。
    return Money.from(left).minus(Money.from(right)).isNegative() ? -1 : 1
  })
  const index = Math.ceil(0.9 * n) - 1
  const picked = sorted[index]
  return picked === undefined ? null : picked
}

/** `a > b`（Money 定点比较，禁浮点）。非法金额按 0 处理后抛错则兜底 false。 */
function amountGreaterThan(a: string, b: string): boolean {
  try {
    const diff = Money.from(a).minus(Money.from(b))
    return !diff.isNegative() && !diff.isZero()
  } catch {
    return false
  }
}

// ---------- 各类型档位参数 ----------

/** 回访间隔天数：quiet 3；normal 减半向上取整 = 2；always 不豁免间隔取 2；off 不触发。 */
export function returnIntervalDays(tier: NlTier): number {
  if (tier === 'quiet') {
    return 3
  }
  if (tier === 'normal' || tier === 'always') {
    return 2
  }
  return Number.POSITIVE_INFINITY
}

/** 冷却是否放行行为型（behaviorOnly 档仅行为型可出，full 全拦）。 */
function cooldownAllowsBehavior(cooldown: CooldownStatus): boolean {
  return cooldown.level === 'none' || cooldown.level === 'behaviorOnly'
}

// ---------- 触发判定 ----------

function behaviorDecision(facts: BehaviorFacts): TriggerDecision {
  return {
    type: 'behavior',
    headline: behaviorHeadline(facts.categoryLabel),
    categoryPrefix: facts.categoryPrefix,
    categoryLabel: facts.categoryLabel,
  }
}

function rhythmDecision(): TriggerDecision {
  return { type: 'rhythm', headline: RHYTHM_HEADLINE, categoryPrefix: null, categoryLabel: null }
}

function returnDecision(): TriggerDecision {
  return { type: 'return', headline: RETURN_HEADLINE, categoryPrefix: null, categoryLabel: null }
}

/**
 * 触发判定入口：`evaluateTrigger(ctx) → TriggerDecision | null`。
 *
 * 返回 null 表示本时刻不出卡（含档位 off、会话已出卡、冷却、上限、事实不足）。
 */
export function evaluateTrigger(ctx: TriggerContext): TriggerDecision | null {
  if (ctx.tier === 'off') {
    return null
  }

  // ---- 行为型（最高优先级，且可在默认卡态抢占节律 / 回访卡） ----
  if (ctx.behavior !== null) {
    const facts = ctx.behavior
    const p90Ok = facts.p90 !== null && facts.sampleCount >= 5
    if (
      facts.isSelfRecorded &&
      p90Ok &&
      amountGreaterThan(facts.savedAmount, facts.p90 as string) &&
      cooldownAllowsBehavior(ctx.cooldown)
    ) {
      const canPreempt =
        ctx.sessionCardShown &&
        ctx.currentCardType !== null &&
        ctx.currentCardType !== 'behavior' &&
        ctx.currentPanel === 'card'
      if (!ctx.sessionCardShown || canPreempt) {
        return behaviorDecision(facts)
      }
    }
  }

  // 一次会话最多 1 张：行为型之外的触发在此全部止步。
  if (ctx.sessionCardShown) {
    return null
  }

  // 冷却期：节律 / 回访全拦（behaviorOnly 档仅行为型可出，上面已放行）。
  if (ctx.cooldown.level !== 'none') {
    return null
  }

  // ---- 节律型 ----
  if (ctx.rhythm !== null) {
    const facts = ctx.rhythm
    if (facts.inWindow && facts.hasMonthExpense) {
      if (ctx.tier === 'quiet') {
        // 少打扰：窗口内最多 1 次（按窗口记录）。
        if (!ctx.shownThisWindow && !ctx.shownToday.rhythm) {
          return rhythmDecision()
        }
      } else {
        // normal / always：窗口内每天可出（每日上限：当天未出过）。
        if (!ctx.shownToday.rhythm) {
          return rhythmDecision()
        }
      }
    }
  }

  // ---- 回访型 ----
  if (ctx.returnFacts !== null) {
    const interval = returnIntervalDays(ctx.tier)
    const days = ctx.returnFacts.daysSinceOpen
    if (days !== null && days >= interval && !ctx.shownToday.return) {
      return returnDecision()
    }
  }

  return null
}

/** 触发类型 → 展示日记录字段名（store 落 pref 用）。 */
export function shownFieldOf(type: TriggerType): 'rhythm' | 'return' | null {
  if (type === 'rhythm') {
    return 'rhythm'
  }
  if (type === 'return') {
    return 'return'
  }
  return null
}
