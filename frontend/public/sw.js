/**
 * FamBean Service Worker（批 5，E-04 / AC-26 / AC-35 / AC-36）
 *
 * 铁律：**只缓存应用壳与静态资源，API 响应一律不缓存**——本地真相源是
 * IndexedDB（core/sync），缓存 API 响应会与同步协议打架。
 * - `/api/*` 完全不拦截（网络直连；API 响应永不进缓存，与同步协议互不干扰）；
 * - 导航请求：stale-while-revalidate——有缓存壳**立即返回**（消灭冷启白屏），
 *   后台带 4s 超时更新；只有 res.ok 才写缓存，5xx 错误页绝不污染壳；
 * - `/assets/*`（Vite 哈希文件名，不可变）与其余同源静态：cache-first；
 * - install：按构建期生成的 ./precache-manifest.json 预缓存首屏全量资源
 *   （含带 hash 的 entry JS/CSS），单项失败不阻断安装，清单缺失时降级为只缓存壳；
 * - 更新流程：新 SW 安装后**不自动 skipWaiting**（不得打断正在录入的记账，
 *   AC-35 / S-A02），postMessage 通知页面出「有新版本」提示，用户确认后才
 *   skipWaiting + 刷新。
 *
 * 兼容基线 iOS 14.8（Safari 14）：只用 async/await、AbortController、Promise.all
 * 等基础 API，不引入 importScripts 或新依赖。
 */
// v2（2026-11-13）：全站图标由 Flutter 默认图换成豆子图，文件名未变但内容变了；
// cache-first 下老客户端会一直命中旧图标，故整体升版让 activate 清掉旧缓存。
// v3（2026-11-17）：豆子图标换暖纸墨绿底（配色对齐 0.6.0 暖纸账本），文件名仍不变，
// 同理仅升资源缓存版本；应用壳（'/'）内容未变，shell 版本不动。
const SHELL_CACHE = 'fambean-shell-v2'
const ASSET_CACHE = 'fambean-assets-v3'
/** 导航网络等待上限：Cloudflare 远端 colo TTFB 1.3~1.7s，4s 后不再让用户盯白屏。 */
const NAV_TIMEOUT_MS = 4000
/** 构建期由 vite.config.ts 插件生成的首屏资源清单（位于 dist 根）。 */
const PRECACHE_MANIFEST = './precache-manifest.json'

/**
 * 离线兜底响应：与改造前逐字保持一致（无缓存壳时给可诊断的 503）。
 * @param {string} message 提示文案
 * @returns {Response} 503 响应
 */
function offlineResponse(message) {
  return new Response(message, {
    status: 503,
    headers: { 'Content-Type': 'text/plain' },
  })
}

/**
 * 带超时的 fetch：超时 / 网络异常统一返回 null，由调用方决定是否写缓存。
 * Safari 14 支持 AbortController；万一缺失则退化为无超时 fetch（仍不写坏壳）。
 * timer 在 finally 中无条件清理，避免后台更新挂住计时器。
 *
 * @param {Request|string} req 导航请求或资源 URL
 * @param {number} timeoutMs 超时毫秒数
 * @returns {Promise<Response|null>} 网络响应或 null
 */
async function fetchWithTimeout(req, timeoutMs) {
  let timer = null
  try {
    if (typeof AbortController === 'undefined') {
      return await fetch(req)
    }
    const controller = new AbortController()
    timer = setTimeout(() => controller.abort(), timeoutMs)
    return await fetch(req, { signal: controller.signal })
  } catch (err) {
    return null
  } finally {
    if (timer !== null) {
      clearTimeout(timer)
    }
  }
}

/**
 * 后台再验证：仅在响应 ok 时写壳缓存；失败静默（前台早已返回缓存）。
 * 这是 stale-while-revalidate 的 revalidate 半边，绝不可阻塞 respondWith。
 *
 * @param {Request} req 导航请求
 * @returns {Promise<void>} 更新完成（或静默失败）
 */
async function revalidateShell(req) {
  const fresh = await fetchWithTimeout(req, NAV_TIMEOUT_MS)
  if (fresh === null || !fresh.ok) {
    return
  }
  const cache = await caches.open(SHELL_CACHE)
  await cache.put('/', fresh.clone())
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE)
      let urls = null
      try {
        // 清单 fetch 同样带超时：半死网络下不能让新 SW 卡在 install 永不激活。
        // no-store：避免拿到上一版 SW 留在 HTTP 缓存里的陈旧清单。
        const manifestReq = new Request(PRECACHE_MANIFEST, { cache: 'no-store' })
        const res = await fetchWithTimeout(manifestReq, NAV_TIMEOUT_MS)
        if (res !== null && res.ok) {
          const parsed = await res.json()
          if (Array.isArray(parsed) && parsed.length > 0) {
            urls = parsed.filter((url) => typeof url === 'string' && url.length > 0)
          }
        }
      } catch (err) {
        // 清单缺失 / JSON 损坏：保持改造前行为，只缓存应用壳。
      }
      if (urls === null || urls.length === 0) {
        await shellCache.addAll(['/'])
        return
      }
      const assetCache = await caches.open(ASSET_CACHE)
      // 单个资源 404 / 网络抖动不得让整个 install 失败：逐项吞掉再并发等待。
      await Promise.all(
        urls.map((url) => {
          const target = url === '/' ? shellCache : assetCache
          return target.add(url).catch(() => undefined)
        }),
      )
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      await Promise.all(
        names
          .filter((n) => n !== SHELL_CACHE && n !== ASSET_CACHE)
          .map((n) => caches.delete(n)),
      )
      // 无旧客户端接管需求：等待下一次导航自然使用新 SW。
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING' && self.skipWaiting !== undefined) {
    self.skipWaiting()
  }
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  // AC-36：API 响应绝不拦截（本地真相源是 IndexedDB，缓存 API 会与同步协议打架）。
  if (url.pathname.startsWith('/api/')) return

  // 导航：stale-while-revalidate。
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cached = await caches.match('/')
        if (cached !== undefined) {
          // 有壳立即返回——冷启白屏的根治点；更新放后台，绝不 await。
          revalidateShell(req).catch(() => undefined)
          return cached
        }
        // 无壳（首次安装 / 缓存被系统回收）：最多等 4s 网络。
        const fresh = await fetchWithTimeout(req, NAV_TIMEOUT_MS)
        if (fresh !== null && fresh.ok) {
          const cache = await caches.open(SHELL_CACHE)
          await cache.put('/', fresh.clone())
          return fresh
        }
        // 等待期间可能已被后台更新写入，再查一次缓存才落 503。
        const fallback = await caches.match('/')
        return fallback !== undefined ? fallback : offlineResponse('离线且无缓存壳')
      })(),
    )
    return
  }

  // 哈希命名的构建产物与其余同源静态：cache-first（保持原样）。
  event.respondWith(
    (async () => {
      const cached = await caches.match(req)
      if (cached !== undefined) return cached
      try {
        const fresh = await fetch(req)
        if (fresh.ok) {
          const cache = await caches.open(ASSET_CACHE)
          cache.put(req, fresh.clone())
        }
        return fresh
      } catch {
        return new Response('离线且无缓存资源', { status: 503 })
      }
    })(),
  )
})
