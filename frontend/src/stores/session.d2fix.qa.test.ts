// @vitest-environment jsdom
/**
 * D2 复验：/api/ledgers 非 401 失败时，会话快照必须保持原样。
 *
 * 上一轮 QA 实测的缺陷：me 成功 + list 500 → offline=false、ledgers=[]、
 * 快照被改写为 ledgers:[]。本文件独立复现并断言修复后的四项：
 * ① offline=true ② ledgers 仍为快照那条 ③ 快照 raw **逐字节未变**
 * ④ needsInvite=false；另验 401 分支未被改坏、0 账本用户的空清单防护副作用、
 * 以及 D3 修复后的三态契约：428 → offline=false（不写快照）、5xx/网络 → offline=true
 * （无快照路径同样 offline=true，便于 handleOnline 静默重校验）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { ApiError } from '@/api/errors'
import type { LedgerView, UserInfo } from '@/api/types'
import {
  SESSION_SNAPSHOT_KEY,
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
  authApi: { login: h.login, me: h.me, logout: h.logout, changePassword: h.changePassword },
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

function seedSnapshot(ledgers: LedgerView[] = [makeLedger()]): void {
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
    authedAt: Date.now() - 1000,
  })
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function raw(): string | null {
  return localStorage.getItem(SESSION_SNAPSHOT_KEY)
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  h.me.mockReset()
  h.login.mockReset()
  h.logout.mockReset()
  h.changePassword.mockReset()
  h.list.mockReset()
  h.setLedgerIdProvider.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('D2：me 成功 + list 500 不得污染快照（上轮缺陷复现）', () => {
  it('offline=true / ledgers 保留 / 快照 raw 逐字节不变 / needsInvite=false', async () => {
    seedSnapshot()
    const before = raw()
    expect(before).not.toBeNull()

    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockRejectedValue(new ApiError(500, 'ledger service down'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    expect(store.status).toBe('authenticated')
    expect(store.offline).toBe(true)
    expect(store.isOffline).toBe(true)
    expect(store.ledgers).toHaveLength(1)
    expect(store.ledgers[0].id).toBe(7)
    expect(store.ledgerId).toBe(7)
    expect(store.needsInvite).toBe(false)
    // 关键：快照一个字节都不能变（上轮被写成 ledgers: []）。
    expect(raw()).toBe(before)
    expect(readSessionSnapshot()?.ledgers).toHaveLength(1)
  })

  it('网络恢复后（handleOnline）仍失败 → 快照不变；下一次成功才更新', async () => {
    seedSnapshot()
    const before = raw()
    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockRejectedValue(new ApiError(500, 'still down'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()
    expect(store.isOffline).toBe(true)

    await store.handleOnline()
    await flush()
    expect(store.isOffline).toBe(true)
    expect(raw()).toBe(before)

    // 真正恢复：清单成功 → 离线标记消失、快照更新（authedAt 变化即可证明重写）。
    h.list.mockResolvedValue({ ledgers: [makeLedger()] })
    await store.handleOnline()
    await flush()
    expect(store.isOffline).toBe(false)
    expect(store.ledgers).toHaveLength(1)
    const after = raw()
    expect(after).not.toBe(before)
    expect(readSessionSnapshot()?.ledgers).toHaveLength(1)
  })

  it('me 成功 + list 401 → guest + 快照被清（401 分支未改坏）', async () => {
    seedSnapshot()
    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockRejectedValue(new ApiError(401, '会话失效'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    expect(store.status).toBe('guest')
    expect(store.user).toBeNull()
    expect(store.isOffline).toBe(false)
    expect(readSessionSnapshot()).toBeNull()
  })
})

describe('D2：空清单防护的副作用（真实 0 账本用户）', () => {
  it('登录成功但 0 账本 → 不写空快照；断网冷启按无快照处理（guest）', async () => {
    h.login.mockResolvedValue({ user: makeUser() })
    h.list.mockResolvedValue({ ledgers: [] })

    const store = useSessionStore()
    await store.login('awen', 'pw')

    expect(store.status).toBe('authenticated')
    expect(store.offline).toBe(false)
    expect(store.needsInvite).toBe(true)
    // 防护：不写 ledgers:[] 的快照。
    expect(raw()).toBeNull()

    // 模拟该用户随后断网冷启（同一浏览器，无快照可用）。
    setActivePinia(createPinia())
    h.me.mockRejectedValue(new ApiError(0, '网络错误'))
    const cold = useSessionStore()
    expect(await cold.bootstrap()).toBe(false)
    expect(cold.status).toBe('guest')
    // 结论：这类用户离线本来也无账本可记，落到登录页而不是「已登录但没账本」，
    // 不构成能力回退（上轮通过的 AC1/AC2 用户不受影响）。
  })
})

describe('D3：428 强制改密不得被误判为离线', () => {
  it('me 返回 must_change_password + list 428 → offline=false、快照逐字节不变（改密页保存可用）', async () => {
    // 场景：管理员在服务端强制重置密码，用户端仍持有旧快照（must_change_password=false）。
    seedSnapshot()
    const before = raw()
    expect(before).not.toBeNull()
    h.me.mockResolvedValue({
      user: { ...makeUser(), must_change_password: true },
    })
    h.list.mockRejectedValue(new ApiError(428, '请先修改密码'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    expect(store.status).toBe('authenticated')
    expect(store.mustChangePassword).toBe(true)
    // D3 契约：428 是「在线但必须先改密」，不是离线；否则改密页保存键被禁，用户锁死。
    expect(store.offline).toBe(false)
    expect(store.isOffline).toBe(false)
    // 清单没拿到就必须保留快照原值，且一个字节都不写。
    expect(store.ledgers).toHaveLength(1)
    expect(store.needsInvite).toBe(false)
    expect(readSessionSnapshot()?.ledgers).toHaveLength(1)
    expect(raw()).toBe(before)
  })

  it('在线回归：428 之后仍能识别「真断网」—— 500 时 offline 必须为 true', async () => {
    seedSnapshot()
    const before = raw()
    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockRejectedValue(new ApiError(500, 'gateway down'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    expect(store.offline).toBe(true)
    expect(store.isOffline).toBe(true)
    expect(raw()).toBe(before)
  })

  it('无快照 + list 428 → authenticated + offline=false + 不写快照（改密页可用）', async () => {
    h.me.mockResolvedValue({ user: { ...makeUser(), must_change_password: true } })
    h.list.mockRejectedValue(new ApiError(428, '请先修改密码'))

    const store = useSessionStore()
    expect(await store.bootstrap()).toBe(true)
    await flush()

    expect(store.status).toBe('authenticated')
    expect(store.mustChangePassword).toBe(true)
    expect(store.offline).toBe(false)
    expect(store.isOffline).toBe(false)
    expect(raw()).toBeNull()
  })
})

describe('D2：无快照 + list 失败 → offline=true（可被 handleOnline 重校验）', () => {
  it('authenticated + offline=true + needsInvite=false + 不写快照；联网后自动恢复', async () => {
    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockRejectedValue(new ApiError(500, 'list down'))

    const store = useSessionStore()
    expect(await store.bootstrap()).toBe(true)
    await flush()

    expect(store.status).toBe('authenticated')
    expect(store.offline).toBe(true)
    expect(store.isOffline).toBe(true)
    expect(store.ledgers).toHaveLength(0)
    // 终审 C-2：离线时清单为空是「没拿到」而非「真的没有」，
    // 不得判「待邀请」，否则有账本的用户会看到「请联系 owner 邀请你」。
    expect(store.needsInvite).toBe(false)
    expect(raw()).toBeNull()

    // 契约改进：offline=true 时 handleOnline 不再早退，会做静默重校验。
    const callsBefore = h.me.mock.calls.length
    h.list.mockResolvedValue({ ledgers: [makeLedger()] })
    await store.handleOnline()
    await flush()
    expect(h.me.mock.calls.length).toBeGreaterThan(callsBefore)
    expect(store.isOffline).toBe(false)
    expect(store.needsInvite).toBe(false)
    expect(store.ledgers).toHaveLength(1)
    // 这次清单拿到了 → 补写快照。
    expect(readSessionSnapshot()?.ledgers).toHaveLength(1)
  })
})
