/**
 * 「问一问」域内强类型（nlq P0）
 *
 * 纯逻辑层约定（与 core/* 同一套铁律）：
 * - 不 import Vue，Node 环境可单测；
 * - 时间区间一律半开 `[from, to)`，日期为 `YYYY-MM-DD` 字符串；
 * - 时间锚点（now）由调用方注入，本层禁止取系统时间；
 * - 金额一律定点十进制字符串，比较 / 求和只走 `core/Money`，域内禁浮点运算。
 */

// ---------- 查询链路 ----------

/** P0 支持的四个意图。 */
export type NlIntent =
  | 'expense_breakdown'
  | 'expense_total'
  | 'expense_compare'
  | 'expense_trend'

/** 置信度档位：high（≥0.85 直跳）/ mid（0.6~0.85 确认）/ low / none。 */
export type ConfidenceTier = 'high' | 'mid' | 'low' | 'none'

/** 半开时间区间 `[from, to)`（`YYYY-MM-DD`）。 */
export interface TimeRange {
  from: string
  to: string
}

/** 解析产物：一个可执行的查询。 */
export interface NlQuery {
  intent: NlIntent
  range: TimeRange
  /** 人读的时间标签（确认条 explanation 用），如「2024年11月」。 */
  rangeLabel: string
  /** 分类二级前缀（如 `Expenses:食品饮料`）；null 表示不限分类。 */
  categoryPrefix: string | null
  /** 分类展示名（别名原词或账户显示名）；与 categoryPrefix 成对出现。 */
  categoryLabel: string | null
}

/** 解析结果（三档置信度门禁的唯一依据）。 */
export interface ParseResult {
  tier: ConfidenceTier
  confidence: number
  /** tier 为 low / none 时恒为 null（不发请求、不猜）。 */
  query: NlQuery | null
  /** 确认条文案主体（mid 档展示「我理解你想问的是：{explanation}。对不对？」）。 */
  explanation: string
  /** low / none 档的推荐问法。 */
  suggestions: string[]
  /** 未识别片段（不静默兜底：有未识别片段一律降级 low）。 */
  unmatched: string[]
}

// ---------- 触发引擎 ----------

/** 触发类型（优先级 behavior > rhythm > return）。 */
export type TriggerType = 'behavior' | 'rhythm' | 'return'

/** 触发决策（卡片首句文案 + 可选分类上下文）。 */
export interface TriggerDecision {
  type: TriggerType
  headline: string
  /** behavior 触发时为命中分类的二级前缀。 */
  categoryPrefix: string | null
  categoryLabel: string | null
}

/** 前台会话内输入面板状态。 */
export type PanelState = 'hidden' | 'card' | 'input' | 'confirm' | 'fallback'

// ---------- 设置四档 ----------

/** 提醒档位：quiet（默认）/ normal（常提醒）/ always（每次都可能问）/ off。 */
export type NlTier = 'quiet' | 'normal' | 'always' | 'off'

/** 全部合法档位（设置页单选顺序即此序）。 */
export const NL_TIERS: readonly NlTier[] = ['quiet', 'normal', 'always', 'off']

/**
 * 按成员持久化的偏好与计数状态（localStorage，key 按 member_id）。
 *
 * 全部日期字段为 `YYYY-MM-DD`（日粒度足够：冷却 / 每日上限 / 窗口都以「天」计）。
 */
export interface NlPrefState {
  tier: NlTier
  /** 划掉计数（点开并完成一次有效查询即清零；off 档不累积）。 */
  dismissCount: number
  /** 最近一次划掉日。 */
  lastDismissAt: string | null
  /** 最近一次有效查询日（清零依据的观测字段）。 */
  lastValidQueryAt: string | null
  /** 最近一次打开 App 的日（回访型间隔依据）。 */
  lastOpenAt: string | null
  /** 最近一次节律卡展示日（normal / always 每日上限依据）。 */
  lastRhythmShownAt: string | null
  /** 最近一次节律卡所在窗口标识 `YYYY-MM`（quiet 窗口内最多 1 次依据）。 */
  lastRhythmWindowKey: string | null
  /** 最近一次回访卡展示日（回访型每天最多 1 次依据）。 */
  lastReturnShownAt: string | null
}

/** 默认偏好：quiet 档 + 全零计数（JSON 损坏 / 缺失时回退到此）。 */
export function defaultPrefState(): NlPrefState {
  return {
    tier: 'quiet',
    dismissCount: 0,
    lastDismissAt: null,
    lastValidQueryAt: null,
    lastOpenAt: null,
    lastRhythmShownAt: null,
    lastRhythmWindowKey: null,
    lastReturnShownAt: null,
  }
}

// ---------- 冷却与触发上下文 ----------

/** 划掉冷却阶梯的当前状态。 */
export interface CooldownStatus {
  /** none：不受限；full：全类型静默；behaviorOnly：仅行为型可出。 */
  level: 'none' | 'full' | 'behaviorOnly'
  /** 完全静默截止日（含当日），无静默为 null。 */
  silentUntil: string | null
  /** 累计 5 次后是否显示「可去设置关闭」提示。 */
  showOffHint: boolean
}

/** 行为型触发的事实输入（store 负责取数，本层只做纯判定）。 */
export interface BehaviorFacts {
  /** 本笔在该分类二级前缀下的金额（定点串，正数）。 */
  savedAmount: string
  /** 命中的分类二级前缀。 */
  categoryPrefix: string
  /** 分类展示名（首句文案用）。 */
  categoryLabel: string
  /** 近 3 个月单笔 P90；样本 < 5 时为 null（小样本保护）。 */
  p90: string | null
  /** 参与统计的样本笔数。 */
  sampleCount: number
  /** 是否记账人本人（仅本人触发）。 */
  isSelfRecorded: boolean
}

/** 节律型触发的事实输入。 */
export interface RhythmFacts {
  /** 是否处于「25 号 ~ 次月 3 号」窗口。 */
  inWindow: boolean
  /** 当月账本是否有 ≥1 笔支出。 */
  hasMonthExpense: boolean
}

/** 回访型触发的事实输入。 */
export interface ReturnFacts {
  /** 距上次打开 App 的天数；首次使用（无记录）为 null，不触发。 */
  daysSinceOpen: number | null
}

/** evaluateTrigger 的完整上下文（全部由调用方注入，纯函数）。 */
export interface TriggerContext {
  now: Date
  tier: NlTier
  /** 本会话是否已出过卡（含 sessionStorage 镜像恢复）。 */
  sessionCardShown: boolean
  /** 当前卡片类型（无卡为 null）。 */
  currentCardType: TriggerType | null
  /** 当前面板状态（抢占判定用：仅默认卡态可被行为型抢占）。 */
  currentPanel: PanelState
  behavior: BehaviorFacts | null
  rhythm: RhythmFacts | null
  returnFacts: ReturnFacts | null
  /** 今日是否已展示过节律 / 回访卡（每日上限依据）。 */
  shownToday: { rhythm: boolean; return: boolean }
  /** quiet 档窗口内是否已展示过节律卡。 */
  shownThisWindow: boolean
  cooldown: CooldownStatus
}
