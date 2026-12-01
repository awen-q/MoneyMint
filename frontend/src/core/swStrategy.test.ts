// @vitest-environment node
/**
 * SW 导航决策单测 + public/sw.js 源码契约断言。
 *
 * sw.js 在 public 下独立运行（不能 import src），所以：
 * ① 行为本体由本文件对 decideNavigation 的 5 个场景钉住；
 * ② sw.js 的同构内联实现由下面的契约断言钉住关键结构，防止两边漂移。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { cacheBucketFor, decideNavigation } from './swStrategy'

describe('导航决策：stale-while-revalidate', () => {
  it('有缓存 + 网络成功 → 立即返回缓存，后台写缓存', () => {
    expect(decideNavigation({ hasCached: true, networkOk: true })).toEqual({
      source: 'cache',
      cacheFresh: true,
      revalidate: true,
    })
  })

  it('有缓存 + 网络 5xx → 不写缓存，仍返回缓存', () => {
    expect(decideNavigation({ hasCached: true, networkOk: false })).toEqual({
      source: 'cache',
      cacheFresh: false,
      revalidate: true,
    })
  })

  it('无缓存 + 网络成功 → 返回网络响应并写缓存', () => {
    expect(decideNavigation({ hasCached: false, networkOk: true })).toEqual({
      source: 'network',
      cacheFresh: true,
      revalidate: false,
    })
  })

  it('无缓存 + 超时 → 返回 503（offline），不写缓存', () => {
    expect(decideNavigation({ hasCached: false, networkOk: false })).toEqual({
      source: 'offline',
      cacheFresh: false,
      revalidate: false,
    })
  })

  it('无缓存 + 网络 5xx → 不写缓存（offline），与超时同判', () => {
    const from5xx = decideNavigation({ hasCached: false, networkOk: false })
    expect(from5xx.cacheFresh).toBe(false)
    expect(from5xx.source).toBe('offline')
  })
})

describe('预缓存落桶', () => {
  it('壳恒为 / → shell，其余相对路径 → asset', () => {
    expect(cacheBucketFor('/')).toBe('shell')
    expect(cacheBucketFor('./assets/index-abc.js')).toBe('asset')
    expect(cacheBucketFor('./manifest.json')).toBe('asset')
  })
})

describe('public/sw.js 源码契约（与纯函数同构，防漂移）', () => {
  // Windows 换行归一化后断言，避免 CRLF 影响逐行匹配。
  const source = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8').replace(/\r\n/g, '\n')

  it('导航先查壳缓存并立即返回（SWR 而非 network-first await）', () => {
    expect(source).toMatch(/caches\.match\('\/'\)/)
    expect(source).toMatch(/if \(cached !== undefined\)/)
    expect(source).toContain('revalidateShell')
    // 旧缺陷：导航分支先 await fetch 再返回。用切片断言顺序：必须先查缓存并返回，
    // 才允许出现网络响应直返（无缓存分支）；定长窗口正则太脆弱，故不用。
    const navStart = source.indexOf("if (req.mode === 'navigate')")
    const navEnd = source.indexOf('// 哈希命名的构建产物')
    const navBranch = source.slice(navStart, navEnd)
    expect(navBranch).not.toBe('')
    expect(navBranch.indexOf("caches.match('/')")).toBeLessThan(navBranch.indexOf('return fresh'))
  })

  it('fresh.ok 守卫：5xx/4xx 绝不写壳缓存', () => {
    expect(source).toMatch(/!fresh\.ok/)
    expect(source).toMatch(/cache\.put\('\/', fresh\.clone\(\)\)/)
  })

  it('4s 超时：AbortController + setTimeout + finally 清 timer', () => {
    expect(source).toContain('NAV_TIMEOUT_MS = 4000')
    expect(source).toContain('AbortController')
    expect(source).toContain('controller.abort()')
    expect(source).toContain('clearTimeout(timer)')
    expect(source).toContain('finally')
  })

  it('install 按构建期清单预缓存，单项失败不阻断，缺清单降级只缓存壳', () => {
    expect(source).toContain('./precache-manifest.json')
    expect(source).toContain("addAll(['/'])")
    expect(source).toContain('.catch(')
    expect(source).toContain('Promise.all(')
  })

  it('/api/* 不拦截铁律与静态 cache-first 均未改', () => {
    expect(source).toContain("if (url.pathname.startsWith('/api/')) return")
    expect(source).toContain('if (fresh.ok) {')
    expect(source).toContain('ASSET_CACHE')
  })

  it('skipWaiting 仍只在收到消息时触发，install 不自动打断录入', () => {
    expect(source).toContain("event.data === 'SKIP_WAITING'")
    expect(source).not.toMatch(/event\.waitUntil\(\s*self\.skipWaiting\(\)/)
  })
})
