// @vitest-environment jsdom
/**
 * 批 1a（P0-1）：登录态离线续用回归。
 *
 * 覆盖 8 条 AC：快照命中（网络错误 / 401 / 5xx）、7 天边界、无快照断网、
 * 快照不含凭据、有快照时 bootstrap 不等待网络、online 恢复重校验。
 * 沿用 session.test.ts 的 client mock 风格；storage 用真实实现（jsdom localStorage）。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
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

function makeUser(mustChangePassword = false): UserInfo {
  return {
    id: 2,
    username: 'awen',
    display_name: '阿文',
    role: '',
    is_admin: false,
    must_change_password: mustChangePassword,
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

/** 写入一份 session 快照（不含凭据）。 */
function seedSnapshot(authedAt: number): void {
  writeSessionSnapshot({
    user: {
      id: 2,
      username: 'awen',
      display_name: '阿文',
      is_admin: false,
      must_change_password: false,
    },
    ledgers: [
      { id: 7, name: '测试账本', role: 'owner', default_commodity: 'CNY', opening_date: '2026-01-01' },
    ],
    authedAt,
  })
}

/** 冲掉微任务/宏任务，让后台 void revalidate() 走完。 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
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

describe('批 1a：登录态离线续用', () => {
  it('AC1 有快照(<7天) + me() 网络错误 → authenticated + offline=true，不出现 guest', async () => {
    seedSnapshot(Date.now() - 1000)
    h.me.mockRejectedValue(new ApiError(0, '网络错误'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    expect(store.status).toBe('authenticated')
    expect(store.isAuthenticated).toBe(true)
    expect(store.isOffline).toBe(true)
    expect(store.user?.username).toBe('awen')
    expect(store.ledgers).toHaveLength(1)
  })

  it('AC2 有快照 + me() 401 → 清快照 + guest', async () => {
    seedSnapshot(Date.now() - 1000)
    h.me.mockRejectedValue(new ApiError(401, '会话失效'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    expect(store.status).toBe('guest')
    expect(readSessionSnapshot()).toBeNull()
  })

  it('AC3 有快照 + me() 500 → 保持 authenticated + offline（不登出）', async () => {
    seedSnapshot(Date.now() - 1000)
    h.me.mockRejectedValue(new ApiError(500, '服务器错误'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    expect(store.status).toBe('authenticated')
    expect(store.isOffline).toBe(true)
  })

  it('AC4 快照恰好在 7 天边界 / 超过 7 天 → guest', async () => {
    const now = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockReturnValue(now)
    h.me.mockRejectedValue(new ApiError(0, '网络错误'))

    // 恰好 7 天：Date.now() - authedAt === TTL（不小于 TTL）→ 视为过期 → 走在线 → 失败 guest
    seedSnapshot(now - SESSION_SNAPSHOT_TTL_MS)
    const store1 = useSessionStore()
    expect(await store1.bootstrap()).toBe(false)
    expect(store1.status).toBe('guest')

    // 超过 7 天（多 1ms）→ 同样 guest
    setActivePinia(createPinia())
    localStorage.clear()
    seedSnapshot(now - SESSION_SNAPSHOT_TTL_MS - 1)
    const store2 = useSessionStore()
    expect(await store2.bootstrap()).toBe(false)
    expect(store2.status).toBe('guest')
  })

  it('AC5 无快照 + 断网 → guest', async () => {
    h.me.mockRejectedValue(new ApiError(0, '网络错误'))

    const store = useSessionStore()
    expect(await store.bootstrap()).toBe(false)
    expect(store.status).toBe('guest')
    expect(store.isOffline).toBe(false)
  })

  it('AC6 快照序列化结果不含 token / password / cookie', async () => {
    // 即使登录响应带 token，也必须只写白名单字段进快照。
    h.login.mockResolvedValue({ token: 'secret-token-abc', user: makeUser() })
    h.list.mockResolvedValue({ ledgers: [makeLedger()] })

    const store = useSessionStore()
    await store.login('awen', 'pw')

    const raw = localStorage.getItem(SESSION_SNAPSHOT_KEY)
    expect(raw).not.toBeNull()
    const text = raw ?? ''
    // 只认「凭据键」与具体 token 值：`must_change_password` 是合法的用户标志，
    // 裸扫子串 'password' 会误报，故用带引号的键名精确断言。
    expect(text).not.toContain('"token"')
    expect(text).not.toContain('secret-token-abc')
    expect(text).not.toContain('"password"')
    expect(text).not.toContain('"cookie"')
  })

  it('AC7 有快照时 bootstrap 不等待网络就 resolve(true)（me 永不 resolve）', async () => {
    seedSnapshot(Date.now() - 1000)
    // 永不 resolve：若被 await，用例会挂住超时。
    h.me.mockReturnValue(new Promise<UserInfo>(() => undefined))

    const store = useSessionStore()
    await expect(store.bootstrap()).resolves.toBe(true)
    expect(store.status).toBe('authenticated')
    expect(store.isOffline).toBe(true)
  })

  it('AC8 网络恢复（online）→ offline 变 false 且触发重校验', async () => {
    seedSnapshot(Date.now() - 1000)
    h.me.mockRejectedValue(new ApiError(0, '网络错误'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()
    expect(store.isOffline).toBe(true)

    // 网络恢复：换成功响应后 handleOnline 应清 offline 并重校验。
    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockResolvedValue({ ledgers: [makeLedger()] })
    const callsBefore = h.me.mock.calls.length

    await store.handleOnline()

    expect(store.isOffline).toBe(false)
    expect(store.status).toBe('authenticated')
    // revalidate 真的又打了一次 me()
    expect(h.me.mock.calls.length).toBeGreaterThan(callsBefore)
  })
})

describe('D2：5xx 不得写坏会话快照', () => {
  it('me() 成功 + ledgerApi.list() 抛 500 → offline=true、保留快照账本、快照一个字节都没改', async () => {
    seedSnapshot(Date.now() - 1000)
    const rawBefore = localStorage.getItem(SESSION_SNAPSHOT_KEY)
    expect(rawBefore).not.toBeNull()

    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockRejectedValue(new ApiError(500, '服务器错误'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    // 修复前：refreshLedgers 把 ledgers 清空 + persistSnapshot 写出 ledgers:[] 脏快照
    expect(store.status).toBe('authenticated')
    expect(store.isOffline).toBe(true)
    expect(store.ledgers).toHaveLength(1)
    expect(store.ledgers[0]?.id).toBe(7)
    // needsInvite 不得因一次 5xx 变 true（否则守卫会把用户改道待邀请页）
    expect(store.needsInvite).toBe(false)
    // 快照内容逐字节不变（authedAt 也不变＝根本没写）
    expect(localStorage.getItem(SESSION_SNAPSHOT_KEY)).toBe(rawBefore)
    expect(readSessionSnapshot()?.ledgers).toHaveLength(1)
  })

  it('me() 成功 + ledgerApi.list() 抛 401 → 登出并清快照', async () => {
    seedSnapshot(Date.now() - 1000)
    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockRejectedValue(new ApiError(401, '会话失效'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    expect(store.status).toBe('guest')
    expect(store.isOffline).toBe(false)
    expect(readSessionSnapshot()).toBeNull()
    expect(localStorage.getItem(SESSION_SNAPSHOT_KEY)).toBeNull()
  })

  it('persistSnapshot 防御：账本清单为空时不写快照（登录成功但 428 → 无快照）', async () => {
    h.login.mockResolvedValue({ user: makeUser() })
    h.list.mockRejectedValue(new ApiError(428, '首次登录需要先修改密码'))

    const store = useSessionStore()
    await store.login('awen', 'pw')

    expect(store.isAuthenticated).toBe(true)
    expect(store.ledgers).toEqual([])
    expect(localStorage.getItem(SESSION_SNAPSHOT_KEY)).toBeNull()
  })

  it('persistSnapshot 防御：已有快照时在线刷新拿到空清单 → 旧快照内容不被覆盖', async () => {
    seedSnapshot(Date.now() - 1000)
    const rawBefore = localStorage.getItem(SESSION_SNAPSHOT_KEY)

    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockResolvedValue({ ledgers: [] })

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    expect(store.isOffline).toBe(false)
    expect(localStorage.getItem(SESSION_SNAPSHOT_KEY)).toBe(rawBefore)
    expect(readSessionSnapshot()?.ledgers).toHaveLength(1)
  })

  it('回归保障：500 + 有快照 → 仍 isOffline=true 且快照不变（D2 的保证不被 D3 破坏）', async () => {
    seedSnapshot(Date.now() - 1000)
    const rawBefore = localStorage.getItem(SESSION_SNAPSHOT_KEY)

    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockRejectedValue(new ApiError(500, '服务器错误'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    expect(store.isOffline).toBe(true)
    expect(store.ledgers).toHaveLength(1)
    expect(localStorage.getItem(SESSION_SNAPSHOT_KEY)).toBe(rawBefore)
  })
})

describe('D3：428 强改密不得被误判为离线', () => {
  it('428 + 有快照：mustChangePassword=true 但 isOffline=false，ledgers 保留旧值、快照逐字节未变', async () => {
    seedSnapshot(Date.now() - 1000)
    const rawBefore = localStorage.getItem(SESSION_SNAPSHOT_KEY)
    expect(rawBefore).not.toBeNull()

    h.me.mockResolvedValue({ user: makeUser(true) })
    h.list.mockRejectedValue(new ApiError(428, '首次登录需要先修改密码'))

    const store = useSessionStore()
    await store.bootstrap()
    await flush()

    // 修复前：refreshLedgers 返回 false → offline=true → 改密页保存键被 `busy || isOffline` 禁用，
    // 在线用户被锁死在改密页（D3）。
    expect(store.status).toBe('authenticated')
    expect(store.mustChangePassword).toBe(true)
    expect(store.isOffline).toBe(false)
    expect(store.offline).toBe(false)
    expect(store.ledgers).toHaveLength(1)
    expect(store.ledgers[0]?.id).toBe(7)
    expect(localStorage.getItem(SESSION_SNAPSHOT_KEY)).toBe(rawBefore)
  })

  it('428 + 无快照：authenticated + isOffline=false，且绝不写快照', async () => {
    h.me.mockResolvedValue({ user: makeUser(true) })
    h.list.mockRejectedValue(new ApiError(428, '首次登录需要先修改密码'))

    const store = useSessionStore()
    expect(await store.bootstrap()).toBe(true)

    expect(store.status).toBe('authenticated')
    expect(store.mustChangePassword).toBe(true)
    expect(store.isOffline).toBe(false)
    expect(store.needsInvite).toBe(false)
    expect(localStorage.getItem(SESSION_SNAPSHOT_KEY)).toBeNull()
  })

  it('500 + 无快照：authenticated 但 isOffline=true（第 4 条：不再一律 offline=false）', async () => {
    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockRejectedValue(new ApiError(500, '服务器错误'))

    const store = useSessionStore()
    expect(await store.bootstrap()).toBe(true)

    expect(store.status).toBe('authenticated')
    expect(store.offline).toBe(true)
    expect(store.isOffline).toBe(true)
    expect(localStorage.getItem(SESSION_SNAPSHOT_KEY)).toBeNull()
  })

  it('C-2 无快照 + me 成功但 ledgers 5xx → 不得误判「待邀请」', async () => {
    // 终审 C-2：离线时 ledgers 为空是「没拿到」而非「真的没有」。
    // 若 needsInvite 仍为 true，有账本的用户会被送去 await-invite，
    // 看到「请联系 owner 邀请你」这种错误提示。
    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockRejectedValue(new ApiError(500, '服务器错误'))

    const store = useSessionStore()
    await store.bootstrap()

    expect(store.isOffline).toBe(true)
    expect(store.ledgers).toHaveLength(0)
    expect(store.needsInvite).toBe(false)
  })

  it('C-2 对照：在线且确实 0 账本 → 仍判「待邀请」（修复不得写宽）', async () => {
    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockResolvedValue({ ledgers: [] })

    const store = useSessionStore()
    await store.bootstrap()

    expect(store.isOffline).toBe(false)
    expect(store.needsInvite).toBe(true)
  })

})

describe('P0-3-A：会话中途断网识别（markOffline）', () => {
  it('C-1 markOffline()：已认证态置 offline=true，isOffline 变 true', async () => {
    // 前置：在线状态下 bootstrap 成功（offline=false）。
    h.me.mockResolvedValue({ user: makeUser() })
    h.list.mockResolvedValue({ ledgers: [makeLedger()] })

    const store = useSessionStore()
    await store.bootstrap()

    expect(store.status).toBe('authenticated')
    expect(store.offline).toBe(false)
    expect(store.isOffline).toBe(false)

    // 会话中途 WiFi 掉线：window offline 事件只能调 markOffline()。
    store.markOffline()

    expect(store.status).toBe('authenticated')
    expect(store.offline).toBe(true)
    expect(store.isOffline).toBe(true)
    // 只翻转 offline，不得动 status / user / ledgers。
    expect(store.user?.username).toBe('awen')
    expect(store.ledgers).toHaveLength(1)
    expect(store.ledgers[0]?.id).toBe(7)
  })

  it('C-1 markOffline()：guest 态 noop（offline 仍 false）', async () => {
    // 前置：未登录（me() 401 → guest）。
    h.me.mockRejectedValue(new ApiError(401, '未登录'))

    const store = useSessionStore()
    await store.bootstrap()

    expect(store.status).toBe('guest')
    expect(store.offline).toBe(false)

    store.markOffline()

    // 未认证时不该点亮离线状态，否则登录页会冒出「离线」横幅。
    expect(store.status).toBe('guest')
    expect(store.offline).toBe(false)
    expect(store.isOffline).toBe(false)
  })
})
