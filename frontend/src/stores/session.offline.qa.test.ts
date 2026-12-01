// @vitest-environment jsdom
/**
 * 批 1a（P0-1）登录态离线续用——QA 独立补测
 *
 * 工程师自带用例覆盖了 8 条主干；本文件补验收矩阵里未覆盖的边界：
 * - AC4 下边界：6 天 23 小时（<7 天）必须仍按快照进入；
 * - AC3 的 403 / 428 分支（工程师只测了 500）；
 * - AC21 快照 ledgers 为空数组时的行为（能进入 / 账本如何兜底）；
 * - 快照损坏（非法 JSON）必须优雅退化为在线路径，不得抛错。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { ApiError } from '@/api/errors'
import type { LedgerView, UserInfo } from '@/api/types'
import {
  SESSION_SNAPSHOT_KEY,
  SESSION_SNAPSHOT_TTL_MS,
  readSessionSnapshot,
  writeSessionSnapshot,
} from '@/core/storage'
import { useSessionStore } from '@/stores/session'

const h = vi.hoisted(() => ({
  me: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  changePassword: vi.fn(),
  list: vi.fn(),
  setLedgerIdProvider: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  authApi: {
    login: h.login,
    me: h.me,
    logout: h.logout,
    changePassword: h.changePassword,
  },
  ledgerApi: { list: h.list },
  setLedgerIdProvider: h.setLedgerIdProvider,
}))

function makeUser(): UserInfo {
  return {
    id: 2,
    username: 'awen',
    display_name: '阿文',
    role: '',
    is_admin: false,
    must_change_password: false,
  }
}

function makeLedger(): LedgerView {
  return {
    id: 7,
    name: '测试账本',
    opening_date: '2026-01-01',
    role: 'owner',
    default_commodity: 'CNY',
  }
}

function seedSnapshot(authedAt: number, ledgers = [makeLedger()]): void {
  writeSessionSnapshot({
    user: {
      id: 2,
      username: 'awen',
      display_name: '阿文',
      is_admin: false,
      must_change_password: false,
    },
    ledgers: ledgers.map((ledger) => ({
      id: ledger.id,
      name: ledger.name,
      role: ledger.role,
      default_commodity: ledger.default_commodity,
      opening_date: ledger.opening_date,
    })),
    authedAt,
  })
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  h.me.mockReset()
  h.list.mockReset()
  h.login.mockReset()
  h.logout.mockReset()
  h.changePassword.mockReset()
  h.setLedgerIdProvider.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('AC4 有效期下边界', () => {
  it('6 天 23 小时（<7 天）+ 网络失败 → 仍然 authenticated + offline', async () => {
    const now = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockReturnValue(now)
    seedSnapshot(now - (6 * 24 * 60 * 60 * 1000 + 23 * 60 * 60 * 1000))
    h.me.mockRejectedValue(new ApiError(0, '网络错误'))

    const store = useSessionStore()
    expect(await store.bootstrap()).toBe(true)
    await flush()

    expect(store.status).toBe('authenticated')
    expect(store.isOffline).toBe(true)
    expect(store.ledgerId).toBe(7)
  })

  it('快照恰好等于 TTL 视为过期（>= 即失效）', async () => {
    const now = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockReturnValue(now)
    seedSnapshot(now - SESSION_SNAPSHOT_TTL_MS)
    h.me.mockRejectedValue(new ApiError(0, '网络错误'))

    const store = useSessionStore()
    expect(await store.bootstrap()).toBe(false)
    expect(store.status).toBe('guest')
    expect(readSessionSnapshot()).toBeNull()
  })
})

describe('AC3 非 401 一律不登出', () => {
  it('403 / 428 均保持 authenticated（只有 401 才登出）', async () => {
    seedSnapshot(Date.now() - 1000)
    h.me.mockRejectedValue(new ApiError(403, '无权访问'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()
    expect(store.status).toBe('authenticated')
    expect(store.isOffline).toBe(true)

    setActivePinia(createPinia())
    localStorage.clear()
    seedSnapshot(Date.now() - 1000)
    h.me.mockRejectedValue(new ApiError(428, '请先修改密码'))

    const store2 = useSessionStore()
    await store2.bootstrap()
    await flush()
    expect(store2.status).toBe('authenticated')
    expect(store2.isOffline).toBe(true)
  })
})

describe('AC21 快照 ledgers 为空数组', () => {
  it('仍进入 authenticated（不白屏不崩），ledgerId 归空、needsInvite=false', async () => {
    seedSnapshot(Date.now() - 1000, [])
    h.me.mockRejectedValue(new ApiError(0, '网络错误'))

    const store = useSessionStore()
    expect(await store.bootstrap()).toBe(true)
    await flush()

    expect(store.status).toBe('authenticated')
    expect(store.isOffline).toBe(true)
    expect(store.ledgers).toHaveLength(0)
    expect(store.ledgerId).toBeNull()
    // 终审 C-2：离线态一律不判「待邀请」——离线无法区分「没拿到」与「真没有」，
    // 误判会让有账本的用户看到「请联系 owner 邀请你」。此快照形态本身已不可达
    // （persistSnapshot 拒绝写入空清单），仅作脏数据防御；联网后 revalidate 会纠正。
    expect(store.needsInvite).toBe(false)
    expect(store.ledgerName).toBe('未选择账本')
    expect(store.defaultCommodity).toBe('CNY')
  })

  it('空账本快照 + 在线成功 → 以线上账本为准恢复', async () => {
    seedSnapshot(Date.now() - 1000, [])
    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockResolvedValue({ ledgers: [makeLedger()] })

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    expect(store.ledgers).toHaveLength(1)
    expect(store.ledgerId).toBe(7)
    expect(store.isOffline).toBe(false)
  })
})

describe('快照损坏：优雅退化', () => {  it('非法 JSON → 按无快照处理（在线失败则 guest，不抛错）', async () => {
    localStorage.setItem(SESSION_SNAPSHOT_KEY, '{not-json')
    h.me.mockRejectedValue(new ApiError(0, '网络错误'))

    const store = useSessionStore()
    expect(await store.bootstrap()).toBe(false)
    expect(store.status).toBe('guest')
  })

  it('白名单字段缺失（user 不含 is_admin）→ 视为损坏', async () => {
    localStorage.setItem(
      SESSION_SNAPSHOT_KEY,
      JSON.stringify({ user: { id: 2, username: 'awen' }, ledgers: [], authedAt: Date.now() }),
    )
    h.me.mockRejectedValue(new ApiError(0, '网络错误'))

    const store = useSessionStore()
    expect(await store.bootstrap()).toBe(false)
    expect(store.status).toBe('guest')
  })
})

describe('AC6 真实 localStorage dump', () => {
  it('登录响应带 token 也不落盘；全量键值无凭据字段', async () => {
    h.login.mockResolvedValue({ token: 'secret-token-xyz', user: makeUser() })
    h.list.mockResolvedValue({ ledgers: [makeLedger()] })

    const store = useSessionStore()
    await store.login('awen', 'pw')

    // 真实遍历 localStorage（不只快照单键），确保没有第二个凭据落点。
    const dump: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key === null) continue
      dump.push(`${key}=${localStorage.getItem(key) ?? ''}`)
    }
    const all = dump.join('\n')
    expect(all).toContain('fambean.session_snapshot')
    expect(all).not.toContain('secret-token-xyz')
    expect(all.toLowerCase()).not.toContain('"token"')
    expect(all.toLowerCase()).not.toContain('authorization')
    expect(all.toLowerCase()).not.toContain('"cookie"')
    // must_change_password 是合法字段，只禁带引号的密码键名。
    expect(all.toLowerCase()).not.toContain('"password"')
  })
})
