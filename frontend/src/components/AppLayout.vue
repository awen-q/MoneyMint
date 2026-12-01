<script setup lang="ts">
/**
 * L-01 单布局（3 个 Dart shell → 1 个组件）
 *
 * 本批（B1 / T24）把壳层拆成四个专责组件，`AppLayout` 只留「装配 + 全局判定」：
 * - `ShellHead`   顶栏（品牌 + 账本行 + 待同步 / 隐私 / 更多）
 * - `ShellSidebar` PC 侧栏（5 项直达 + `管理 · 10` 折叠组 + 记一笔 CTA）
 * - `ShellTabs`   移动底栏（4 Tab + 中央 FAB）
 * - `MoreSheet`   移动「更多」弹层（10 管理项 + 改密 + 退出）
 *
 * 三条不变式：
 * 1. **导航可用性只在这里判定**：子组件只 `emit('select', item)`，`ready === false`
 *    的入口统一出提示、不跳转（`navItems.ts` 有「ready ⟺ 路由存在」的测试守门），
 *    因此任何批次都不会点出死链。
 * 2. **`RecordSheet` 仍是全局单实例**：PC CTA 与移动 FAB 都走同一个 `openRecord()`，
 *    一路进同一个 `sheet.open()`，不允许出现第二条记账入口。
 * 3. **路由零改动**：`router/index.ts` 一个字符都没动，本批只改呈现。
 *
 * 断点：900px（LO-04，由 1024 下调）——≥900 出侧栏、隐底栏；<900 反之。
 * 底部留白 94px = 底栏 58（X-07 对齐设计 `--tabbar-h`）+ FAB 上溢 24 + 12 间隙。
 * `content` 与 `notice` 两处必须同步，否则末卡会被 FAB 压住（LO-03 的复发点）。
 */
import { onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { t } from '@/i18n'
import { registerServiceWorker, type PwaHandle } from '@/core/pwa'
import { useSessionStore } from '@/stores/session'
import { markDirty } from '@/stores/dataFreshness'
import { useSyncStore } from '@/stores/sync'
import { useRecordSheetStore } from '@/stores/recordSheet'
import RecordSheet from './RecordSheet.vue'
import TagMergeToast from './TagMergeToast.vue'
import MoreSheet from './shell/MoreSheet.vue'
import ShellHead from './shell/ShellHead.vue'
import ShellSidebar from './shell/ShellSidebar.vue'
import ShellTabs from './shell/ShellTabs.vue'
import type { NavItem } from './shell/navItems'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const sheet = useRecordSheetStore()
const sync = useSyncStore()
const notice = ref('')

/** 移动「更多」弹层（底栏「更多」与顶栏「⋯」共用同一个）*/
const moreOpen = ref(false)

// 批 5：同步内核随登录布局启动（自动同步 + 状态订阅）；
// PWA 更新提示：新版本就绪时出横幅，用户确认才刷新（不得打断录入，AC-35）。
const updateReady = ref(false)
let pwaHandle: PwaHandle | null = null

onMounted(() => {
  void sync.bootstrap()
  pwaHandle = registerServiceWorker(() => {
    updateReady.value = true
  })
  window.addEventListener('online', onOnline)
  // C-1：正常使用中拔网线也要能识别（此前 offline 只在 bootstrap / revalidate 里置真）
  window.addEventListener('offline', onOffline)
  // iOS Safari 的 online/offline 事件不可靠（后台恢复后可能不触发）：
  // 回前台时兜一次，handleOnline() 内部 `if (!offline) return` 天然幂等，
  // 这里**不要**再判 session.isOffline（isOffline = isAuthenticated && offline，
  // 未认证时会误判）。
  document.addEventListener('visibilitychange', onVisible)
})

onUnmounted(() => {
  window.removeEventListener('online', onOnline)
  window.removeEventListener('offline', onOffline)
  document.removeEventListener('visibilitychange', onVisible)
})

/**
 * 网络恢复：交由 store 清除离线标记并重校验（失败会重新标离线 / 401 则登出），
 * 然后给账本数据打脏标记。
 *
 * 为什么必须打：`handleOnline()` 只重校验**会话**，不会重拉账本数据。不打脏的话
 * 三个后果都会发生——(1)「离线中」横幅在网络已恢复后常驻（`stale` 只在 `runLoad`
 * 成功时复位，而没人触发 `runLoad`）；(2) 离线冷启后切到统计页，`loaded=true` 但
 * `fullReady=false` → `StatsView` 判 loading，而 `ensure()` 被 loaded 短路、重试按钮
 * 只在 error 态出现 → **永久骨架屏且无 UI 出口**；(3) 窗口缓存一直不刷新。
 *
 * `checkAndReload` 的消费水位会去重，重复置脏不会重复发请求。
 */
async function onOnline(): Promise<void> {
  await session.handleOnline()
  markLedgerDataDirty()
}

/** 未登录（无账本）时不该打脏标记：那只会污染 NO_LEDGER 桶。 */
function markLedgerDataDirty(): void {
  const ledgerId = session.ledgerId
  if (ledgerId === null) {
    return
  }
  markDirty('pull-changes', ledgerId)
}

/** 浏览器报告断网：只标离线展示缓存，不登出（C-1）。 */
function onOffline(): void {
  session.markOffline()
}

/** 回前台自愈：iOS 上 online 事件可能不触发，visible 时补一次重校验 + 数据刷新。 */
function onVisible(): void {
  if (document.visibilityState === 'visible') {
    void onOnline()
  }
}

function applyUpdate(): void {
  if (pwaHandle !== null) {
    pwaHandle.confirmUpdate()
  }
}

/** 手动刷新：先关弹层；有新版本则只出横幅，绝不自动激活（AC-35）。 */
async function refreshPage(): Promise<void> {
  moreOpen.value = false
  const hasUpdate = await pwaHandle?.checkForUpdate() ?? false
  if (hasUpdate) {
    updateReady.value = true
    return
  }
  window.location.reload()
}

/** 导航入口点击：未上线的入口只提示，不跳转（永不死链）。 */
function onSelect(item: NavItem): void {
  if (item.to === undefined || !item.ready) {
    notice.value = t('shell.navPending', { label: item.label })
    return
  }
  notice.value = ''
  void router.push(item.to)
}

/** 弹层内选中：先关弹层再导航，避免弹层压在目标页上。 */
function onSelectFromSheet(item: NavItem): void {
  moreOpen.value = false
  onSelect(item)
}

function openMore(): void {
  moreOpen.value = true
}

function closeMore(): void {
  moreOpen.value = false
}

function openRecord(): void {
  if (session.isViewer) {
    notice.value = t('shell.viewerCannotRecord')
    return
  }
  if (session.needsInvite) {
    notice.value = t('shell.needsInvite')
    return
  }
  notice.value = ''
  sheet.open()
}

async function logout(): Promise<void> {
  moreOpen.value = false
  await session.logout()
  await router.replace({ name: 'login' })
}

function goChangePassword(): void {
  moreOpen.value = false
  void router.push({ name: 'change-password' })
}
</script>

<template>
  <div class="layout">
    <!-- PC 侧栏（≥900）：5 项直达 + 管理 · 10 折叠组 + 记一笔 CTA -->
    <ShellSidebar :active-path="route.path" @select="onSelect" @record="openRecord" />

    <!-- 主区 -->
    <div class="layout__main">
      <div v-if="updateReady" class="layout__update" role="status">
        <span>{{ t('shell.updateAvailable') }}</span>
        <button class="fb-btn-primary layout__update-btn" type="button" @click="applyUpdate">{{ t('shell.updateNow') }}</button>
      </div>

      <!-- 批 1a：离线续用横幅（轻量、不遮挡；联网后自动消失，见 onOnline）。 -->
      <div v-if="session.isOffline" class="layout__offline" role="status">
        <span>{{ t('offline.banner') }}</span>
      </div>

      <!-- 顶栏：品牌 + 账本行 + 待同步 / 隐私 / 更多（页名不放这里，见 LO-16） -->
      <ShellHead @more="openMore" />

      <main class="layout__content">
        <slot />
      </main>

      <p v-if="notice" class="layout__notice" role="status">{{ notice }}</p>
      <!-- P1 标签合并提示：role=status，4s 自动消失，不弹模态、不打断记账。 -->
      <TagMergeToast />
    </div>

    <!-- 移动底栏（<900）：4 Tab + 中央 FAB。
         记账弹窗打开期间必须整体隐藏（v-show 保留实例状态）：
         .rs-panel 高度取 --vvh（visualViewport.height），安卓地址栏收起 /
         UC·夸克等自带底部工具栏的浏览器里它小于 layout 视口，面板底部会
         露出一截缝隙——底栏 z-index 30 在遮罩 60 之下，透过 44% 半透明
         遮罩把「账单 统计 资产 更多」漏出来。全屏接管态不该露出导航。 -->
    <ShellTabs
      v-show="!sheet.isOpen"
      :active-path="route.path"
      @select="onSelect"
      @record="openRecord"
      @more="openMore"
    />

    <!-- 移动「更多」弹层：10 管理项 + 改密 + 退出（不含记一笔） -->
    <MoreSheet
      :open="moreOpen"
      @close="closeMore"
      @select="onSelectFromSheet"
      @change-password="goChangePassword"
      @logout="logout"
      @refresh="refreshPage"
    />

    <!-- C-01 单实例：PC 弹窗 / 移动 Sheet / 全屏由同一组件按断点收敛 -->
    <RecordSheet v-if="sheet.isOpen" @close="sheet.close()" />
  </div>
</template>

<style scoped>
.layout {
  min-height: 100vh;
  display: flex;
  background: var(--fb-bg);
  color: var(--fb-ink);
  /* 记一笔全屏浮层的滚动链隔离：根布局不参与回弹，避免与 .rs-body 抢滚动。
     z-index 层级：底栏 30 < 提示 40 < 记一笔浮层 60，全屏态不会被底栏遮挡。 */
  overscroll-behavior: none;
}

/* ---------- 主区 ---------- */
.layout__main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.layout__update {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 12px 16px 0;
  padding: 10px 14px;
  border-radius: var(--fb-radius-input);
  background: var(--fb-warn-soft);
  color: var(--fb-warn-ink);
  font-size: 12px;
}

.layout__update-btn {
  flex-shrink: 0;
  padding: 4px 12px;
  font-size: 12px;
}

/* 批 1a：离线横幅（与提示条同款深色底白字，轻量不遮挡） */
.layout__offline {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 12px 16px 0;
  padding: 10px 14px;
  border-radius: var(--fb-radius-input);
  background: var(--fb-sidebar);
  color: var(--fb-white);
  font-size: 12px;
}

/* 底部留白 = 底栏 58 + FAB 上溢 24 + 间隙 12 = 94（LO-03 复发点，别只改一处） */
.layout__content {
  flex: 1;
  padding: 16px;
  padding-bottom: calc(94px + env(safe-area-inset-bottom, 0px));
}

.layout__notice {
  position: fixed;
  left: 50%;
  bottom: calc(94px + env(safe-area-inset-bottom, 0px));
  z-index: 40;
  margin: 0;
  padding: 8px 14px;
  border-radius: var(--fb-radius-pill);
  background: var(--fb-sidebar);
  color: var(--fb-white);
  font-size: 12px;
  transform: translateX(-50%);
}

/* ---------- 断点 900（LO-04：由 1024 下调，消除 769–1023 的空白带） ---------- */
@media (min-width: 900px) {
  /* PC：侧栏锁视口、只有主区内容滚动。用 100vh 不用 --vvh（避免与弹窗键盘机制耦合）；
     tokens.css 明令禁止 100dvh（Safari 14.1 首帧为 0）。 */
  .layout {
    height: 100vh;
    min-height: 0; /* 覆盖基础 min-height:100vh，否则仍被内容撑高 */
    overflow: hidden; /* 阻断整页滚动链 */
  }
  .layout__main {
    min-height: 0; /* flex 子项默认 min-height:auto，必须归零才能出现内滚动条 */
  }

  /* X-02：PC 内边距对齐设计 `.page`（`26px 28px`）。移动端保持 16px ——
     四页视图内部已把自带横向 margin 归零，标题与卡片左边界因此对齐。 */
  .layout__content {
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 26px 28px;
    /* 顶栏压到一行后收回上方空白；横向 28px 与底部 24px 不动 */
    padding-top: 16px;
    padding-bottom: 24px;
  }

  /* X-08：内容最大宽对齐设计 `--max: 1080px`（原 1180，PC 上指标带与图表过长） */
  .layout__content > * {
    max-width: 1080px;
    margin-left: auto;
    margin-right: auto;
  }

  /* PC 无底栏，提示条贴底即可 */
  .layout__notice {
    bottom: 24px;
  }
}
</style>
