/**
 * 「问一问」时间表达式解析（纯函数，now 由调用方注入）
 *
 * 三条口径：
 * 1. 日期一律本地时区 `Date` 构造（与 core/calendar.ts 同口径，禁 toISOString 跨时区）；
 * 2. 区间一律**半开** `[from, to)`：`to` 恒为「下一格的第一天」，绝不用月末凑；
 * 3. 支持定稿清单：这个月/本月、上个月/上月、今年、去年、最近三个月、
 *    `Y年M月`、`Y年`、`M月`。「11月」目标月 ≤ 当前月取今年否则去年；
 *    跨年边界（1 月问 12 月）降为中置信确认。
 *
 * 兼容约束：不用 .at() / 正则 lookbehind（Safari 14.1 缺失清单）。
 */
import type { TimeRange } from './types'

/** 单个时间表达式的解析产物。 */
export interface ParsedTime {
  range: TimeRange
  /** 人读标签（确认条用），如「2024年11月」。 */
  label: string
  /** 置信度：显式表达 0.9~0.95；「M 月」跨年歧义 0.7。 */
  confidence: number
  /** 是否为显式时间词（隐式兜底「这个月」时为 false，parser 据此降档）。 */
  explicit: boolean
}

/** `YYYY-MM-DD` 形状（解析产物守门用）。 */
export const DAY_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function twoDigits(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

/** 本地时区 Date → `YYYY-MM-DD`。 */
export function toDayKey(date: Date): string {
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`
}

/** `YYYY-MM-DD` → 本地时区 Date（当日零点）。非法输入返回 null。 */
export function dayKeyToDate(key: string): Date | null {
  const match = DAY_KEY_RE.exec(key)
  if (match === null) {
    return null
  }
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  // 溢出守门：2024-02-31 会滚成 3 月 2 日，拼回 key 不一致即非法。
  if (toDayKey(date) !== key) {
    return null
  }
  return date
}

/** 某月天数（`new Date(y, m, 0)` = 次月 0 日 = 本月末）。 */
export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

/** `YYYY-MM-DD` → `YYYY-MM`。 */
export function monthKeyOf(dayKey: string): string {
  return dayKey.slice(0, 7)
}

/** Date → `YYYY-MM`。 */
export function monthKeyOfDate(date: Date): string {
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}`
}

/** UTC 毫秒差换算天数：`b - a`（两个都是 `YYYY-MM-DD`）。非法输入返回 null。 */
export function dayDiff(a: string, b: string): number | null {
  const dateA = dayKeyToDate(a)
  const dateB = dayKeyToDate(b)
  if (dateA === null || dateB === null) {
    return null
  }
  const utcA = Date.UTC(dateA.getFullYear(), dateA.getMonth(), dateA.getDate())
  const utcB = Date.UTC(dateB.getFullYear(), dateB.getMonth(), dateB.getDate())
  return Math.round((utcB - utcA) / 86400000)
}

/** `n - 1` 天：`a` 在 `b` 之前多少天（含首日）。 */
export function daysBetweenInclusive(a: string, b: string): number {
  const diff = dayDiff(a, b)
  return diff === null ? 0 : diff + 1
}

/**
 * 月键平移（按 `YYYY-MM-DD` 日键）：月序号线性平移后，日号夹到目标月天数内
 * （5-31 平移 -3 → 2-28，不滚月）。非法输入原样返回 null。
 */
export function shiftMonths(dayKey: string, delta: number): string | null {
  const date = dayKeyToDate(dayKey)
  if (date === null) {
    return null
  }
  const index = date.getFullYear() * 12 + date.getMonth() + delta
  const year = Math.floor(index / 12)
  const month = index - year * 12 + 1
  const day = Math.min(date.getDate(), daysInMonth(year, month))
  return `${year}-${twoDigits(month)}-${twoDigits(day)}`
}

/** 某月半开区间：`[当月 1 日, 次月 1 日)`。month 取 1~12。 */
export function monthRange(year: number, month: number): TimeRange {
  const index = year * 12 + (month - 1)
  const nextIndex = index + 1
  const nextYear = Math.floor(nextIndex / 12)
  const nextMonth = nextIndex - nextYear * 12 + 1
  return {
    from: `${year}-${twoDigits(month)}-01`,
    to: `${nextYear}-${twoDigits(nextMonth)}-01`,
  }
}

/** 某年半开区间：`[1 月 1 日, 次年 1 月 1 日)`。 */
export function yearRange(year: number): TimeRange {
  return { from: `${year}-01-01`, to: `${year + 1}-01-01` }
}

/** 覆盖 `[fromDay, toDay)` 的全部月份键（`YYYY-MM` 升序）。 */
export function monthsWithin(fromDay: string, toDay: string): string[] {
  const start = monthKeyOf(fromDay)
  const endDate = dayKeyToDate(toDay)
  if (endDate === null) {
    return [start]
  }
  // to 是半开端点：不含 to 当日，故最后一个覆盖月是「to 前一天」所在月。
  const end = monthKeyOf(toDayKey(new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate() - 1)))
  const out: string[] = [start]
  let cursor = start
  while (cursor < end) {
    const next = shiftMonths(`${cursor}-01`, 1)
    if (next === null) {
      break
    }
    cursor = monthKeyOf(next)
    out.push(cursor)
  }
  return out
}

/**
 * 节律窗口：「每月 25 号 ~ 次月 3 号」。
 * 窗口标识取「窗口起点月」：25 号起算当月；1~3 号属于上一个自然月的窗口。
 */
export function rhythmWindow(now: Date): { inWindow: boolean; windowKey: string } {
  const day = now.getDate()
  const inWindow = day >= 25 || day <= 3
  const anchor = day >= 25 ? now : new Date(now.getFullYear(), now.getMonth(), now.getDate() - 25)
  return { inWindow, windowKey: monthKeyOfDate(anchor) }
}

/**
 * 解析文本中的**全部**时间表达式（按出现位置升序）。
 *
 * 「这个月和上个月比」这类对比句会得到两条结果，parser 据此求并集；
 * 普通问法取第一条即可。单遍扫描，交替分支已按「长形态优先」排列
 * （`Y年M月` 先于 `M月`，避免「2024年12月」被拆成两条）。
 */
export function parseTimeExprs(text: string, now: Date): ParsedTime[] {
  const out: ParsedTime[] = []
  const pattern =
    /最近(?:3|三)个月|近(?:3|三)个月|这个月|本月|上个月|上月|今年|这一年|去年|(\d{4})\s*年(?:\s*(\d{1,2})\s*月)?|(\d{1,2})\s*月/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const parsed = parseSingle(match, now)
    if (parsed !== null) {
      out.push(parsed)
    }
  }
  return out
}

/** 单个匹配 → ParsedTime；月份越界（13 月）等非法输入返回 null。 */
function parseSingle(match: RegExpExecArray, now: Date): ParsedTime | null {
  const whole = match[0]
  const currentYear = now.getFullYear()
  const currentMonth = now.getMonth() + 1

  if (whole === '最近三个月' || whole === '近三个月' || whole === '最近3个月' || whole === '近3个月') {
    const startKey = shiftMonths(toDayKey(now), -2)
    const endKey = shiftMonths(toDayKey(now), 1)
    if (startKey === null || endKey === null) {
      return null
    }
    const start = dayKeyToDate(startKey)
    const end = dayKeyToDate(endKey)
    if (start === null || end === null) {
      return null
    }
    const two = (value: number): string => (value < 10 ? `0${value}` : String(value))
    const toKey = `${end.getFullYear()}-${two(end.getMonth() + 1)}-01`
    // 标签取「半开区间右边界（to）的前一天」的年月：`to` 是次月 1 日，
    // 拿它直接取月会把边界月算进来（1 月边界还会退化成「0 月」）。
    const toDate = new Date(end.getFullYear(), end.getMonth(), 1)
    const last = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate() - 1)
    return {
      range: {
        from: `${start.getFullYear()}-${two(start.getMonth() + 1)}-01`,
        to: toKey,
      },
      label: `最近三个月（${start.getFullYear()}年${start.getMonth() + 1}月至${last.getFullYear()}年${last.getMonth() + 1}月）`,
      confidence: 0.9,
      explicit: true,
    }
  }
  if (whole === '这个月' || whole === '本月') {
    const range = monthRange(currentYear, currentMonth)
    return { range, label: `这个月（${currentYear}年${currentMonth}月）`, confidence: 0.95, explicit: true }
  }
  if (whole === '上个月' || whole === '上月') {
    const prevKey = shiftMonths(toDayKey(now), -1)
    if (prevKey === null) {
      return null
    }
    const prev = dayKeyToDate(prevKey)
    if (prev === null) {
      return null
    }
    const range = monthRange(prev.getFullYear(), prev.getMonth() + 1)
    return {
      range,
      label: `上个月（${prev.getFullYear()}年${prev.getMonth() + 1}月）`,
      confidence: 0.95,
      explicit: true,
    }
  }
  if (whole === '今年' || whole === '这一年') {
    return { range: yearRange(currentYear), label: `今年（${currentYear}年）`, confidence: 0.95, explicit: true }
  }
  if (whole === '去年') {
    return { range: yearRange(currentYear - 1), label: `去年（${currentYear - 1}年）`, confidence: 0.95, explicit: true }
  }

  // `Y年M月`（月份部分可选）
  if (match[1] !== undefined) {
    const year = Number(match[1])
    if (match[2] !== undefined) {
      const month = Number(match[2])
      if (month < 1 || month > 12) {
        return null
      }
      const range = monthRange(year, month)
      return { range, label: `${year}年${month}月`, confidence: 0.95, explicit: true }
    }
    return { range: yearRange(year), label: `${year}年`, confidence: 0.9, explicit: true }
  }

  // `M月`：目标月 ≤ 当前月取今年否则去年；跨年边界（1 月问 12 月）中置信。
  if (match[3] !== undefined) {
    const month = Number(match[3])
    if (month < 1 || month > 12) {
      return null
    }
    if (month <= currentMonth) {
      const range = monthRange(currentYear, month)
      return { range, label: `${currentYear}年${month}月`, confidence: 0.95, explicit: true }
    }
    const range = monthRange(currentYear - 1, month)
    const crossYearAmbiguous = currentMonth === 1
    return {
      range,
      label: `${currentYear - 1}年${month}月`,
      confidence: crossYearAmbiguous ? 0.7 : 0.9,
      explicit: true,
    }
  }
  return null
}

/** `YYYY-MM-DD` + 1 天（半开区间右端点）。非法输入返回 null。 */
export function nextDayKey(dayKey: string): string | null {
  const date = dayKeyToDate(dayKey)
  if (date === null) {
    return null
  }
  return toDayKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1))
}

/**
 * 覆盖区间的**最后一个自然月**（半开区间）。
 *
 * P0 的结果浮层按单月口径展示（/stats 与服务端都是单月窗口），跨月问法
 * （「最近三个月」「11月和12月对比」）取区间覆盖的最后一月——那是用户最想看的
 * 「最近」月份，并由浮层口径说明行如实标注实际统计区间。
 */
export function lastMonthOf(range: TimeRange): TimeRange | null {
  const dayBeforeEnd = dayKeyToDate(range.to)
  if (dayBeforeEnd === null) {
    return null
  }
  const last = new Date(dayBeforeEnd.getFullYear(), dayBeforeEnd.getMonth(), dayBeforeEnd.getDate() - 1)
  return monthRange(last.getFullYear(), last.getMonth() + 1)
}

/** 区间覆盖的自然月个数（「跨月如实说明」判据）。 */
export function spanMonthCount(range: TimeRange): number {
  return monthsWithin(range.from, range.to).length
}

/** 便捷版：取第一条解析结果（无时间词返回 null）。 */
export function parseTimeExpr(text: string, now: Date): ParsedTime | null {
  const list = parseTimeExprs(text, now)
  return list.length > 0 ? list[0] : null
}
