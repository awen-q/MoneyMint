/**
 * 「问一问」前端解析器（意图模板 + 槽位填充 + 置信度打分，纯函数）
 *
 * 三档置信度门禁（product 定稿口径）：
 * - `confidence >= 0.85` → high：直跳 /stats（不发确认条）；
 * - `0.6 ~ 0.85`        → mid：确认条「我理解你想问的是：{explanation}。对不对？」；
 * - `< 0.6`             → low：推荐问法 + 「去搜索页手动筛选」（P0 仅文案）；
 * - 未识别意图          → none：query 恒为 null，不发任何网络请求。
 *
 * 降级铁律：
 * - 别名未命中不猜——文本里出现「像分类」的片段（词典未收录词或通用
 *   「X 的支出」形态）一律整体降级 low，`unmatched` 逐条上报、绝不静默兜底；
 * - 无显式时间词时槽位兜底「当月」，但置信度压到 mid（0.75）走确认条；
 * - 带分类槽位的查询上限 mid（0.8）：/stats 页 P0 无分类过滤，直跳会
 *   展示未过滤的全月数据，必须让用户在确认条里看到分类字样再决定。
 */
import { CATEGORY_ALIASES, GENERIC_CATEGORY_NOUN_RE, SUGGESTED_QUERIES, UNKNOWN_CATEGORY_WORDS } from './lexicon'
import { parseTimeExprs, type ParsedTime } from './time'
import type { NlIntent, NlQuery, ParseResult, TimeRange } from './types'

/** 置信度门限（与 product 定稿一致）。 */
export const CONFIDENCE_HIGH = 0.85
export const CONFIDENCE_MID = 0.6

/** 意图关键词模板（顺序即判定优先级：趋势 > 对比 > 构成 > 总额）。 */
const INTENT_TREND_RE = /(?:支出|花费|花销|开销)?(?:趋势|走势)/
const INTENT_COMPARE_RE = /对比|比较|和.{0,8}比|跟.{0,8}比|比.{0,8}(?:多|少)/
const INTENT_BREAKDOWN_RE = /花哪儿|花在哪|花在哪儿|都花在哪|构成|分布|结构|大头|去向/
const INTENT_TOTAL_RE =
  /花了多少|花多少|支出多少|总共|一共|总支出|支出总额|多少钱|花销|开销|支出/

/** 由文本判定意图；未识别返回 null。 */
function detectIntent(text: string): NlIntent | null {
  if (INTENT_TREND_RE.test(text)) {
    return 'expense_trend'
  }
  if (INTENT_COMPARE_RE.test(text)) {
    return 'expense_compare'
  }
  if (INTENT_BREAKDOWN_RE.test(text)) {
    return 'expense_breakdown'
  }
  if (INTENT_TOTAL_RE.test(text)) {
    return 'expense_total'
  }
  return null
}

/** 分类槽位扫描结果。 */
interface CategoryHit {
  prefix: string
  label: string
  /** 命中的别名原词（explanation 里用词更自然）。 */
  alias: string
}

/** 按 alias 长度降序扫描词典；未命中返回 null（不猜）。 */
function findCategory(text: string): CategoryHit | null {
  const sorted = CATEGORY_ALIASES.slice().sort((a, b) => b.alias.length - a.alias.length)
  for (const entry of sorted) {
    if (text.indexOf(entry.alias) >= 0) {
      return { prefix: entry.prefix, label: entry.label, alias: entry.alias }
    }
  }
  return null
}

/**
 * 「非分类名词」：时间词、意图词（总共/一共/支出…）、虚词与人称填充字。
 * 含这些片段的名词不是分类尝试，绝不进未识别片段（「今年总共花了多少」
 * 的「总共」是意图词，不是没收录的分类）。
 */
const NON_CATEGORY_RE =
  /(?:这个月|本月|上个月|上月|今年|这一年|去年|最近三个月|近三个月|最近3个月|近3个月|个月|主要|大概|大约|差不多|一般|平时|分别|大部分|平均|整体|总共|一共|总支出|支出总额|支出|花费|花销|开销|多少钱|[的了吗呢吧都钱我你他她它咱很太和跟与比还再又刚已经])/

/**
 * 动词前「已收尾的修饰词」：这些词直接结束在动词前，整段都不是分类尝试。
 * 必须按**后缀锚定**判定（「差不多」是 3 字，只看最短 2 字后缀会切成「不多」
 * 误判为未知分类）。
 */
const MODIFIER_END_RE =
  /(?:主要|大概|大约|差不多|一般|平时|分别|大部分|平均|整体|总共|一共)$/

/** 候选即「紧邻动词前 2~4 个汉字后缀」：首个合法后缀可解释 → 不猜；否则取它。 */
function unknownNounBefore(text: string, verb: string): string | null {
  const index = text.indexOf(verb)
  if (index < 2) {
    return null
  }
  // 第一层：动词前紧挨着已知修饰词（主要 / 大概 / 差不多…）→ 不是分类尝试。
  const head = text.slice(Math.max(0, index - 6), index)
  if (MODIFIER_END_RE.test(head)) {
    return null
  }
  const isKnown = (noun: string): boolean =>
    NON_CATEGORY_RE.test(noun) ||
    /\d{4}\s*年|\d{1,2}\s*月/.test(noun) ||
    CATEGORY_ALIASES.some((entry) => noun.indexOf(entry.alias) >= 0)
  for (let len = 2; len <= 4; len += 1) {
    const start = index - len
    if (start < 0) {
      break
    }
    const noun = text.slice(start, index)
    if (!/^[\u4e00-\u9fa5]{2,4}$/.test(noun)) {
      continue
    }
    // 最短后缀（真实尝试词）可解释（时间 / 虚词 / 别名）→ 整体不算分类尝试。
    return isKnown(noun) ? null : noun
  }
  return null
}

/** 未识别片段探测：词典未收录的「像分类」的词。 */
function findUnmatched(text: string): string[] {
  const out: string[] = []
  const isKnownNoun = (noun: string): boolean =>
    NON_CATEGORY_RE.test(noun) ||
    /\d{4}\s*年|\d{1,2}\s*月/.test(noun) ||
    CATEGORY_ALIASES.some((entry) => noun.indexOf(entry.alias) >= 0)
  for (const word of UNKNOWN_CATEGORY_WORDS) {
    if (text.indexOf(word) >= 0 && out.indexOf(word) < 0) {
      out.push(word)
    }
  }
  // 「X 的支出/花费…」形态：时间词等已知名词不算分类尝试。
  const genericDe = GENERIC_CATEGORY_NOUN_RE.exec(text)
  if (genericDe !== null && !isKnownNoun(genericDe[1]) && out.indexOf(genericDe[1]) < 0) {
    out.push(genericDe[1])
  }
  const beforeHua = unknownNounBefore(text, '花')
  if (beforeHua !== null && out.indexOf(beforeHua) < 0) {
    out.push(beforeHua)
  }
  return out
}

/** 多个时间表达式的并集（对比句「这个月和上个月比」用）。 */
function unionRange(list: readonly ParsedTime[]): TimeRange {
  let from = list[0].range.from
  let to = list[0].range.to
  for (const item of list.slice(1)) {
    if (item.range.from < from) {
      from = item.range.from
    }
    if (item.range.to > to) {
      to = item.range.to
    }
  }
  return { from, to }
}

/** 对比句的「隐含另一侧」：单时间词的下一个自然月。 */
function partnerMonth(parsed: ParsedTime): ParsedTime[] {
  const range = parsed.range
  // 从区间中点取下一个整月（对整月区间即区间本身的下一个月）。
  const midYear = Number(range.from.slice(0, 4))
  const midMonth = Number(range.from.slice(5, 7))
  const index = midYear * 12 + (midMonth - 1) + 1
  const year = Math.floor(index / 12)
  const month = index - year * 12 + 1
  const nextIndex = index + 1
  const nextYear = Math.floor(nextIndex / 12)
  const nextMonth = nextIndex - nextYear * 12 + 1
  const partner: ParsedTime = {
    range: {
      from: `${year}-${two(month)}-01`,
      to: `${nextYear}-${two(nextMonth)}-01`,
    },
    label: `${year}年${month}月`,
    confidence: 0.9,
    explicit: false,
  }
  return [partner]
}

function two(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

/** 组合人读标签：两条时间词用「与」连接，一条直接用。 */
function labelsOf(list: readonly ParsedTime[]): string {
  return list.map((item) => item.label).join('与')
}

/** 按意图生成确认条 explanation 主体。 */
function explain(query: NlQuery): string {
  const categorySuffix =
    query.categoryLabel === null ? '' : `「${query.categoryLabel}」`
  const rangePrefix = query.categoryLabel === null ? query.rangeLabel : `${query.rangeLabel}${categorySuffix}`
  switch (query.intent) {
    case 'expense_breakdown':
      return `${rangePrefix}的支出构成`
    case 'expense_total':
      return `${rangePrefix}的总支出`
    case 'expense_compare':
      // P0 交付的是分类排行：文案不得承诺「对比」（确认条与结果浮层同一口径）。
      return `${query.rangeLabel} 的支出分类排行（P0 不支持跨月对比）`
    case 'expense_trend':
      // 同理：P0 不交付趋势，只说排行 + 能力边界。
      return `${query.rangeLabel} 的支出分类排行（P0 不支持跨月趋势）`
  }
}

/** 由置信度换算档位。 */
function tierOf(confidence: number): ParseResult['tier'] {
  if (confidence >= CONFIDENCE_HIGH) {
    return 'high'
  }
  if (confidence >= CONFIDENCE_MID) {
    return 'mid'
  }
  return 'low'
}

/**
 * 解析入口：`parse(text, now) → ParseResult`。
 *
 * 纯函数：不发请求、不取系统时间、不改任何外部状态。
 */
export function parse(text: string, now: Date): ParseResult {
  const normalized = text.trim()
  const intent = detectIntent(normalized)

  // 未识别意图：不发任何请求，只给推荐问法。
  if (intent === null) {
    return {
      tier: 'none',
      confidence: 0,
      query: null,
      explanation: '',
      suggestions: SUGGESTED_QUERIES.slice(),
      unmatched: [],
    }
  }

  // 未识别片段（词典未收录的分类词）：不猜，整体降级 low。
  const unmatched = findUnmatched(normalized)
  if (unmatched.length > 0) {
    return {
      tier: 'low',
      confidence: 0.45,
      query: null,
      explanation: '',
      suggestions: SUGGESTED_QUERIES.slice(),
      unmatched,
    }
  }

  // 时间槽位：显式时间词按序取用；无显式时间兜底「当月」并降档。
  const timeList = parseTimeExprs(normalized, now)
  const hasExplicitTime = timeList.length > 0
  let range: TimeRange
  let rangeLabel: string
  if (timeList.length > 0) {
    // 对比句只出现一个时间词时（「和上个月比呢？」），补「其后一个月」为
    // 对比对象（上个月 → 这个月），避免并集只盖一边。
    const extra: ParsedTime[] =
      intent === 'expense_compare' && timeList.length === 1 ? partnerMonth(timeList[0]) : []
    range = unionRange([...timeList, ...extra])
    rangeLabel = labelsOf([...timeList, ...extra])
  } else {
    const fallback = parseTimeExprs('这个月', now)
    const only = fallback[0]
    range = only !== undefined ? only.range : { from: '', to: '' }
    rangeLabel = only !== undefined ? only.label : '这个月'
  }

  // 分类槽位：别名命中才有；未命中已在上面降级，这里不再猜。
  const category = findCategory(normalized)

  // 置信度打分：
  // - 基线 0.95（显式时间 + 无未知片段）；时间词自身置信度（跨年边界 0.7）
  //   取最小值参与合成；
  // - 无显式时间（兜底当月）→ 0.75（mid，走确认条）；
  // - 有分类槽位 → 上限 0.8（/stats P0 无分类过滤，必须确认）；
  // - 对比意图单时间词（另一侧为隐含推断）也压到 mid。
  let confidence = 0.95
  if (!hasExplicitTime) {
    confidence = 0.75
  } else {
    for (const item of timeList) {
      if (item.confidence < confidence) {
        confidence = item.confidence
      }
    }
  }
  if (category !== null && confidence > 0.8) {
    confidence = 0.8
  }
  if (intent === 'expense_compare' && timeList.length <= 1 && confidence > 0.75) {
    confidence = 0.75
  }

  const query: NlQuery = {
    intent,
    range,
    rangeLabel,
    categoryPrefix: category === null ? null : category.prefix,
    // 展示名用别名原词（确认条文案更自然：「餐饮」而非「食品饮料」）。
    categoryLabel: category === null ? null : category.alias,
  }
  const tier = tierOf(confidence)
  return {
    tier,
    confidence,
    query,
    explanation: explain(query),
    suggestions: SUGGESTED_QUERIES.slice(),
    unmatched: [],
  }
}
