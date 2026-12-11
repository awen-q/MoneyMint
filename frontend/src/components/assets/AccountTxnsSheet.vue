<script setup lang="ts">
/**
 * 账户交易记录抽屉（资产页方案 B）。
 *
 * 为什么自己拉数据而不读 `ledgerData.txns`：
 * - 资产页只保证「当月窗口 + 补齐段」，补齐完成前是全量、完成后是全量，但**都不是
 *   服务端键集分页**；而且把抽屉的分页结果 merge 回 `ledgerData.txns` 会污染统计页
 *   的全量聚合（同一笔交易可能出现两次）。所以这里走 `transactionApi.listPage` 独立
 *   分页，结果只活在本组件内。
 *
 * 四条与 `SearchView` 同源的硬约束（勿简化）：
 * 1. **两个 loading 标志**：`loading`（首屏/换账户）与 `loadingMore`（追加）分开，
 *    共用会让「加载更多」时整张列表闪成骨架屏，用户以为刚才的行没了；
 * 2. **游标只表达位置**：除 `cursor` 外 `account` 每次都要原样带上，否则第二页会按
 *    另一套条件查（表现为结果重复/缺失，很难归因）；
 * 3. **代际丢弃（`gen`）优先于 abort**：`AbortController` 只能取消还在飞行的请求，
 *    已发出正在解析的响应照旧会回来，所以响应落地前先比 `gen`；
 * 4. **`has_more` 为真但 `next_cursor` 为空按到底处理** —— 否则「加载更多」按钮永远在，
 *    点下去永远请求同一个空游标，死循环。
 *
 * 无障碍：遮罩 / 滚动锁 / focus trap / ESC 全部由 `SelectSheet` 承担，本组件不自建
 * 第二套锁（两套锁互清样式会导致关闭后页面跳顶）。加载态与每页落地各有且只有一个
 * `role="status"` 播报点。
 */
import { computed, ref, watch } from 'vue'

import { transactionApi } from '@/api/client'
import type { TransactionListPage, TransactionView } from '@/api/types'
import { accountLabel } from '@/core/record'
import { buildTxnRow, type TxnRowView } from '@/core/txnRow'
import { t } from '@/i18n'
import { useLedgerDataStore } from '@/stores/ledgerData'
import MoneyText from '@/components/MoneyText.vue'
import TxnRow from '@/components/TxnRow.vue'
import SelectSheet from '@/components/shell/SelectSheet.vue'
import SkeletonBlock from '@/components/shell/SkeletonBlock.vue'

/** 每页条数（与搜索页同一口径，单点常量）。 */
const PAGE_SIZE = 20
/** 首屏骨架条数。 */
const SKELETON_ROWS = 5

const props = withDefaults(
  defineProps<{
    /** 是否打开（父级用 `accountId !== null` 推导）。 */
    open: boolean
    /** 目标账户 id；`null` 表示未选（不请求）。 */
    accountId: number | null
    /** 行上的展示名（资产页已按 `accountLabel` 取好，避免抽屉再算一套）。 */
    accountLabel: string
    /** 该行金额的币种（余额展示口径 = 行自己的币种，不取页面主币种）。 */
    commodity: string
    /** 该行余额（定点串，符号如实，**不 abs**）。 */
    amount: string
    /** 是否已关户（只标注，不阻止查看历史）。 */
    closed: boolean
  }>(),
  {
    accountId: null,
    accountLabel: '',
    commodity: 'CNY',
    amount: '0.00',
    closed: false,
  },
)

const emit = defineEmits<{
  /** 遮罩 / ESC / 关闭按钮统一请求关闭。 */
  close: []
  /** 点了某笔交易：父级负责关抽屉并跳交易详情。 */
  'open-detail': [id: number]
  /** 点「账户详情与设置」：父级负责关抽屉并跳账户详情页。 */
  'open-detail-page': []
}>()

const data = useLedgerDataStore()

const items = ref<TransactionView[]>([])
const cursor = ref<string | null>(null)
const hasMore = ref(false)
/** 服务端报的全量命中笔数；`null` = 未知（绝不退回 `items.length` 冒充总数）。 */
const total = ref<number | null>(null)
const loading = ref(false)
const loadingMore = ref(false)
const loadError = ref('')
const loadMoreError = ref('')
/** 每页落地的读屏播报（视觉隐藏）。 */
const announce = ref('')

/** 代际：换账户 / 关闭都自增，响应回来先比它。 */
let gen = 0
let controller: AbortController | null = null
/**
 * 当前 `items` 属于哪个账户。
 * 用途只有一个：判断「重开」时能否保留旧行做过渡（同账户可以，换账户不行
 * —— 否则会短暂看到上一个账户的流水）。
 */
let loadedAccountId: number | null = null

/** 账户快照（`ledgerData` 已保证含关户账户），供 `buildTxnRow` 判定类型与展示名。 */
const account = computed(() => {
  if (props.accountId === null) {
    return null
  }
  for (const item of data.accounts) {
    if (item.id === props.accountId) {
      return item
    }
  }
  return null
})

/** 标题名：优先用行上取好的名字，其次账户快照，最后按 id 标注「已删除」。 */
const title = computed(() => {
  if (props.accountLabel !== '') {
    return props.accountLabel
  }
  if (account.value !== null) {
    return accountLabel(account.value)
  }
  const id = props.accountId === null ? 0 : props.accountId
  return t('assets.drawerDeletedAccount', { id: String(id) })
})

/** 读屏用的完整文案（标题里只有账户名，这里补一句「这是交易记录」）。 */
const dialogLabel = computed(() => t('assets.drawerTitle', { name: title.value }))

/** 该账户是否多币种：多币种时列表会混着不同币种，必须显式说明。 */
const multiCommodity = computed(() => {
  const balances = account.value?.balances
  if (balances === undefined) {
    return false
  }
  return Object.keys(balances).length > 1
})

/** 「共 N 笔」：未知总数时退回已加载条数，但不宣称是总数（文案分开）。 */
const countText = computed(() => {
  if (total.value !== null) {
    return t('assets.drawerCount', { n: String(total.value) })
  }
  return t('assets.drawerLoadedOnly', { n: String(items.value.length) })
})

/**
 * 头部计数文案（空串 = 整块不渲染）。
 *
 * - **错误态**：不显示计数 —— 错误块已经说明原因，旁边再挂一个数字很像「结论」；
 * - **首屏加载中（一行都还没有）**：显示「正在加载…」，**绝不**渲染「已加载 0 笔」：
 *   那是把「还不知道」写成了「结论是 0」，而且还和骨架屏并排出现；
 * - **刷新中但旧行仍在屏上**：沿用旧总数 —— 那些行确实还在，数字没说谎。
 */
const summaryCountText = computed(() => {
  if (loadError.value !== '') {
    return ''
  }
  if (loading.value && items.value.length === 0) {
    return t('common.loading')
  }
  return countText.value
})

/**
 * 首屏骨架的显示条件：只有「一行都还没有」时才铺骨架。
 * 刷新（关掉再打开同一账户）时旧行留在屏上做过渡，不闪白。
 */
const showSkeleton = computed(() => loading.value && items.value.length === 0)

/** 抽屉行视图模型：`drawer` 档不截断（日期/类型/分类/账户/全部标签/成员都要看见）。 */
const rows = computed<TxnRowView[]>(() =>
  items.value.map((txn) => buildTxnRow(txn, data.accounts, 'drawer')),
)

/** 落地一页后的播报：有总数报「已加载 N 笔，共 M 笔」，没有就只报已加载。 */
function announceLoaded(): void {
  announce.value =
    total.value === null
      ? t('assets.drawerLoadedOnly', { n: String(items.value.length) })
      : t('assets.drawerLoaded', { n: String(items.value.length), total: String(total.value) })
}

/**
 * 首屏 / 换账户 / 重开：代际 +1，abort 上一笔，重新拉第一页。
 *
 * @param options.keepItems 保留当前行做过渡（同账户「关了再开」用）：抽屉关着的
 *   时候用户可能刚记了一笔，旧行继续留在屏上直到新响应落地，比先清空闪一下骨架
 *   更接近「刷新」而不是「重新加载」。换账户时**不能**保留（会短暂显示别人的流水）。
 */
async function loadFirst(options: { keepItems?: boolean } = {}): Promise<void> {
  const keepItems = options.keepItems === true
  const accountId = props.accountId
  if (!props.open || accountId === null) {
    return
  }
  gen += 1
  const myGen = gen
  controller?.abort()
  controller = new AbortController()
  loading.value = true
  loadingMore.value = false
  loadError.value = ''
  loadMoreError.value = ''
  announce.value = ''
  if (!keepItems) {
    items.value = []
    cursor.value = null
    hasMore.value = false
    total.value = null
  }
  loadedAccountId = accountId
  try {
    const page = await transactionApi.listPage(
      // 汇总只有首屏需要（总数与币种口径与页无关）；翻页不再带 `with`。
      { account: accountId, limit: PAGE_SIZE, with: 'summary' },
      { signal: controller.signal },
    )
    if (myGen !== gen) {
      return
    }
    applyPage(page)
  } catch (err) {
    if (myGen !== gen) {
      return
    }
    loadError.value = err instanceof Error ? err.message : t('assets.drawerLoadFailed')
  } finally {
    if (myGen === gen) {
      loading.value = false
    }
  }
}

/** 追加下一页：筛选参数（account）原样带上，游标只表达位置。 */
async function loadMore(): Promise<void> {
  const accountId = props.accountId
  if (accountId === null || cursor.value === null || loadingMore.value || loading.value) {
    return
  }
  const myGen = gen
  const pageCursor = cursor.value
  loadingMore.value = true
  loadMoreError.value = ''
  try {
    const page = await transactionApi.listPage({
      account: accountId,
      limit: PAGE_SIZE,
      cursor: pageCursor,
    })
    if (myGen !== gen) {
      return
    }
    items.value = items.value.concat(page.transactions)
    // `has_more` 为真但游标为空 = 服务端已到底（防「永远能加载更多」的死循环）。
    const nextCursor = page.next_cursor === undefined ? null : page.next_cursor
    cursor.value = nextCursor
    hasMore.value = page.has_more === true && nextCursor !== null
    if (page.total !== undefined) {
      total.value = page.total
    }
    announceLoaded()
  } catch (err) {
    if (myGen !== gen) {
      return
    }
    loadMoreError.value = err instanceof Error ? err.message : t('assets.drawerLoadMoreFailed')
  } finally {
    if (myGen === gen) {
      loadingMore.value = false
    }
  }
}

/** 首屏响应落地（不动 `loading`，由调用方的 finally 负责）。 */
function applyPage(page: TransactionListPage): void {
  items.value = page.transactions
  const nextCursor = page.next_cursor === undefined ? null : page.next_cursor
  cursor.value = nextCursor
  hasMore.value = page.has_more === true && nextCursor !== null
  // 总数优先取 `total`；老响应只在 `summary` 里有时退回它，两者都没有就保持 null
  // —— **不要**退回 `items.length`，那会把「本页数量」冒充成「共多少笔」。
  if (page.total !== undefined) {
    total.value = page.total
  } else {
    total.value = page.summary === undefined ? null : page.summary.total
  }
  announceLoaded()
}

function retry(): void {
  // 刷新失败后重试：屏上若还有旧行就继续留着（别把可用的旧内容一起清掉）
  void loadFirst({ keepItems: items.value.length > 0 })
}

function openDetail(id: number): void {
  // 负 id 是离线兜底的合成账户交易，没有服务端详情可跳（与 DayTransactionsSheet 同口径）。
  if (id < 0) {
    return
  }
  emit('close')
  emit('open-detail', id)
}

function openDetailPage(): void {
  // 顺序与 `openDetail` 相反：本事件**不带载荷**，父级要先读到"当前是哪个账户"，
  // 所以必须先 emit 再 close —— 反过来父级的 drawerRow 已被 close 清成 null。
  emit('open-detail-page')
  emit('close')
}

/**
 * 开关 / 换账户 / 重开。
 *
 * 刷新触发点必须是 **`open` 的 false→true 边沿**，不能是「账户 id 变了才拉」：
 * 老板看抽屉 → 关闭 → 记一笔 → 回来点同一行，按 id 判重就永远看不到新交易
 * （行余额已更新、列表还是旧的，只能切账户或刷页）。QA 用探针实测过这条路径。
 *
 * - **打开边沿**：无条件重拉；同账户保留旧行做过渡，换账户清空重拉；
 * - **打开状态下换账户**：`gen++` + abort，清空重拉；
 * - **关闭**：作废在途请求，但不清列表（重开同一账户立刻有内容可看）。
 * - 已打开且 id 未变（父级重渲染 / props 抖动）：不重复请求。
 */
watch(
  () => [props.open, props.accountId] as const,
  ([open, accountId], previous) => {
    if (!open) {
      gen += 1
      controller?.abort()
      controller = null
      loading.value = false
      loadingMore.value = false
      return
    }
    const wasOpen = previous !== undefined && previous[0] === true
    const previousId = previous === undefined ? null : previous[1]
    if (wasOpen && accountId === previousId) {
      return
    }
    // 同账户重开（屏上的行仍属于这个账户）→ 保留旧行；换账户 → 必须清空
    const keepItems =
      accountId !== null && accountId === loadedAccountId && items.value.length > 0
    void loadFirst({ keepItems })
  },
  { immediate: true },
)
</script>

<template>
  <SelectSheet :open="open" :title="title" :dialog-label="dialogLabel" @close="emit('close')">
    <div class="atx" :aria-busy="loading || loadingMore">
      <!-- 每页落地的读屏播报（视觉隐藏）：不打断，只播「已加载几笔」 -->
      <p class="atx__sr" role="status" aria-live="polite">{{ announce }}</p>

      <div class="atx__summary">
        <!-- 计数在「错误态」与「首屏加载中」不渲染成数字，改由 summaryCountText 给文案 -->
        <span v-if="summaryCountText !== ''" class="atx__count">{{ summaryCountText }}</span>
        <span v-if="multiCommodity" class="atx__chip">{{ t('assets.drawerMultiCommodity') }}</span>
        <span v-if="closed" class="atx__chip">{{ t('assets.drawerClosed') }}</span>
      </div>

      <div class="atx__balance">
        <span class="atx__balance-label">{{ t('assets.drawerBalance') }}</span>
        <MoneyText :amount="amount" :commodity="commodity" size="sm" />
      </div>

      <!-- 首屏骨架：只在「一行都没有」时铺；刷新时旧行留着当过渡，不闪白 -->
      <div v-if="showSkeleton" class="atx__skeleton" role="status">
        <span class="atx__sr">{{ t('assets.drawerLoading') }}</span>
        <SkeletonBlock v-for="row in SKELETON_ROWS" :key="row" variant="line" />
      </div>

      <div v-else-if="loadError !== ''" class="atx__error" role="alert">
        <p class="atx__error-text">{{ loadError }}</p>
        <button type="button" class="atx__retry" @click="retry">{{ t('common.retry') }}</button>
      </div>

      <p v-else-if="rows.length === 0" class="atx__empty" role="status">
        {{ t('assets.drawerEmpty') }}
      </p>

      <ul v-else class="atx__list">
        <li v-for="row in rows" :key="row.id" class="atx__item">
          <TxnRow :view="row" variant="drawer" :interactive="true" @open="openDetail(row.id)" />
        </li>
      </ul>

      <div v-if="hasMore && !loading" class="atx__more">
        <button type="button" class="atx__more-btn" :disabled="loadingMore" @click="loadMore">
          {{ loadingMore ? t('assets.drawerLoadingMore') : t('assets.drawerLoadMore') }}
        </button>
        <p v-if="loadMoreError !== ''" class="atx__more-error" role="alert">{{ loadMoreError }}</p>
      </div>
    </div>

    <template #footer>
      <button type="button" class="atx__detail" @click="openDetailPage">
        {{ t('assets.drawerDetailLink') }} ›
      </button>
    </template>
  </SelectSheet>
</template>

<style scoped>
.atx {
  /* 骨架屏换成列表时高度不塌陷，抽屉不"跳一下" */
  min-height: 280px;
}

/* 视觉隐藏（与 StateCard / TxnRow 同口径） */
.atx__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

.atx__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: var(--fb-space-2);
}

.atx__count {
  color: var(--fb-sub);
  font-size: 12px;
}

.atx__chip {
  padding: 1px 8px;
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-pill);
  background: var(--fb-soft);
  color: var(--fb-sub);
  font-size: 11px;
  line-height: 1.6;
}

.atx__balance {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: var(--fb-space-2);
  padding: 8px 10px;
  border-radius: var(--fb-radius-input);
  background: var(--fb-soft);
}

.atx__balance-label {
  color: var(--fb-sub);
  font-size: 12px;
}

.atx__skeleton {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: var(--fb-space-2);
}

.atx__error {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--fb-space-2);
  padding: var(--fb-space-4) 0;
}

.atx__error-text {
  margin: 0;
  color: var(--fb-danger-ink);
  font-size: 13px;
  line-height: 1.6;
}

.atx__retry {
  min-height: 36px;
  padding: 6px 14px;
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-pill);
  background: var(--fb-card);
  color: var(--fb-sub);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.atx__empty {
  margin: 0;
  padding: 28px 0;
  color: var(--fb-sub);
  font-size: 13px;
  text-align: center;
}

.atx__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.atx__item + .atx__item {
  border-top: 1px solid var(--fb-line);
}

.atx__more {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding-top: var(--fb-space-3);
}

.atx__more-btn {
  min-height: 44px;
  padding: 8px 20px;
  border: 1px solid var(--fb-blue);
  border-radius: var(--fb-radius-pill);
  background: var(--fb-card);
  color: var(--fb-blue);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.atx__more-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.atx__more-error {
  margin: 0;
  color: var(--fb-danger-ink);
  font-size: 12px;
}

.atx__detail {
  width: 100%;
  min-height: 44px;
  border: none;
  background: transparent;
  color: var(--fb-blue);
  font-family: inherit;
  font-size: 13px;
  font-weight: 700;
  text-align: center;
  cursor: pointer;
}

.atx__retry:focus-visible,
.atx__more-btn:focus-visible,
.atx__detail:focus-visible {
  outline: 2px solid var(--fb-blue);
  outline-offset: 2px;
}
</style>
