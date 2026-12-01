/**
 * 会话状态（Pinia，批 1）
 *
 * D-7：会话凭据只由 httpOnly Cookie 承担，本 store **不保存 token**。
 * 刷新页面后通过 `/api/auth/me` 恢复登录态（AC-32），再拉取账本清单并校验
 * 持久化的账本 id 是否仍在成员列表内，不在则回退最小有效账本（E-08 / AC-1.4）。
 *
 * 批 1a（P0-1）：登录态离线续用。断网冷启时若存在未过期（7 天）的会话快照，
 * 立即以 `authenticated + offline=true` 恢复并同步 resolve，后台 `void revalidate()`
 * 校验；只有 401 才登出，网络错误 / 5xx / 403 / 428 一律保持登录态、仅标 offline。
 * 快照不含任何凭据（见 core/storage 的 writeSessionSnapshot）。
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'

import { ApiError } from '@/api/errors'
import { authApi, ledgerApi, setLedgerIdProvider } from '@/api/client'
import type { ChangePasswordRequest, LedgerView, UserInfo } from '@/api/types'
import {
  readLedgerId,
  writeLedgerId,
  readSessionSnapshot,
  writeSessionSnapshot,
  clearSessionSnapshot,
  removeKeysWithPrefix,
  DRAFT_KEY_PREFIX,
  SESSION_SNAPSHOT_TTL_MS,
  type SessionSnapshot,
} from '@/core/storage'
// 无环：`core/txnWindowCache` 只依赖 `core/storage` 与 `api/types`，不反向依赖 stores。
import { clearAllTxnWindowCaches } from '@/core/txnWindowCache'

export type SessionStatus = 'unknown' | 'loading' | 'authenticated' | 'guest'

/**
 * `refreshLedgers()` 的三种结局（D3）。
 *
 * 关键：**428 不是「网络不可用」**。强改密态下后端会对业务端点返回 428，
 * 此时网络完全正常、用户能改密；若把它当成离线，改密页的保存键会被
 * `session.isOffline` 禁掉 —— 用户明明在线却改不了密码，只能退出登录。
 * 因此 428 单列一态，由调用方按「在线但清单未就绪」处理。
 */
export type LedgerRefreshOutcome = 'ok' | 'password_change_required' | 'unavailable'

export const useSessionStore = defineStore('session', () => {
  const status = ref<SessionStatus>('unknown')
  const user = ref<UserInfo | null>(null)
  const ledgers = ref<LedgerView[]>([])
  const ledgerId = ref<number | null>(readLedgerId())
  const errorMessage = ref('')
  // 正交标志：不清空 status（仍是 authenticated），只表示当前展示的是离线缓存态。
  const offline = ref(false)

  // API 客户端每次请求都从 store 读取账本 id，保证单一真相源（E-08）。
  setLedgerIdProvider(() => ledgerId.value)

  const isAuthenticated = computed(
    () => status.value === 'authenticated' && user.value !== null,
  )
  /** 离线续用态：已认证但网络不可用（展示缓存、写操作需置灰）。 */
  const isOffline = computed(() => isAuthenticated.value && offline.value)
  const mustChangePassword = computed(
    () => user.value !== null && user.value.must_change_password === true,
  )
  // 「等待邀请」= 已登录、且确实不属于任何账本。强改密态下 GET /api/ledgers
  // 会被 428 拦截，此时 ledgers 可能为空（冷启首屏）或仍是上一次的旧值（D2 之后
  // 非 401 失败不再清空），都**不代表**「真的没有账本」；所以 mustChangePassword
  // 为真时本标记必须恒为 false，否则守卫 / 待邀请页 / 首页与布局的提示都会误判，
  // 把用户从改密页拽走。标记仍派生自 user 与 ledgers 这两个既有真相源，不引入
  // 新的状态来源。
  const needsInvite = computed(
    () =>
      isAuthenticated.value &&
      !mustChangePassword.value &&
      // C-2（终审）：离线态**不得**判定为「待邀请」。
      // 离线时 ledgers 可能是「没拿到」而不是「真的没有」——例如无快照冷启、
      // me() 成功但 GET /api/ledgers 遇 5xx，此时 ledgers=[] 且 offline=true。
      // 若不加这一条，有账本的用户会被守卫送去 await-invite，看到
      // 「请联系 owner 邀请你」这种完全错误的提示。拿不到就不判断，
      // 宁可让他留在当前页看离线横幅，等联网后 revalidate 自然会纠正。
      !isOffline.value &&
      ledgers.value.length === 0,
  )
  // D-14 / AC-5.7：`Me()` 返回的 user.role 恒为空串，不能作为门禁来源。
  // 角色是账本级属性，按当前 ledgerId 从 ledgers[].role 派生（与
  // LedgersView / MembersView 的 role 读取同款）；后端 middleware 的
  // viewer 写拦截仍是权威防线，这里只负责 UI 显隐。
  const isViewer = computed(() => {
    if (user.value === null || ledgerId.value === null) {
      return false
    }
    for (const ledger of ledgers.value) {
      if (ledger.id === ledgerId.value) {
        return ledger.role === 'viewer'
      }
    }
    return false
  })
  // 可选 ASCII 英文账号输入框只对 owner 显隐（UI 约定，非服务端权限）。
  // 与 isViewer 同源：role 只能从当前账本的 ledgers[].role 派生，D-14 的
  // user.role 恒空串不能作数；服务端 CreateAccount 的 ValidateAccountName
  // 仍是合法性权威，这里不额外做 owner-only 强校验。
  const isOwner = computed(() => {
    if (user.value === null || ledgerId.value === null) {
      return false
    }
    for (const ledger of ledgers.value) {
      if (ledger.id === ledgerId.value) {
        return ledger.role === 'owner'
      }
    }
    return false
  })
  const ledgerName = computed(() => {
    if (ledgerId.value === null) {
      return '未选择账本'
    }
    for (const ledger of ledgers.value) {
      if (ledger.id === ledgerId.value) {
        return ledger.name
      }
    }
    return '未选择账本'
  })
  const defaultCommodity = computed(() => {
    for (const ledger of ledgers.value) {
      if (ledger.id === ledgerId.value && ledger.default_commodity) {
        return ledger.default_commodity
      }
    }
    return 'CNY'
  })

  function setUser(next: UserInfo | null): void {
    user.value = next
  }

  /**
   * 校验持久化账本 id 是否仍在当前 ledgers 内；不在则回退最小有效账本 id。
   * AC-1.4 / R3：不依赖服务端返回顺序，避免删掉原 id 后旧客户端全量 403。
   */
  function ensureLedgerIdValid(): void {
    const ids: number[] = []
    for (const ledger of ledgers.value) {
      ids.push(ledger.id)
    }
    const persisted = ledgerId.value
    if (persisted !== null && ids.indexOf(persisted) >= 0) {
      return
    }
    let next: number | null = null
    for (const ledger of ledgers.value) {
      if (next === null || ledger.id < next) {
        next = ledger.id
      }
    }
    ledgerId.value = next
    writeLedgerId(next)
  }

  /**
   * 从会话快照恢复内存态（同步、无网络）。user 快照不含 role，按 D-14 补空串
   * （role 是账本级，从 ledgers 派生）。
   */
  function applySnapshot(snapshot: SessionSnapshot): void {
    user.value = {
      id: snapshot.user.id,
      username: snapshot.user.username,
      display_name: snapshot.user.display_name,
      role: '',
      is_admin: snapshot.user.is_admin,
      must_change_password: snapshot.user.must_change_password,
    }
    ledgers.value = snapshot.ledgers.map((ledger) => ({ ...ledger }))
    status.value = 'authenticated'
    offline.value = true
    ensureLedgerIdValid()
  }

  /** 用当前内存态写快照（白名单字段，authedAt=now；不含任何凭据）。 */
  function persistSnapshot(): void {
    if (user.value === null) {
      return
    }
    // D2 防御：账本清单为空时**不写快照**。
    // 真实用户也可能 0 账本（等待邀请），但「空清单快照」的害处（断网冷启没有
    // 任何账本可选、无法记账）远大于收益 —— 宁可等下一次在线时再补写。
    // 注意：这条同时挡住了「刷新失败 → ledgers 被清空 → 写脏快照」的老路径。
    if (ledgers.value.length === 0) {
      return
    }
    writeSessionSnapshot({
      user: {
        id: user.value.id,
        username: user.value.username,
        display_name: user.value.display_name,
        is_admin: user.value.is_admin,
        must_change_password: user.value.must_change_password,
      },
      ledgers: ledgers.value.map((ledger) => ({
        id: ledger.id,
        name: ledger.name,
        role: ledger.role,
        default_commodity: ledger.default_commodity,
        opening_date: ledger.opening_date,
      })),
      authedAt: Date.now(),
    })
  }

  /** 清空本地会话态（不触碰 Cookie，登出接口负责清 Cookie；同时作废快照）。 */
  function markGuest(): void {
    status.value = 'guest'
    user.value = null
    ledgers.value = []
    ledgerId.value = null
    errorMessage.value = ''
    offline.value = false
    writeLedgerId(null)
    clearSessionSnapshot()
    // 登出即无痕：窗口缓存里是交易**明文**（日期 / 备注 / 金额 / 账户名），
    // 不清掉的话，家庭共享设备上换人登录前任何人都能在 DevTools 里读到上一个
    // 用户的账单。按前缀一次清全部账本，不依赖 `ledgers`（此处已被清空）。
    clearAllTxnWindowCaches()
    // 草稿里同样是金额 / 备注 / 账户明文（只是还没提交，同样可读），
    // 登出即无痕必须一并清 —— 只清窗口缓存不清草稿等于「取一半」。
    removeKeysWithPrefix(DRAFT_KEY_PREFIX)
  }

  /**
   * 拉取账本清单并校验持久化账本 id。
   *
   * 返回值是**刷新结局的三态**（D2 / D3）：
   * - `'ok'`：服务端清单已生效；
   * - `'password_change_required'`：428 强改密 —— 网络在线，只是业务端点被拦；
   * - `'unavailable'`：网络 0 / 5xx / 403 —— 真的拿不到。
   *
   * 后两态都**保留上一次的 ledgers**（不清空），由调用方决定 offline 取值与
   * 是否写快照。401 仍向上抛，交给调用方登出。
   *
   * 修复前这里非 401 一律 `return false`，导致 428 被当成离线：改密页保存键
   * 被禁用，在线用户改不了密码（D3）；同时一次瞬时 5xx 会被 `persistSnapshot()`
   * 写成 `ledgers: []` 的脏快照（D2）。
   */
  async function refreshLedgers(): Promise<LedgerRefreshOutcome> {
    try {
      const res = await ledgerApi.list()
      ledgers.value = Array.isArray(res.ledgers) ? res.ledgers : []
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          throw err
        }
        if (err.status === 428) {
          return 'password_change_required'
        }
      }
      return 'unavailable'
    }
    ensureLedgerIdValid()
    return 'ok'
  }

  /**
   * 后台再校验（快照路径与网络恢复时调用）：
   * - `'ok'` → 更新 user/ledgers、offline=false、写新快照；
   * - `'password_change_required'` → offline=**false**（在线，只是要改密）、不写快照；
   * - `'unavailable'` → offline=true、不写快照；
   * - 401 → 作废快照 + 登出；其他异常 → offline=true，不动 ledgers。
   */
  async function revalidate(): Promise<void> {
    try {
      const me = await authApi.me()
      user.value = me.user
      status.value = 'authenticated'
      const outcome = await refreshLedgers()
      if (outcome === 'ok') {
        offline.value = false
        persistSnapshot()
        return
      }
      if (outcome === 'password_change_required') {
        // 428：网络是通的，绝不能标离线（否则改密页保存键被禁，用户被锁死）。
        // 清单没拿到，快照一个字节都不写。
        offline.value = false
        return
      }
      // 账本清单没拿到：保留快照里的旧值并标离线，快照不写。
      offline.value = true
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearSessionSnapshot()
        markGuest()
        return
      }
      // 网络半死 / 5xx / 403：绝不登出，只标记离线展示缓存。
      offline.value = true
    }
  }

  async function runBootstrap(): Promise<boolean> {
    errorMessage.value = ''
    // 快照优先：命中且未过期 → 立即恢复（同步 resolve，不 await 网络）。
    const snapshot = readSessionSnapshot()
    if (snapshot !== null) {
      if (Date.now() - snapshot.authedAt < SESSION_SNAPSHOT_TTL_MS) {
        applySnapshot(snapshot)
        // 后台校验，不阻塞路由、不 await。
        void revalidate()
        return true
      }
      // 过期快照：作废后走在线恢复，避免残留脏数据反复命中。
      clearSessionSnapshot()
    }

    // 无有效快照：走在线恢复。
    status.value = 'loading'
    try {
      const me = await authApi.me()
      user.value = me.user
      const outcome = await refreshLedgers()
      status.value = 'authenticated'
      if (outcome === 'ok') {
        offline.value = false
        persistSnapshot()
      } else if (outcome === 'password_change_required') {
        // 428：在线，只是必须先改密；清单没拿到，绝不写快照。
        offline.value = false
      } else {
        // 清单真的拿不到（网络 0 / 5xx / 403）：标离线，让横幅与 handleOnline()
        // 的重校验都生效；同样不写快照（避免 ledgers: [] 的脏快照）。
        offline.value = true
      }
      return true
    } catch (err) {
      // 无快照时任何失败都视为未登录。
      user.value = null
      ledgers.value = []
      status.value = 'guest'
      offline.value = false
      errorMessage.value =
        err instanceof ApiError ? err.message : '无法恢复登录状态，请重新登录'
      return false
    }
  }

  let bootstrapTask: Promise<boolean> | null = null

  /** 恢复登录态；并发调用复用同一任务，避免重复请求。 */
  function bootstrap(): Promise<boolean> {
    if (bootstrapTask === null) {
      const task = runBootstrap()
      bootstrapTask = task.then(
        (ok) => {
          bootstrapTask = null
          return ok
        },
        (err) => {
          bootstrapTask = null
          throw err
        },
      )
    }
    return bootstrapTask
  }

  /**
   * 浏览器报告断网（window `offline`）时调用：仅已认证态置 offline（C-1）。
   *
   * 不清 status、不动 ledgers、不写/清快照——离线只是「展示缓存」，不是登出。
   * 未登录 / 加载中一律 noop，避免把登录页也打上离线横幅。
   *
   * 补这条之前，`offline` 只在 bootstrap 快照路径与 revalidate 失败时被置真：
   * 用户正常使用中拔网线，`isOffline` 恒为 false，所有离线写入口 guard 全部失效。
   */
  function markOffline(): void {
    if (status.value !== 'authenticated' || user.value === null) {
      return
    }
    offline.value = true
  }

  /**
   * 网络恢复（window online）后调用：先乐观清离线标记，再重校验；
   * revalidate 失败会重新标 offline（401 则登出）。
   */
  async function handleOnline(): Promise<void> {
    if (!offline.value) {
      return
    }
    offline.value = false
    await revalidate()
  }

  /** 用户名密码登录；成功后同步用户与账本清单并写快照。 */
  async function login(username: string, password: string): Promise<void> {
    errorMessage.value = ''
    const result = await authApi.login({ username, password })
    user.value = result.user
    status.value = 'authenticated'
    offline.value = false
    const refreshed = await refreshLedgers()
    // 只有真正拿到清单才写快照（D2：428 / 5xx 会留下 ledgers: [] 的脏快照）。
    if (refreshed === 'ok') {
      persistSnapshot()
    }
  }

  /** 登出：调用后端清 Cookie，无论成败都清空本地态（markGuest 会作废快照）。 */
  async function logout(): Promise<void> {
    try {
      await authApi.logout()
    } catch {
      // 网络失败也要清本地态，避免界面停留在已登录态。
    }
    markGuest()
  }

  /** 修改密码；成功后清除强制改密标记并重新在线同步会话。 */
  async function changePassword(oldPassword: string, newPassword: string): Promise<void> {
    const body: ChangePasswordRequest = {
      old_password: oldPassword,
      new_password: newPassword,
    }
    await authApi.changePassword(body)
    if (user.value !== null) {
      user.value = {
        ...user.value,
        must_change_password: false,
      }
    }
    // 改密是在线成功的操作：作废旧快照后强制走在线 bootstrap，避免快照路径
    // 把 offline 误判为 true。
    clearSessionSnapshot()
    await bootstrap()
  }

  /** 切换账本；批 1 的缓存（首页数据 / 草稿）由各视图按 ledgerId 重新加载。 */
  function selectLedger(id: number): void {
    let found = false
    for (const ledger of ledgers.value) {
      if (ledger.id === id) {
        found = true
      }
    }
    if (!found) {
      return
    }
    ledgerId.value = id
    writeLedgerId(id)
  }

  return {
    status,
    user,
    ledgers,
    ledgerId,
    errorMessage,
    offline,
    isAuthenticated,
    isOffline,
    mustChangePassword,
    needsInvite,
    isViewer,
    isOwner,
    ledgerName,
    defaultCommodity,
    setUser,
    markGuest,
    bootstrap,
    refreshLedgers,
    revalidate,
    markOffline,
    handleOnline,
    login,
    logout,
    changePassword,
    selectLedger,
  }
})
