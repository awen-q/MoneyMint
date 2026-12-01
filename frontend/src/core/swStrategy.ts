/**
 * Service Worker 导航请求的纯决策逻辑。
 *
 * 为什么单独成模块：`public/sw.js` 在 public 下按字节拷进 dist，不能 import TS，
 * 所以那里保留一份**同构的 ES2015 内联实现**；本模块把「给定缓存/网络状态该返回什么、
 * 是否写缓存」抽成可单测的纯函数，由 `swStrategy.test.ts` 钉住 5 种场景，
 * 并由同一测试文件对 sw.js 做源码契约断言，防止两份实现漂移。
 *
 * 本模块只被测试引用，不进入任何业务 import 链，因此对首屏 bundle 零影响。
 */

/** 决策输入：只关心壳缓存是否命中、网络响应是否成功（超时/异常一律视为 false）。 */
export interface NavigationInput {
  /** 是否命中 '/' 壳缓存。 */
  hasCached: boolean
  /** 网络响应是否 ok（200-299）；5xx/4xx/超时/异常均为 false。 */
  networkOk: boolean
}

/** 决策输出：响应来源、是否写壳缓存、是否需要后台再验证。 */
export interface NavigationDecision {
  /** 返回给浏览器的内容来源。 */
  source: 'cache' | 'network' | 'offline'
  /** 是否把这份网络响应写入壳缓存（仅 ok 才允许）。 */
  cacheFresh: boolean
  /** 是否需要在后台发起带超时的网络更新。 */
  revalidate: boolean
}

/**
 * 导航决策（stale-while-revalidate）。
 *
 * - 有缓存：立即返回缓存消灭白屏；网络成功才后台写缓存，失败静默。
 * - 无缓存 + 网络成功：直接返回并写缓存。
 * - 无缓存 + 超时/失败/5xx：返回离线 503，绝不写缓存。
 *
 * @param input 缓存与网络状态
 * @returns 响应来源及写缓存/再验证动作
 */
export function decideNavigation(input: NavigationInput): NavigationDecision {
  if (input.hasCached) {
    return { source: 'cache', cacheFresh: input.networkOk, revalidate: true }
  }
  if (input.networkOk) {
    return { source: 'network', cacheFresh: true, revalidate: false }
  }
  return { source: 'offline', cacheFresh: false, revalidate: false }
}

/**
 * 判断某个预缓存 URL 应落入哪个 CacheStorage（壳用 SHELL_CACHE，其余静态用 ASSET_CACHE）。
 * 与 sw.js install 分支的 `url === '/' ? shellCache : assetCache` 保持同构。
 *
 * @param url 清单中的 URL（壳恒为 '/'）
 * @returns 'shell' 或 'asset'
 */
export function cacheBucketFor(url: string): 'shell' | 'asset' {
  return url === '/' ? 'shell' : 'asset'
}
