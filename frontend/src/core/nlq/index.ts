/**
 * 「问一问」纯逻辑层 barrel（nlq P0）
 *
 * 纯逻辑层约定：不 import Vue，Node 环境可单测；时间锚点由调用方注入；
 * 金额只走 core/Money，域内禁浮点金额运算。消费方（store / 组件）一律从这里
 * 取符号，禁止深路径 import 内部模块（保持模块边界可整体替换）。
 */
export type {
  BehaviorFacts,
  CooldownStatus,
  ConfidenceTier,
  NlIntent,
  NlPrefState,
  NlQuery,
  NlTier,
  PanelState,
  ParseResult,
  ReturnFacts,
  RhythmFacts,
  TimeRange,
  TriggerContext,
  TriggerDecision,
  TriggerType,
} from './types'
export { defaultPrefState, NL_TIERS } from './types'

export { CATEGORY_ALIASES, SUGGESTED_QUERIES, UNKNOWN_CATEGORY_WORDS } from './lexicon'

export {
  dayDiff,
  daysInMonth,
  lastMonthOf,
  monthKeyOf,
  monthKeyOfDate,
  monthRange,
  monthsWithin,
  nextDayKey,
  parseTimeExpr,
  parseTimeExprs,
  rhythmWindow,
  shiftMonths,
  spanMonthCount,
  toDayKey,
  yearRange,
} from './time'
export type { ParsedTime } from './time'

export { parse, CONFIDENCE_HIGH, CONFIDENCE_MID } from './parser'

export { compile, NL_DEFAULT_TOP, statsQueryOf } from './compile'
export type { NlApiParams, NlCompileResult, NlViewConfig } from './compile'

export {
  behaviorHeadline,
  evaluateTrigger,
  percentile90,
  RETURN_HEADLINE,
  RHYTHM_HEADLINE,
  returnIntervalDays,
  shownFieldOf,
} from './trigger'

export { cooldownStatus, recordDismiss, recordValidQuery } from './cooldown'

export {
  exportState,
  importState,
  loadPref,
  NL_PREF_KEY_PREFIX,
  prefKey,
  savePref,
  setTier,
} from './pref'
