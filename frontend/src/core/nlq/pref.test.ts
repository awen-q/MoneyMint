/**
 * 偏好持久化回归（nlq T02）
 *
 * 覆盖：key 按 member_id、缺失 / 损坏 JSON 回退默认档 quiet、字段非法逐项
 * 守门、round-trip、setTier 不可变更新、exportState / importState 占位签名。
 * localStorage 以最小 mock 注入（Node 环境无全局 storage）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  exportState,
  importState,
  loadPref,
  NL_PREF_KEY_PREFIX,
  prefKey,
  savePref,
  setTier,
} from './pref'
import { defaultPrefState, type NlPrefState } from './types'

/** 最小 localStorage mock（与 core/storage 的 typeof 守卫对接）。 */
const backing = new Map<string, string>()

function installStorage(): void {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      return {
        getItem: (key: string): string | null => backing.get(key) ?? null,
        setItem: (key: string, value: string): void => {
          backing.set(key, value)
        },
        removeItem: (key: string): void => {
          backing.delete(key)
        },
        key: (index: number): string | null => Array.from(backing.keys())[index] ?? null,
        get length(): number {
          return backing.size
        },
        clear: (): void => {
          backing.clear()
        },
      }
    },
  })
}

beforeEach(() => {
  backing.clear()
  installStorage()
})

afterEach(() => {
  // 还原为无 storage（避免污染其它测试文件）。
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: undefined })
})

describe('prefKey', () => {
  it('key 按 member_id 组合（定稿前缀）', () => {
    expect(prefKey(42)).toBe(`${NL_PREF_KEY_PREFIX}42`)
    expect(prefKey('guest')).toBe(`${NL_PREF_KEY_PREFIX}guest`)
  })
})

describe('loadPref / savePref', () => {
  it('缺失 → 默认档 quiet', () => {
    expect(loadPref('nobody')).toEqual(defaultPrefState())
  })

  it('round-trip：写入后读回一致', () => {
    const state: NlPrefState = {
      tier: 'normal',
      dismissCount: 3,
      lastDismissAt: '2025-11-26',
      lastValidQueryAt: '2025-11-20',
      lastOpenAt: '2025-11-26',
      lastRhythmShownAt: null,
      lastRhythmWindowKey: '2025-11',
      lastReturnShownAt: '2025-11-25',
    }
    savePref('u1', state)
    expect(loadPref('u1')).toEqual(state)
  })

  it('JSON 损坏 → 回退默认档 quiet（不抛错）', () => {
    savePref('u2', defaultPrefState())
    localStorage.setItem(prefKey('u2'), '{not json!')
    expect(loadPref('u2')).toEqual(defaultPrefState())
  })

  it('字段非法（tier 越界）→ 回退默认档', () => {
    localStorage.setItem(prefKey('u3'), JSON.stringify({ tier: 'mega' }))
    expect(loadPref('u3').tier).toBe('quiet')
  })

  it('字段非法（负计数）→ 计数回退 0', () => {
    localStorage.setItem(prefKey('u4'), JSON.stringify({ tier: 'always', dismissCount: -2 }))
    expect(loadPref('u4').dismissCount).toBe(0)
  })

  it('字段非法（脏日期）→ 整体回退默认档', () => {
    localStorage.setItem(
      prefKey('u5'),
      JSON.stringify({ ...defaultPrefState(), lastOpenAt: '2025/11/26' }),
    )
    expect(loadPref('u5')).toEqual(defaultPrefState())
  })

  it('成员命名空间隔离', () => {
    savePref('a', { ...defaultPrefState(), tier: 'off' })
    savePref('b', defaultPrefState())
    expect(loadPref('a').tier).toBe('off')
    expect(loadPref('b').tier).toBe('quiet')
  })
})

describe('setTier', () => {
  it('换档返回新状态且不动计数', () => {
    const base = { ...defaultPrefState(), dismissCount: 2, lastDismissAt: '2025-11-26' }
    const next = setTier(base, 'always')
    expect(next.tier).toBe('always')
    expect(next.dismissCount).toBe(2)
    expect(base.tier).toBe('quiet')
  })
})

describe('exportState / importState（P1 占位）', () => {
  it('export 产出 JSON 串，import 校验后还原', () => {
    const state: NlPrefState = { ...defaultPrefState(), tier: 'normal', dismissCount: 1 }
    const json = exportState(state)
    expect(importState(json)).toEqual(state)
  })

  it('import 非法 JSON → null（不落盘）', () => {
    expect(importState('broken')).toBeNull()
  })

  it('import 非法字段 → null', () => {
    expect(importState(JSON.stringify({ tier: 'nope' }))).toBeNull()
  })
})
