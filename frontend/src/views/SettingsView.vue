<script setup lang="ts">
/**
 * P-14 设置（批 3）
 *
 * 与旧版 settings_screen.dart 1:1：身份卡（系统管理员 / 账本角色两个分层徽章）、
 * 默认账户卡、设置行（账本 / 成员 / 登录设备 / 改密 / 数据安全 / 报表 / 同步状态）、
 * 开放注册开关（仅 isAdmin 渲染）、退出登录。
 * §14.5 #4/#5 不降级项落在本页：注册开关、默认账户查看与清除。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { accountApi, settingsApi } from '@/api/client'
import AppVersionCard from '@/components/AppVersionCard.vue'
import SelectSheet from '@/components/shell/SelectSheet.vue'
import { setThemePreference, theme, themePreference, type ThemePreference } from '@/composables/useTheme'
import { LOCALES, locale, setLocale, t, type Locale } from '@/i18n'
import { ApiError } from '@/api/errors'
import type { AccountView } from '@/api/types'
import { roleLabel } from '@/core/batch3'
import { NL_TIERS, type NlTier } from '@/core/nlq'
import { cachedToAccountViews, findAccountByUuid } from '@/core/offlineFallback'
import {
  DEFAULT_ACCOUNT_KINDS,
  clearDefaultAccounts,
  defaultAccountLabel,
  readDefaultAccounts,
  type DefaultAccountKind,
} from '@/core/storage'
import { useNlqStore } from '@/stores/nlq'
import { useSessionStore } from '@/stores/session'

const session = useSessionStore()
const router = useRouter()

// 「问一问」四档设置（nlq P0）：本地偏好（localStorage 按 member_id），
// 不改任何既有设置项；off 即全关（只留主动入口、不累计划掉计数）。
// 注意：既有设置页隔离单测不安装 Pinia（session 等依赖全 mock），此环境下
// store 不可用 —— 捕获后分组整体隐藏（nlqAvailable === false），既有用例
// 不受影响；生产入口恒有 Pinia。
const nlq: ReturnType<typeof useNlqStore> | null = (() => {
  try {
    return useNlqStore()
  } catch {
    return null
  }
})()

const nlqAvailable = computed<boolean>(() => nlq !== null)

/** 当前档位（store 不可用时恒 quiet，仅影响只读展示）。 */
const nlqTier = computed<NlTier>(() => nlq?.tier ?? 'quiet')

const registrationEnabled = ref<boolean | null>(null)
const registrationBusy = ref(false)
const actionError = ref('')
const notice = ref('')
const accounts = ref<AccountView[]>([])
const defaults = ref<Partial<Record<DefaultAccountKind, string>>>({})
const accountsLoaded = ref(false)

/**
 * 默认账户行的来源态（P1 四态兜底）：
 * - `network`：网络权威（含 200 空数组），唯一允许判定「已删除」的态；
 * - `cache_hit`：网络失败但本地镜像有数据，只显示名称并标注「离线未确认」；
 * - `cache_empty`：网络失败且本地无数据，只给「离线未确认」占位；
 * - `unloaded`：尚未发起加载；
 * - `load_failed`：加载链路自身抛错，走错误 + 重试，绝不伪装空态。
 */
type AccountsState = 'network' | 'cache_hit' | 'cache_empty' | 'unloaded' | 'load_failed'
const accountsState = ref<AccountsState>('unloaded')

const isAdmin = computed(() => session.user !== null && session.user.is_admin === true)
const currentRole = computed(() => {
  for (const ledger of session.ledgers) {
    if (ledger.id === session.ledgerId) {
      return ledger.role
    }
  }
  return session.user === null ? '' : session.user.role
})

interface AppearanceOption {
  value: ThemePreference
  label: string
}

/** 外观三段选项：与 useTheme 偏好层一一对应（跟随系统 / 强制浅纸 / 强制夜纸）。 */
const APPEARANCE_OPTIONS = computed<AppearanceOption[]>(() => [
  { value: 'system', label: t('settings.appearanceSystem') },
  { value: 'light', label: t('settings.appearanceLight') },
  { value: 'dark', label: t('settings.appearanceDark') },
])

/** 跟随系统态的说明：显示当前实际生效主题，帮用户理解「跟随」的含义。 */
const appearanceHint = computed<string>(() => {
  if (themePreference.value !== 'system') {
    return t('settings.appearanceHintCustom')
  }
  const active = theme.value === 'night' ? t('settings.appearanceDark') : t('settings.appearanceLight')
  return t('settings.appearanceHintSystem', { theme: active })
})

function pickAppearance(value: ThemePreference): void {
  setThemePreference(value)
}

// ---------- 「问一问」四档（nlq P0，文案定稿） ----------

interface NlTierOption {
  value: NlTier
  label: string
  desc: string
}

/** 四档单选（NL_TIERS 顺序即展示序：quiet 默认在前）。 */
const NLQ_TIER_OPTIONS: NlTierOption[] = [
  {
    value: 'quiet',
    label: '少打扰',
    desc: '默认。按默认规则提醒：月底节律、久未回访、大额异常时才问。',
  },
  {
    value: 'normal',
    label: '常提醒',
    desc: '提醒更勤：冷却与回访间隔减半，节律窗口内每天可提醒。',
  },
  {
    value: 'always',
    label: '每次都可能问',
    desc: '取消每日提醒上限，但划掉后的冷却仍然生效。',
  },
  {
    value: 'off',
    label: '不用提醒',
    desc: '全部关闭，只保留统计页的主动入口，也不再累计划掉次数。',
  },
]

function pickNlTier(value: NlTier): void {
  if (nlq === null) {
    return
  }
  nlq.setNlTier(value)
}

/** 静默期提示（累计 5 次划掉的 14 天完全静默窗口内展示；off 档不展示）。 */
const nlqSilenceHint = computed<string | null>(() => {
  if (nlq === null || nlq.tier === 'off') {
    return null
  }
  const info = nlq.cooldownInfo
  if (info === null || !info.showOffHint || info.silentUntil === null) {
    return null
  }
  return `因连续划掉，问一问已静默至 ${info.silentUntil}；可在此调低提醒档位。`
})

/** 语言切换弹层是否打开（阶段 1 唯一迁移项；本页其余文案阶段 2 迁移）。 */
const languageOpen = ref(false)

/** 当前语言代码（显式 computed，模板里比较 highlight 时不依赖 ref 自动解包细节）。 */
const currentLocaleCode = computed<Locale>(() => locale.value)

/** 当前语言的自称（简体中文 / English），直接取自 LOCALES，不翻译语言名本身。 */
const currentLocaleLabel = computed<string>(() => {
  for (const option of LOCALES) {
    if (option.code === locale.value) {
      return option.label
    }
  }
  return locale.value
})

/** 选中语言：全站立即生效并关闭弹层。 */
function pickLanguage(next: Locale): void {
  setLocale(next)
  languageOpen.value = false
}

interface LinkItem {
  key: string
  label: string
  hint: string
  to: string
  disabled?: boolean
}

const links = computed<LinkItem[]>(() => [
  {
    key: 'ledgers',
    label: t('settings.ledgers'),
    hint: t('settings.ledgersCurrentHint', { name: session.ledgerName }),
    to: '/ledgers',
  },
  {
    key: 'members',
    label: t('settings.members'),
    hint: currentRole.value === 'owner' ? t('common.roleOwner') : t('settings.membersHintNotOwner'),
    to: '/members',
    disabled: currentRole.value !== 'owner',
  },
  { key: 'sessions', label: t('settings.sessions'), hint: t('settings.sessionsHint'), to: '/sessions' },
  { key: 'password', label: t('settings.changePassword'), hint: '', to: '/change-password' },
  { key: 'data', label: t('settings.dataSafety'), hint: t('settings.dataSafetyHint'), to: '/data-safety' },
  { key: 'reports', label: t('settings.reports'), hint: t('settings.reportsHint'), to: '/reports' },
  { key: 'sync', label: t('settings.sync'), hint: t('settings.syncHint'), to: '/sync' },
])

function go(item: LinkItem): void {
  if (item.disabled === true) {
    notice.value = t('settings.membersOwnerOnly')
    return
  }
  void router.push(item.to)
}

async function loadRegistration(): Promise<void> {
  if (!isAdmin.value) {
    return
  }
  try {
    const res = await settingsApi.registration()
    registrationEnabled.value = res.enabled === true
  } catch {
    // GET 是公开端点，查询失败按「开放」处理，避免误锁注册入口（与旧版一致）。
    registrationEnabled.value = true
  }
}

async function toggleRegistration(): Promise<void> {
  if (registrationBusy.value || registrationEnabled.value === null) {
    return
  }
  registrationBusy.value = true
  actionError.value = ''
  const next = !registrationEnabled.value
  try {
    const res = await settingsApi.setRegistration({ enabled: next })
    registrationEnabled.value = res.enabled === true
    notice.value = next ? t('settings.registrationOpenNotice') : t('settings.registrationClosedNotice')
  } catch (err) {
    actionError.value =
      err instanceof ApiError
        ? t('settings.registrationToggleFailedAdmin', { message: err.message })
        : t('settings.registrationToggleFailed')
  } finally {
    registrationBusy.value = false
  }
}

/**
 * 读取默认账户位对应的 uuid 列表与账户明细。
 *
 * 关键语义：网络失败时绝不把 `accounts` 清空后按「权威空态」渲染——否则所有
 * 默认账户行会全部误报「（已删除）」。改为读本地账户镜像；镜像有数据显示名称
 * 并标注未确认，镜像无数据只给占位，加载链路自身抛错才进 `load_failed`。
 */
async function loadDefaults(): Promise<void> {
  accountsLoaded.value = false
  accountsState.value = 'unloaded'
  const id = session.ledgerId
  if (id === null) {
    // 未选账本：默认账户映射必然为空，这是确定性的空态，不是离线兜底。
    defaults.value = {}
    accounts.value = []
    accountsState.value = 'network'
    accountsLoaded.value = true
    return
  }
  try {
    defaults.value = readDefaultAccounts(id)

    let rows: AccountView[] | null = null
    try {
      const res = await accountApi.list({ includeClosed: true })
      rows = Array.isArray(res.accounts) ? res.accounts : []
    } catch {
      // 网络腿失败：只有这时才让本地镜像说话（200 空数组不进这里）。
      rows = null
    }

    if (rows !== null) {
      accounts.value = rows
      accountsState.value = 'network'
      return
    }

    try {
      // 按需加载同步 store：在线快路径不把 IndexedDB / Pinia 依赖拖进设置页。
      const { useSyncStore } = await import('@/stores/sync')
      const cache = await useSyncStore().getCachedAccounts()
      if (cache.length > 0) {
        accounts.value = cachedToAccountViews(cache)
        accountsState.value = 'cache_hit'
      } else {
        accounts.value = []
        accountsState.value = 'cache_empty'
      }
    } catch {
      accounts.value = []
      accountsState.value = 'load_failed'
    }
  } catch {
    accounts.value = []
    accountsState.value = 'load_failed'
  } finally {
    // 修「永久读取中」：任何出口（含异常）都必须结束加载态。
    accountsLoaded.value = true
  }
}

/** 重试按钮：重新走完整加载链路，不保留上一次的失败态。 */
function reloadDefaults(): void {
  void loadDefaults()
}

/** 默认行是否有 uuid（未设置的账户位不参与任何来源判定）。 */
function hasDefaultUuid(kind: DefaultAccountKind): boolean {
  const uuid = defaults.value[kind]
  return uuid !== undefined && uuid !== ''
}

/** 该行是否处于「离线未确认」：本地数据不能证明账户存在，也不能证明已删除。 */
function isDefaultUnverified(kind: DefaultAccountKind): boolean {
  return (
    hasDefaultUuid(kind) &&
    (accountsState.value === 'cache_hit' || accountsState.value === 'cache_empty')
  )
}

function defaultLabel(kind: DefaultAccountKind): string {
  const uuid = defaults.value[kind] ?? ''
  if (!hasDefaultUuid(kind)) {
    return t('settings.notSet')
  }
  const account = findAccountByUuid(accounts.value, uuid)
  if (accountsState.value === 'network') {
    // 只有网络权威态才允许下「已删除」结论。
    return account === null ? t('settings.defaultDeleted') : account.display_name || account.name
  }
  if (accountsState.value === 'cache_hit' && account !== null) {
    // 本地命中只给名称 + 行内未确认标记：既不判「已删除」，也不权威宣称存在。
    return `${account.display_name || account.name} · ${t('settings.defaultOfflineUnverified')}`
  }
  return t('settings.defaultOfflineUnverified')
}

/** 「已删除」样式判定：仅网络权威且 uuid 未命中时为真（禁离线误判）。 */
function isDefaultMissing(kind: DefaultAccountKind): boolean {
  const uuid = defaults.value[kind] ?? ''
  return (
    accountsState.value === 'network' &&
    hasDefaultUuid(kind) &&
    findAccountByUuid(accounts.value, uuid) === null
  )
}

function clearDefaults(): void {
  const id = session.ledgerId
  if (id === null) {
    return
  }
  clearDefaultAccounts(id)
  defaults.value = {}
  notice.value = t('settings.defaultsCleared')
}

async function logout(): Promise<void> {
  await session.logout()
  await router.replace({ name: 'login' })
}

watch(() => session.ledgerId, () => { void loadDefaults() })
onMounted(() => {
  // 「问一问」：刷新时间锚点以展示静默期状态（偏好装载由 store 自管）。
  if (nlq !== null) {
    nlq.refreshNow(new Date())
  }
  void loadRegistration()
  void loadDefaults()
})
</script>

<template>
  <section class="set">
    <header class="set__hero fb-hero">
      <span class="set__title">{{ t('settings.title') }}</span>
      <span class="set__sub">{{ t('settings.subtitle') }}</span>
    </header>

    <div class="fb-card set__identity">
      <span class="set__avatar">
        {{ session.user ? (session.user.display_name || session.user.username).charAt(0) : '?' }}
      </span>
      <span class="set__who">
        <strong>{{ session.user ? session.user.display_name || session.user.username : t('settings.notLoggedIn') }}</strong>
        <small>@{{ session.user ? session.user.username : '—' }}</small>
      </span>
      <span class="set__badges">
        <em v-if="isAdmin" class="set__badge set__badge--admin">{{ t('settings.admin') }}</em>
        <em class="set__badge" :class="{ 'set__badge--owner': currentRole === 'owner' }">
          {{ t('settings.ledgerRoleBadge', { role: roleLabel(currentRole) }) }}
        </em>
      </span>
    </div>

    <p v-if="notice" class="set__notice set__notice--ok" role="status">{{ notice }}</p>
    <p v-if="actionError" class="set__notice set__notice--err" role="alert">{{ actionError }}</p>

    <div class="fb-card set__card">
      <div class="set__card-head">
        <h2>{{ t('settings.defaultAccounts') }}</h2>
        <button
          v-if="Object.keys(defaults).length > 0"
          class="fb-btn-ghost set__btn set__btn--danger"
          type="button"
          @click="clearDefaults"
        >{{ t('settings.clearAllDefaults') }}</button>
      </div>
      <p v-if="!accountsLoaded || accountsState === 'unloaded'" class="set__state">
        {{ t('settings.readingDefaults') }}
      </p>
      <p v-else-if="accountsState === 'load_failed'" class="set__state set__state--err js-defaults-load-failed" role="alert">
        <span>{{ t('common.error') }}</span>
        <button type="button" class="fb-btn-ghost set__btn js-defaults-reload" @click="reloadDefaults">
          {{ t('common.reload') }}
        </button>
      </p>
      <dl v-else class="set__defaults">
        <template v-for="kind in DEFAULT_ACCOUNT_KINDS" :key="kind">
          <dt>{{ defaultAccountLabel(kind) }}</dt>
          <dd
            :class="{ 'set__missing': isDefaultMissing(kind), 'set__unverified': isDefaultUnverified(kind) }"
            :data-offline-unverified="isDefaultUnverified(kind) ? 'true' : undefined"
          >{{ defaultLabel(kind) }}</dd>
        </template>
      </dl>
      <p v-if="accountsState === 'cache_hit' || accountsState === 'cache_empty'" class="set__hint js-offline-local-only">
        {{ t('offline.localOnly') }}
      </p>
      <p class="set__hint">{{ t('settings.defaultHint') }}</p>
    </div>

    <div class="fb-card set__card set__appearance">
      <div>
        <strong>{{ t('settings.appearance') }}</strong>
        <p class="fb-muted">{{ appearanceHint }}</p>
      </div>
      <div class="set__seg" role="radiogroup" :aria-label="t('settings.appearanceThemeLabel')">
        <button
          v-for="option in APPEARANCE_OPTIONS"
          :key="option.value"
          type="button"
          role="radio"
          class="set__seg-btn"
          :class="{ 'set__seg-btn--on': themePreference === option.value }"
          :aria-checked="themePreference === option.value"
          @click="pickAppearance(option.value)"
        >{{ option.label }}</button>
      </div>
    </div>

    <!-- 「问一问」四档分组（nlq P0）：四档单选 + 每档一句说明 + 静默期提示；
         不改既有设置项。偏好按 member_id 存 localStorage。
         Pinia 不可用（既有隔离单测环境）时整组隐藏。 -->
    <div v-if="nlqAvailable" class="fb-card set__card set__nlq" data-testid="nlq-settings">
      <div>
        <strong>问一问</strong>
        <p class="fb-muted" data-testid="nlq-settings-hint">
          {{ nlqSilenceHint ?? '在账单页主动问你要不要看账单，按档位提醒；随时可调。' }}
        </p>
      </div>
      <div class="set__nlq-options" role="radiogroup" aria-label="问一问提醒档位">
        <button
          v-for="option in NLQ_TIER_OPTIONS"
          :key="option.value"
          type="button"
          role="radio"
          class="set__nlq-option"
          :class="{ 'set__nlq-option--on': nlqTier === option.value }"
          :aria-checked="nlqTier === option.value"
          :data-testid="`nlq-tier-${option.value}`"
          @click="pickNlTier(option.value)"
        >
          <span class="set__nlq-name">
            {{ option.label }}
            <em v-if="option.value === 'quiet'" class="set__nlq-default">默认</em>
          </span>
          <span class="set__nlq-desc">{{ option.desc }}</span>
        </button>
      </div>
    </div>

    <!-- 语言 / Language：阶段 1 的设置项，选中即全站生效（本页其余文案阶段 2 迁移） -->
    <div class="fb-card set__card set__links">
      <button type="button" class="set__link" @click="languageOpen = true">
        <span>{{ t('settings.language') }}</span>
        <span class="fb-muted">{{ currentLocaleLabel }} ›</span>
      </button>
    </div>
    <SelectSheet
      :open="languageOpen"
      :title="t('settings.languageDialog')"
      :dialog-label="t('settings.languageDialog')"
      @close="languageOpen = false"
    >
      <ul class="set__lang-list">
        <li v-for="option in LOCALES" :key="option.code">
          <button
            type="button"
            class="set__lang-row"
            :class="{ 'set__lang-row--on': currentLocaleCode === option.code }"
            :aria-current="currentLocaleCode === option.code ? 'true' : undefined"
            @click="pickLanguage(option.code)"
          >
            <span class="set__lang-name">{{ option.label }}</span>
            <span v-if="currentLocaleCode === option.code" class="set__lang-check" aria-hidden="true">✓</span>
          </button>
        </li>
      </ul>
    </SelectSheet>

    <div class="fb-card set__card set__links">
      <button
        v-for="item in links"
        :key="item.key"
        type="button"
        class="set__link"
        :disabled="item.disabled"
        @click="go(item)"
      >
        <span>{{ item.label }}</span>
        <span class="fb-muted">{{ item.hint }} ›</span>
      </button>
    </div>

    <div v-if="isAdmin" class="fb-card set__card set__registration">
      <div>
        <strong>{{ t('settings.registration') }}</strong>
        <p class="fb-muted">{{ t('settings.registrationHint') }}</p>
      </div>
      <button
        class="set__switch"
        type="button"
        role="switch"
        :aria-checked="registrationEnabled === true"
        :disabled="registrationEnabled === null || registrationBusy"
        @click="toggleRegistration"
      >
        <i :class="{ on: registrationEnabled === true }" />
        <span>{{ registrationBusy ? t('settings.switching') : registrationEnabled === null ? '…' : registrationEnabled ? t('settings.registrationOn') : t('settings.registrationOff') }}</span>
      </button>
    </div>

    <!-- 关于：版本 / 构建号 / 日期 + 一键复制，报 bug 用（PM 版本展示方案） -->
    <div class="fb-card set__card">
      <AppVersionCard />
    </div>

    <div class="fb-card set__card">
      <button class="set__link set__link--danger" type="button" @click="logout">
        <span>{{ t('settings.logout') }}</span><span>›</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.set { padding-bottom: 20px; }
.set__hero { padding: calc(20px + env(safe-area-inset-top, 0px)) 20px 20px; border-radius: 0 0 24px 24px; }
.set__title { display: block; font-size: 16px; font-weight: 700; }
.set__sub { display: block; margin-top: 4px; font-size: 12px; color: var(--fb-on-hero-muted); }
.set__identity { margin-top: 14px; padding: 14px 16px; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.set__avatar { width: 40px; height: 40px; border-radius: 50%; background: var(--fb-blue-soft); color: var(--fb-blue); display: flex; align-items: center; justify-content: center; font-size: 18px; font-weight: 700; }
.set__who { flex: 1; min-width: 120px; }
.set__who strong { display: block; font-size: 14px; }
.set__who small { font-size: 11px; color: var(--fb-sub); }
.set__badges { display: flex; gap: 6px; flex-wrap: wrap; }
.set__badge { padding: 3px 9px; border-radius: var(--fb-radius-pill); background: var(--fb-soft); color: var(--fb-sub); font-size: 11px; font-style: normal; }
.set__badge--admin { background: var(--fb-blue-soft); color: var(--fb-blue); }
.set__badge--owner { background: var(--fb-green-soft); color: var(--fb-green-ink); }
.set__notice { margin: 10px 0 0; padding: 8px 12px; border-radius: var(--fb-radius-input); font-size: 12px; }
.set__notice--ok { background: var(--fb-green-soft); color: var(--fb-green-ink); }
.set__notice--err { background: var(--fb-danger-soft); color: var(--fb-danger-ink); }
.set__card { margin-top: 12px; padding: 12px 16px; }
.set__card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.set__card h2 { margin: 0 0 8px; font-size: 14px; }
.set__card-head h2 { margin-bottom: 0; }
.set__btn { padding: 5px 10px; font-size: 11px; }
.set__btn--danger { color: var(--fb-danger); }
.set__defaults { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 12px; margin: 10px 0 0; font-size: 12px; }
.set__defaults dt { color: var(--fb-sub); }
.set__defaults dd { margin: 0; text-align: right; }
.set__missing { color: var(--fb-danger); }
.set__unverified { color: var(--fb-sub); }
.set__hint, .set__registration p { margin: 10px 0 0; font-size: 11px; color: var(--fb-sub); line-height: 1.6; }
.set__state { margin: 10px 0 0; font-size: 12px; color: var(--fb-sub); }
.set__state--err { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--fb-danger); }
.set__appearance { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.set__appearance strong { font-size: 13px; }
/* 外观三段 seg：与 PeriodSeg 同款（soft 底胶囊容器，选中态实心卡片色）。 */
.set__seg { display: inline-flex; padding: 2px; border-radius: var(--fb-radius-pill); background: var(--fb-soft); }
.set__seg-btn { padding: 4px 12px; border: none; border-radius: var(--fb-radius-pill); background: transparent; color: var(--fb-sub); font-family: inherit; font-size: 12px; cursor: pointer; }
.set__seg-btn--on { background: var(--fb-card); color: var(--fb-ink); font-weight: 600; }
.set__links { padding: 4px 16px; }
.set__link { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 0; border: none; border-bottom: 1px solid var(--fb-line); background: transparent; color: var(--fb-ink); font-size: 13px; font-family: inherit; text-align: left; cursor: pointer; }
.set__link:last-child { border-bottom: none; }
.set__link:disabled { opacity: 0.5; cursor: default; }
.set__link--danger { color: var(--fb-danger); }
.set__registration { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.set__registration strong { font-size: 13px; }
.set__switch { display: flex; align-items: center; gap: 8px; border: none; background: transparent; color: var(--fb-sub); font-size: 12px; font-family: inherit; cursor: pointer; }
.set__switch i { display: block; width: 34px; height: 20px; border-radius: 10px; background: var(--fb-line); position: relative; }
.set__switch i::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--fb-white); }
.set__switch i.on { background: var(--fb-blue); }
.set__switch i.on::after { left: 16px; }
/* 语言选项列表：与 LedgerSwitcher 行风格一致（整行可点，选中态描边高亮） */
.set__lang-list { margin: 0; padding: 0; list-style: none; }
.set__lang-list li + li { margin-top: var(--fb-space-2); }
.set__lang-row { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 48px; padding: 10px 14px; border: 1px solid var(--fb-line); border-radius: var(--fb-radius-input); background: var(--fb-card); color: var(--fb-ink); font-family: inherit; font-size: 14px; text-align: left; cursor: pointer; }
.set__lang-row--on { border-color: var(--fb-blue); background: var(--fb-blue-soft); }
.set__lang-row:focus-visible { outline: 2px solid var(--fb-blue); outline-offset: 2px; }
.set__lang-check { flex: none; color: var(--fb-blue); font-size: 14px; font-weight: 700; }
/* 「问一问」四档单选（nlq P0）：整行可点，选中态描边高亮（与语言行同款风格）。 */
.set__nlq-options { display: flex; flex-direction: column; gap: 8px; margin: 10px 0 0; }
.set__nlq-option { display: flex; flex-direction: column; gap: 2px; padding: 10px 14px; border: 1px solid var(--fb-line); border-radius: var(--fb-radius-input); background: var(--fb-card); color: var(--fb-ink); font-family: inherit; text-align: left; cursor: pointer; }
.set__nlq-option--on { border-color: var(--fb-blue); background: var(--fb-blue-soft); }
.set__nlq-option:focus-visible { outline: 2px solid var(--fb-blue); outline-offset: 2px; }
.set__nlq-name { font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 6px; }
.set__nlq-default { font-style: normal; padding: 1px 8px; border-radius: var(--fb-radius-pill); background: var(--fb-soft); color: var(--fb-sub); font-size: 10px; font-weight: 500; }
.set__nlq-desc { font-size: 11px; color: var(--fb-sub); line-height: 1.6; }
</style>
