// @vitest-environment node
/**
 * 账户来源判定契约（P1 / T01）
 *
 * 重点守两条防线：
 * 1. 判定表四行逐行覆盖，`network = []` 与 `unavailable` 绝不混淆；
 * 2. `loadAccountsWithFallback` 任何异常都吞掉，返回 `unavailable` 而不是抛出。
 */
import type { AccountView } from '@/api/types'
import { syntheticId } from '@/core/sync/accountAdapter'
import type { LocalAccount } from '@/core/sync/models'
import { describe, expect, it, vi } from 'vitest'

import {
  cachedToAccountViews,
  decideAccountSource,
  findAccountByUuid,
  inferAccountType,
  loadAccountsWithFallback,
  parseDetailLocator,
} from './accountFallback'

function view(uuid: string, id = 1): AccountView {
  return {
    id,
    uuid,
    name: `Assets:${uuid}`,
    type: 'Assets',
    open_date: '2026-01-01',
    sort_order: 0,
    balances: { CNY: '100.00' },
  }
}

function local(uuid: string, name = `Assets:${uuid}`): LocalAccount {
  return { uuid, name, type: 'Assets', open_date: '2026-01-01' }
}

describe('decideAccountSource：判定表四行', () => {
  it('network 为数组（含 []）→ network，权威且余额可信，缓存 / 内存一律忽略', () => {
    for (const rows of [[], [view('srv-1', 7)]]) {
      const result = decideAccountSource({
        networkAccounts: rows,
        cachedAccounts: [local('loc-1')],
        memoryAccounts: [view('mem-1', 9)],
        isOffline: false,
      })
      expect(result.state).toBe('network')
      expect(result.accounts).toEqual(rows)
      expect(result.trusted).toBe(true)
      expect(result.localOnly).toBe(false)
      expect(result.balancesTrusted).toBe(true)
    }
  })

  it('network=null + 非空 cache → cache_local，本地镜像不授信余额', () => {
    const result = decideAccountSource({
      networkAccounts: null,
      cachedAccounts: [local('loc-1', 'Assets:Cash')],
      memoryAccounts: [view('mem-1', 9)],
      isOffline: true,
    })
    expect(result.state).toBe('cache_local')
    expect(result.accounts).toHaveLength(1)
    expect(result.accounts[0]?.uuid).toBe('loc-1')
    expect(result.trusted).toBe(false)
    expect(result.localOnly).toBe(true)
    expect(result.balancesTrusted).toBe(false)
  })

  it('network=null + 空 cache + 非空 memory → stale，内存快照仅作展示', () => {
    const memory = [view('mem-1', 9)]
    const result = decideAccountSource({
      networkAccounts: null,
      cachedAccounts: [],
      memoryAccounts: memory,
      isOffline: false,
    })
    expect(result.state).toBe('stale')
    expect(result.accounts).toEqual(memory)
    expect(result.trusted).toBe(false)
    expect(result.localOnly).toBe(true)
    expect(result.balancesTrusted).toBe(false)
  })

  it('network=null + 空 cache + 空 memory → unavailable，是可重试失败态', () => {
    const result = decideAccountSource({
      networkAccounts: null,
      cachedAccounts: [],
      memoryAccounts: [],
      isOffline: true,
    })
    expect(result.state).toBe('unavailable')
    expect(result.accounts).toEqual([])
    expect(result.trusted).toBe(false)
    expect(result.localOnly).toBe(false)
    expect(result.balancesTrusted).toBe(false)
  })

  it('network=[] 是真空态，unavailable 绝不伪装成空态', () => {
    const empty = decideAccountSource({
      networkAccounts: [],
      cachedAccounts: [local('loc-1')],
      memoryAccounts: [view('mem-1')],
      isOffline: false,
    })
    const failed = decideAccountSource({
      networkAccounts: null,
      cachedAccounts: [],
      memoryAccounts: [],
      isOffline: true,
    })
    expect(empty.accounts).toEqual([])
    expect(failed.accounts).toEqual([])
    expect(empty.state).not.toBe(failed.state)
    expect(empty.trusted).toBe(true)
    expect(failed.trusted).toBe(false)
    expect(empty.balancesTrusted).toBe(true)
    expect(failed.balancesTrusted).toBe(false)
  })
})

describe('cachedToAccountViews：复用适配器 + 双去重', () => {
  it('调用 localToAccountView 的字段映射，id 恒为合成负数且余额为空', () => {
    const views = cachedToAccountViews([local('loc-cash', 'Assets:Cash')])
    expect(views).toHaveLength(1)
    expect(views[0]).toEqual({
      id: syntheticId('loc-cash'),
      uuid: 'loc-cash',
      name: 'Assets:Cash',
      type: 'Assets',
      open_date: '2026-01-01',
      sort_order: 0,
      balances: {},
    })
    expect(views[0]?.id).toBeLessThan(0)
    expect(views[0]?.balances).toEqual({})
  })

  it('同一 uuid 的脏数据只保留第一行（uuid / 合成 id 双键去重）', () => {
    const views = cachedToAccountViews([
      local('loc-dup', 'Assets:First'),
      local('loc-dup', 'Assets:Second'),
      local('loc-other', 'Assets:Other'),
    ])
    expect(views).toHaveLength(2)
    expect(views.map((item) => item.uuid)).toEqual(['loc-dup', 'loc-other'])
    expect(views[0]?.name).toBe('Assets:First')
    expect(new Set(views.map((item) => item.id)).size).toBe(2)
  })

  it('空入参返回空数组，不抛错', () => {
    expect(cachedToAccountViews([])).toEqual([])
  })
})

describe('findAccountByUuid', () => {
  it('按 uuid 命中；空 uuid 与未命中返回 null', () => {
    const rows = [view('uuid-a', 1), view('uuid-b', 2)]
    expect(findAccountByUuid(rows, 'uuid-b')?.id).toBe(2)
    expect(findAccountByUuid(rows, '')).toBeNull()
    expect(findAccountByUuid(rows, 'missing')).toBeNull()
  })
})

describe('inferAccountType：白名单与回退', () => {
  it('首个冒号前段命中五大类', () => {
    expect(inferAccountType('Assets:Cash:Wallet')).toBe('Assets')
    expect(inferAccountType('Liabilities:Card')).toBe('Liabilities')
    expect(inferAccountType('Equity:Opening')).toBe('Equity')
    expect(inferAccountType('Income:Salary')).toBe('Income')
    expect(inferAccountType('Expenses:Food')).toBe('Expenses')
  })

  it('未知前缀 / 空串 / 无冒号未知词回退 Assets', () => {
    expect(inferAccountType('Unknown:Thing')).toBe('Assets')
    expect(inferAccountType('assets:Cash')).toBe('Assets')
    expect(inferAccountType('')).toBe('Assets')
    expect(inferAccountType('Nope')).toBe('Assets')
  })
})

describe('loadAccountsWithFallback：注入式加载不抛错', () => {
  const offline = (): boolean => true

  it('网络成功（含 []）直接定案，不读缓存', async () => {
    const readCache = vi.fn().mockResolvedValue([local('loc-1')])
    const result = await loadAccountsWithFallback(
      vi.fn().mockResolvedValue([]),
      readCache,
      () => [view('mem-1')],
      offline,
    )
    expect(result.state).toBe('network')
    expect(result.accounts).toEqual([])
    expect(readCache).not.toHaveBeenCalled()
  })

  it('网络抛错 → 读 IDB 镜像 → cache_local', async () => {
    const result = await loadAccountsWithFallback(
      vi.fn().mockRejectedValue(new Error('offline')),
      vi.fn().mockResolvedValue([local('loc-1', 'Assets:Cash')]),
      () => [view('mem-1')],
      offline,
    )
    expect(result.state).toBe('cache_local')
    expect(result.accounts[0]?.uuid).toBe('loc-1')
    expect(result.trusted).toBe(false)
  })

  it('网络抛错 + 缓存为空 + 内存有快照 → stale', async () => {
    const result = await loadAccountsWithFallback(
      vi.fn().mockRejectedValue(new Error('offline')),
      vi.fn().mockResolvedValue([]),
      () => [view('mem-1', 9)],
      offline,
    )
    expect(result.state).toBe('stale')
    expect(result.accounts[0]?.uuid).toBe('mem-1')
  })

  it('网络抛错 + 缓存读取抛错 → unavailable，不抛给调用方', async () => {
    const result = await loadAccountsWithFallback(
      vi.fn().mockRejectedValue(new Error('offline')),
      vi.fn().mockRejectedValue(new Error('idb closed')),
      () => [view('mem-1')],
      offline,
    )
    expect(result.state).toBe('unavailable')
    expect(result.accounts).toEqual([])
  })

  it('内存快照 / 离线判定本身抛错也不外溢', async () => {
    const result = await loadAccountsWithFallback(
      vi.fn().mockRejectedValue(new Error('offline')),
      vi.fn().mockResolvedValue([]),
      () => {
        throw new Error('broken getter')
      },
      () => {
        throw new Error('broken offline flag')
      },
    )
    expect(result.state).toBe('unavailable')
  })
})

describe('parseDetailLocator：详情页定位器（追加）', () => {
  it('正整数 id 优先于 uuid，现有链接行为不变', () => {
    expect(parseDetailLocator('42', 'uuid-x', '7')).toEqual({ kind: 'id', value: 42 })
    expect(parseDetailLocator(42, undefined, undefined)).toEqual({ kind: 'id', value: 42 })
    expect(parseDetailLocator(undefined, 'uuid-x', '7', 'uuid-y')).toEqual({
      kind: 'id',
      value: 7,
    })
  })

  it('负数 id 被拦截：有 uuid 走 uuid，无 uuid 返回 null', () => {
    expect(parseDetailLocator('-5', 'uuid-x', '-9')).toEqual({ kind: 'uuid', value: 'uuid-x' })
    expect(parseDetailLocator(-5, undefined, undefined)).toBeNull()
    expect(parseDetailLocator(undefined, undefined, '-9')).toBeNull()
    // 第四参是非空 uuid 字符串时按 uuid 解析；负数只在 id 位被拦截。
    expect(parseDetailLocator(undefined, undefined, '-9', '-10')).toEqual({
      kind: 'uuid',
      value: '-10',
    })
  })

  it('id 缺失 / 非法时回退 queryUuid', () => {
    expect(parseDetailLocator(undefined, 'uuid-only', undefined)).toEqual({
      kind: 'uuid',
      value: 'uuid-only',
    })
    expect(parseDetailLocator('nope', 'loc-abc', '0')).toEqual({
      kind: 'uuid',
      value: 'loc-abc',
    })
  })

  it('两者皆无 → null', () => {
    expect(parseDetailLocator(undefined, undefined, undefined)).toBeNull()
    expect(parseDetailLocator('abc', '   ', 'not-a-number')).toBeNull()
  })

  it('保留的 /accounts/u/:uuid 路由：routeParamUuid 可解析 UUID 与 loc-*', () => {
    const serverUuid = '9f0a1b2c-4c1a-4b2e-8d3f-000000000000'
    expect(parseDetailLocator(undefined, undefined, undefined, serverUuid)).toEqual({
      kind: 'uuid',
      value: serverUuid,
    })
    expect(parseDetailLocator(undefined, undefined, undefined, 'loc-abc')).toEqual({
      kind: 'uuid',
      value: 'loc-abc',
    })
  })
})
