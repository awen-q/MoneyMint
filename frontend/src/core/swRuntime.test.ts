// @vitest-environment node
/**
 * 独立验证：在 mock 的 ServiceWorkerGlobalScope 里**真正执行** public/sw.js。
 *
 * 工程师的 swStrategy.test.ts 只做纯函数 + 源码字符串断言，无法证明
 * 「有缓存时 respondWith 是否真的秒回」。本文件用 node:vm 加载 sw.js 原文，
 * 注入 caches / fetch / self / Request / Response 的最小实现，直接触发
 * install / fetch / message 事件，验证运行时行为（含后台再验证、降级、红线）。
 *
 * 注意：本模块不进入任何业务 import 链，对首屏 bundle 零影响。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

import { describe, expect, it, vi } from 'vitest'

const SW_SOURCE = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8')
const ORIGIN = 'https://fambean.buerya.cn'
const SHELL_CACHE = 'fambean-shell-v2'
const ASSET_CACHE = 'fambean-assets-v3'

type Listener = (event: any) => void
type FetchImpl = (req: any, init: any) => Promise<FakeResponse>

const realSetTimeout = globalThis.setTimeout

/** 只实现 sw.js 用到的 Response 表面：ok / status / clone / json。 */
class FakeResponse {
  readonly status: number
  readonly ok: boolean
  constructor(
    readonly body: string,
    init?: { status?: number },
  ) {
    this.status = init?.status ?? 200
    this.ok = this.status >= 200 && this.status < 300
  }
  clone(): FakeResponse {
    return new FakeResponse(this.body, { status: this.status })
  }
  async json(): Promise<unknown> {
    return JSON.parse(this.body)
  }
}

/** 相对 URL 按 SW 脚本地址（/sw.js）解析，与浏览器 ServiceWorkerGlobalScope 一致。 */
class FakeRequest {
  readonly url: string
  readonly method: string
  readonly mode: string
  readonly cache: string
  readonly signal?: AbortSignal
  constructor(
    input: string | FakeRequest,
    init?: { method?: string; mode?: string; cache?: string; signal?: AbortSignal },
  ) {
    const raw = typeof input === 'string' ? input : input.url
    this.url = new URL(raw, `${ORIGIN}/sw.js`).toString()
    this.method = init?.method ?? (typeof input === 'string' ? 'GET' : input.method)
    this.mode = init?.mode ?? (typeof input === 'string' ? 'cors' : input.mode)
    this.cache = init?.cache ?? (typeof input === 'string' ? 'default' : input.cache)
    this.signal = init?.signal ?? (typeof input === 'string' ? undefined : input.signal)
  }
}

function keyOf(input: string | FakeRequest): string {
  return new URL(typeof input === 'string' ? input : input.url, `${ORIGIN}/sw.js`).toString()
}

/** 最小 CacheStorage：add/addAll 走注入的 fetch，404 以 reject 表达（与真实 Cache.add 一致）。 */
class FakeCache {
  readonly store = new Map<string, FakeResponse>()
  constructor(private readonly fetchImpl: FetchImpl) {}
  async match(input: string | FakeRequest): Promise<FakeResponse | undefined> {
    return this.store.get(keyOf(input))
  }
  async put(input: string | FakeRequest, res: FakeResponse): Promise<void> {
    this.store.set(keyOf(input), res)
  }
  async add(input: string | FakeRequest): Promise<void> {
    const res = await this.fetchImpl(input, {})
    if (!res.ok) throw new Error(`cache.add ${res.status}`)
    await this.put(input, res)
  }
  async addAll(inputs: Array<string | FakeRequest>): Promise<void> {
    await Promise.all(inputs.map((item) => this.add(item)))
  }
}

function createSWEnv(fetchImpl: FetchImpl, options?: { fastTimeout?: boolean }) {
  const listeners: Record<string, Listener[]> = {}
  const cacheMap = new Map<string, FakeCache>()

  const caches = {
    async open(name: string): Promise<FakeCache> {
      let found = cacheMap.get(name)
      if (found === undefined) {
        found = new FakeCache(fetchImpl)
        cacheMap.set(name, found)
      }
      return found
    },
    async match(input: string | FakeRequest): Promise<FakeResponse | undefined> {
      for (const cache of cacheMap.values()) {
        const hit = await cache.match(input)
        if (hit !== undefined) return hit
      }
      return undefined
    },
    async keys(): Promise<string[]> {
      return [...cacheMap.keys()]
    },
    async delete(name: string): Promise<boolean> {
      return cacheMap.delete(name)
    },
  }

  const selfMock = {
    location: { origin: ORIGIN },
    addEventListener(type: string, fn: Listener): void {
      ;(listeners[type] ??= []).push(fn)
    },
    clients: { claim: vi.fn(async () => undefined) },
    skipWaiting: vi.fn(),
  }

  // 把 4s 导航超时压缩到 2ms，避免单测真等 4 秒；其余 timer 保持真实。
  const context = {
    self: selfMock,
    caches,
    fetch: fetchImpl,
    Request: FakeRequest,
    Response: FakeResponse,
    URL,
    AbortController,
    setTimeout: (fn: () => void, ms: number) =>
      realSetTimeout(fn, options?.fastTimeout === true && ms === 4000 ? 2 : ms),
    clearTimeout: globalThis.clearTimeout,
    console,
  }
  runInNewContext(SW_SOURCE, context)

  const fire = (type: string, event: any): void => {
    for (const fn of listeners[type] ?? []) fn(event)
  }
  const navigate = (url = `${ORIGIN}/`): Promise<FakeResponse> => {
    const holder: { p: Promise<FakeResponse> | null } = { p: null }
    fire('fetch', {
      request: new FakeRequest(url, { mode: 'navigate' }),
      respondWith: (p: Promise<FakeResponse>) => {
        holder.p = p
      },
    })
    return holder.p!
  }
  const install = (): Promise<void> => {
    const holder: { p: Promise<void> | null } = { p: null }
    fire('install', {
      waitUntil: (p: Promise<void>) => {
        holder.p = p
      },
    })
    return holder.p!
  }
  // 惰性取 cache：从未 open 说明 sw.js 根本没写缓存（降级路径的正确表现），
  // 这里补建一个空 cache 便于断言「0 条记录」，不改变被测行为。
  const shell = async (): Promise<FakeCache> => caches.open(SHELL_CACHE)
  const assets = async (): Promise<FakeCache> => caches.open(ASSET_CACHE)
  const sleep = (ms: number): Promise<void> =>
    new Promise((done) => realSetTimeout(done, ms))

  return { caches, selfMock, fire, navigate, install, shell, assets, sleep }
}

const ok = (body: string): FakeResponse => new FakeResponse(body, { status: 200 })
const fail = (status: number): FakeResponse => new FakeResponse('ERR', { status })

describe('sw.js 运行时：导航 stale-while-revalidate', () => {
  it('有缓存 + 网络慢：respondWith 秒回旧壳，后台再验证后写新壳', async () => {
    let release: (r: FakeResponse) => void = () => undefined
    const pending = new Promise<FakeResponse>((done) => {
      release = done
    })
    const urls: string[] = []
    const env = createSWEnv(async (req) => {
      urls.push(keyOf(req))
      return pending
    })

    await env.caches.open(SHELL_CACHE).then((c) => c.put('/', ok('OLD-SHELL')))

    const nav = env.navigate()
    const verdict = await Promise.race([
      nav.then((value) => ({ kind: 'done' as const, value })),
      new Promise<{ kind: 'timeout' }>((done) =>
        realSetTimeout(() => done({ kind: 'timeout' }), 150),
      ),
    ])
    // 这是「秒回」的硬证据：150ms 内必须落定，且内容来自缓存。
    expect(verdict.kind).toBe('done')
    if (verdict.kind === 'done') expect(verdict.value.body).toBe('OLD-SHELL')
    // 后台再验证确实发起了（不是把 fetch 省掉）。
    expect(urls).toHaveLength(1)

    release(ok('NEW-SHELL'))
    await env.sleep(20)
    expect((await env.shell()).store.get(`${ORIGIN}/`)?.body).toBe('NEW-SHELL')
  })

  it('有缓存 + 网络 5xx：秒回旧壳且不写缓存（错误页不污染）', async () => {
    const env = createSWEnv(async () => fail(503))
    await env.caches.open(SHELL_CACHE).then((c) => c.put('/', ok('OLD-SHELL')))

    const nav = await env.navigate()
    expect(nav.body).toBe('OLD-SHELL')
    await env.sleep(10)
    expect((await env.shell()).store.get(`${ORIGIN}/`)?.body).toBe('OLD-SHELL')
  })

  it('无缓存 + 网络 200：返回网络响应并写入壳缓存', async () => {
    const env = createSWEnv(async () => ok('FRESH'))
    const nav = await env.navigate()
    expect(nav.body).toBe('FRESH')
    expect((await env.shell()).store.get(`${ORIGIN}/`)?.body).toBe('FRESH')
  })

  it('无缓存 + 4s 超时：返回 503 且不写缓存', async () => {
    const env = createSWEnv(
      async (_req, init) =>
        new Promise<FakeResponse>((_done, reject) => {
          const signal = init?.signal as AbortSignal | undefined
          signal?.addEventListener?.('abort', () => reject(new Error('aborted')))
        }),
      { fastTimeout: true },
    )
    const nav = await env.navigate()
    expect(nav.status).toBe(503)
    expect((await env.shell()).store.size).toBe(0)
  })

  it('无缓存 + 网络 5xx：返回 503 且不写缓存', async () => {
    const env = createSWEnv(async () => fail(500))
    const nav = await env.navigate()
    expect(nav.status).toBe(503)
    expect((await env.shell()).store.size).toBe(0)
  })
})

describe('sw.js 运行时：install 预缓存与降级', () => {
  it('清单预缓存：单个资源 404 不阻断其他资源、也不让 install 失败', async () => {
    const env = createSWEnv(async (req) => {
      const url = keyOf(req)
      if (url.endsWith('/precache-manifest.json')) {
        return ok(JSON.stringify(['/', './assets/index-abc.js', './assets/missing.js']))
      }
      if (url.endsWith('/assets/missing.js')) return fail(404)
      return ok(`BODY:${url}`)
    })

    await expect(env.install()).resolves.toBeUndefined()
    expect((await env.shell()).store.get(`${ORIGIN}/`)?.body).toContain('/')
    expect((await env.assets()).store.get(`${ORIGIN}/assets/index-abc.js`)?.body).toBe(
      `BODY:${ORIGIN}/assets/index-abc.js`,
    )
    expect((await env.assets()).store.has(`${ORIGIN}/assets/missing.js`)).toBe(false)
  })

  it.each([
    ['清单 fetch 抛错', async () => Promise.reject(new Error('offline'))],
    ['清单返回 500', async () => fail(500)],
  ])('%s → 降级为 addAll([\"/\"])，只缓存壳', async (_label, manifestFetch) => {
    const env = createSWEnv(async (req) => {
      if (keyOf(req).endsWith('/precache-manifest.json')) return manifestFetch()
      return ok('SHELL')
    })
    await expect(env.install()).resolves.toBeUndefined()
    expect((await env.shell()).store.get(`${ORIGIN}/`)?.body).toBe('SHELL')
    expect([...(await env.assets()).store.keys()]).toHaveLength(0)
  })

  it('清单条目全非法（["",123,null]）→ 降级为只缓存壳', async () => {
    const env = createSWEnv(async (req) => {
      if (keyOf(req).endsWith('/precache-manifest.json')) {
        return ok(JSON.stringify(['', 123, null]))
      }
      return ok('SHELL')
    })
    await expect(env.install()).resolves.toBeUndefined()
    expect((await env.shell()).store.get(`${ORIGIN}/`)?.body).toBe('SHELL')
    expect((await env.assets()).store.size).toBe(0)
  })
})

describe('sw.js 运行时：红线', () => {
  it('/api/* 完全不拦截（不调用 respondWith）', () => {
    const env = createSWEnv(async () => ok('api'))
    let intercepted = false
    env.fire('fetch', {
      request: new FakeRequest(`${ORIGIN}/api/ledgers`, { mode: 'cors' }),
      respondWith: () => {
        intercepted = true
      },
    })
    expect(intercepted).toBe(false)
  })

  it('skipWaiting 仅在收到 SKIP_WAITING 消息时触发', () => {
    const env = createSWEnv(async () => ok('x'))
    env.fire('message', { data: 'IGNORED' })
    expect(env.selfMock.skipWaiting).not.toHaveBeenCalled()
    env.fire('message', { data: 'SKIP_WAITING' })
    expect(env.selfMock.skipWaiting).toHaveBeenCalledTimes(1)
  })
})
