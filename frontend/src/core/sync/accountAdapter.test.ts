// @vitest-environment node
/**
 * 账户本地兜底适配器契约（批 1b / P0-2）
 *
 * 只测纯函数：哈希确定性、合成 id 的符号 / 范围 / 无碰撞、字段映射与空余额。
 * 不碰 store、不碰 IndexedDB、不碰网络。
 */
import { describe, expect, it } from 'vitest'

import {
  fnv1a32,
  isSyntheticId,
  localToAccountView,
  syntheticId,
} from './accountAdapter'
import type { LocalAccount } from './models'

/** 100 个互不相同的 uuid：本地 `loc-*` 与服务端 UUID 形态各半。 */
const UUID_POOL: string[] = Array.from({ length: 100 }, (_, index) =>
  index % 2 === 0
    ? `loc-${String(index).padStart(3, '0')}-${(index * 7919).toString(36)}`
    : `9f${(index * 104729).toString(16).padStart(6, '0')}-4c1a-4b2e-8d3f-${(index * 31)
        .toString(16)
        .padStart(12, '0')}`,
)

describe('fnv1a32：32 位无符号哈希', () => {
  it('空串返回偏移基 0x811c9dc5，结果恒为无符号 32 位整数', () => {
    expect(fnv1a32('')).toBe(0x811c9dc5)
    for (const uuid of UUID_POOL) {
      const value = fnv1a32(uuid)
      expect(Number.isInteger(value)).toBe(true)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(0xffffffff)
    }
  })

  it('确定性：同一输入任意次调用结果相同，不同输入彼此不同', () => {
    const first = UUID_POOL.map((uuid) => fnv1a32(uuid))
    const second = UUID_POOL.map((uuid) => fnv1a32(uuid))
    expect(second).toEqual(first)
    expect(new Set(first).size).toBe(UUID_POOL.length)
  })
})

describe('syntheticId：稳定合成负数 id', () => {
  it('恒为负整数、永不为 0 / -0，绝对值不超过 0x7fffffff', () => {
    for (const uuid of UUID_POOL) {
      const id = syntheticId(uuid)
      expect(Number.isSafeInteger(id)).toBe(true)
      expect(id).toBeLessThan(0)
      expect(Object.is(id, -0)).toBe(false)
      expect(Math.abs(id)).toBeLessThanOrEqual(0x7fffffff)
      expect(Math.abs(id)).toBeGreaterThanOrEqual(1)
    }
  })

  it('确定性：同一 uuid 多次派生完全一致', () => {
    for (const uuid of UUID_POOL.slice(0, 10)) {
      expect(syntheticId(uuid)).toBe(syntheticId(uuid))
      // 重新计算一次，模拟「刷新后重新派生」。
      expect(syntheticId(`${uuid}`)).toBe(syntheticId(String(uuid)))
    }
    expect(syntheticId('loc-abc')).toBe(syntheticId('loc-abc'))
  })

  it('100 个不同 uuid 无不碰撞（含空串边界）', () => {
    const ids = [...UUID_POOL, ''].map((uuid) => syntheticId(uuid))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('isSyntheticId 只认安全负整数', () => {
    expect(isSyntheticId(-1)).toBe(true)
    expect(isSyntheticId(syntheticId('loc-x'))).toBe(true)
    expect(isSyntheticId(0)).toBe(false)
    expect(isSyntheticId(-0)).toBe(false)
    expect(isSyntheticId(1)).toBe(false)
    expect(isSyntheticId(-1.5)).toBe(false)
    expect(isSyntheticId(Number.NaN)).toBe(false)
    expect(isSyntheticId(Number.NEGATIVE_INFINITY)).toBe(false)
    expect(isSyntheticId(Number.MAX_SAFE_INTEGER + 2)).toBe(false)
  })
})

describe('localToAccountView：字段映射', () => {
  const full: LocalAccount = {
    uuid: 'loc-food',
    name: 'Expenses:Food',
    display_name: '餐饮',
    type: 'Expenses',
    open_date: '2026-01-01',
    close_date: '2026-06-30',
    commodity_restriction: 'CNY',
    icon: '🍜',
    color: 'amber',
    parent_uuid: 'loc-expenses',
    sub_type: 'food',
    sort_order: 3,
  }

  it('全字段逐项映射，balances 为空对象（离线无余额快照）', () => {
    const view = localToAccountView(full)
    expect(view).toEqual({
      id: syntheticId('loc-food'),
      uuid: 'loc-food',
      name: 'Expenses:Food',
      display_name: '餐饮',
      type: 'Expenses',
      open_date: '2026-01-01',
      close_date: '2026-06-30',
      commodity_restriction: 'CNY',
      icon: '🍜',
      color: 'amber',
      parent_uuid: 'loc-expenses',
      sub_type: 'food',
      sort_order: 3,
      balances: {},
    })
    expect(Object.keys(view.balances ?? {})).toHaveLength(0)
  })

  it('最小字段：可选键不写入、sort_order 归 0、id 仍为负数', () => {
    const view = localToAccountView({
      uuid: 'loc-cash',
      name: 'Assets:Cash',
      type: 'Assets',
      open_date: '2026-01-01',
    })
    expect(view).toEqual({
      id: syntheticId('loc-cash'),
      uuid: 'loc-cash',
      name: 'Assets:Cash',
      type: 'Assets',
      open_date: '2026-01-01',
      sort_order: 0,
      balances: {},
    })
    expect('display_name' in view).toBe(false)
    expect('close_date' in view).toBe(false)
    expect('parent_uuid' in view).toBe(false)
  })

  it('未知 / 缺失类型收窄为 Assets，空串可选字段视为未设置', () => {
    const view = localToAccountView({
      uuid: 'loc-unknown',
      name: 'Whatever:Thing',
      type: 'NotAType',
      open_date: '2026-01-01',
      display_name: '',
      icon: '',
      sort_order: Number.NaN,
    })
    expect(view.type).toBe('Assets')
    expect(view.sort_order).toBe(0)
    expect('display_name' in view).toBe(false)
    expect('icon' in view).toBe(false)
  })

  it('纯函数：不修改入参（冻结对象可安全传入）', () => {
    const frozen: LocalAccount = Object.freeze({
      uuid: 'loc-frozen',
      name: 'Assets:Frozen',
      type: 'Assets',
      open_date: '2026-01-01',
      sort_order: 1,
    })
    const snapshot = JSON.stringify(frozen)
    const view = localToAccountView(frozen)
    expect(JSON.stringify(frozen)).toBe(snapshot)
    expect(view.id).toBe(syntheticId('loc-frozen'))
    expect(view).not.toBe(frozen)
  })
})
