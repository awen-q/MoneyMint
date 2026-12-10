/**
 * 「问一问」查询编译（NlQuery → /stats 结构化参数，纯函数）
 *
 * 职责：把解析产物编译成 `/stats` 可消费的 URL 参数与视图配置，并对**非法槽位
 * 显式报错**（绝不让脏 from/to 静默漏到路由上——`filtersFromQuery` 的 DATE_RE
 * 会把非法值悄悄丢掉，等于「跳过去但没筛」）。
 *
 * URL 参数（product 定稿）：`from` / `to` / `scope` / `level` / `top` / `currency`；
 * `category` 为本实现的附加参数（viewConfig.categoryPrefix 透传，P0 的 /stats
 * 不消费，P1 分类过滤直接接上）。
 */
import type { NlQuery } from './types'

/** `GET /api/transactions?from=&to=` 同款日期参数（半开区间端点）。 */
export interface NlApiParams {
  from: string
  to: string
}

/** /stats 视图配置（P0 固定口径，P1 可扩展）。 */
export interface NlViewConfig {
  scope: 'all'
  level: 'category'
  top: number
  /** 币种（period.commodity 快照）；null = 使用统计页当前币种。 */
  currency: string | null
  /** 分类二级前缀；null = 不限分类。 */
  categoryPrefix: string | null
}

export type NlCompileResult =
  | { ok: true; apiParams: NlApiParams; viewConfig: NlViewConfig }
  | { ok: false; error: string }

/** `YYYY-MM-DD` 形状守门。 */
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** P0 固定 top N（与 /stats 分类环图 `categoryShares(..., 8, ...)` 同口径）。 */
export const NL_DEFAULT_TOP = 8

/**
 * 编译结果 → `/stats` URL query（product 定稿参数：from/to/scope/level/top/currency；
 * `category` 为附加参数，P0 的 /stats 不消费、P1 分类过滤直接接上）。
 */
export function statsQueryOf(
  apiParams: NlApiParams,
  viewConfig: NlViewConfig,
): Record<string, string> {
  const query: Record<string, string> = {
    from: apiParams.from,
    to: apiParams.to,
    scope: viewConfig.scope,
    level: viewConfig.level,
    top: String(viewConfig.top),
  }
  if (viewConfig.currency !== null && viewConfig.currency !== '') {
    query['currency'] = viewConfig.currency
  }
  if (viewConfig.categoryPrefix !== null && viewConfig.categoryPrefix !== '') {
    query['category'] = viewConfig.categoryPrefix
  }
  return query
}

/**
 * 编译查询。非法槽位返回 `{ ok: false, error }`，调用方按 low 档降级处理
 * （不发导航、不发请求）。
 */
export function compile(query: NlQuery, currency: string | null): NlCompileResult {
  if (!DAY_RE.test(query.range.from) || !DAY_RE.test(query.range.to)) {
    return { ok: false, error: '时间区间格式非法' }
  }
  // 半开区间校验：from 必须严格早于 to（同日区间为空集，同样拒绝）。
  if (query.range.from >= query.range.to) {
    return { ok: false, error: '时间区间为空' }
  }
  return {
    ok: true,
    apiParams: { from: query.range.from, to: query.range.to },
    viewConfig: {
      scope: 'all',
      level: 'category',
      top: NL_DEFAULT_TOP,
      currency,
      categoryPrefix: query.categoryPrefix,
    },
  }
}
