<script setup lang="ts">
/**
 * 「问一问」结果浮层（nlq P0 Round 2，当前页弹层，不改变路由）
 *
 * 交互范式沿用项目既有底座：复用 `SelectSheet`（PC ≥900 居中模态、移动端贴底抽屉、
 * 滚动锁 / 焦点管理 / ESC 关闭全部继承，零重写）。
 *
 * 内容三段：
 * 1. **问句回显**：用户原话 + 口径说明行（统计区间 / 仅支出不含收入与内部转账 /
 *    分币种不混加 / 分类前缀），口径必须与实际计算一致；
 * 2. **分类排行**（核心答案）：`core/reports.categoryShares` + `core/stats.statsTotals`
 *    聚合（**不改 core 文件**），视图层只做「按 category 前缀筛分录」与「Top8 + 其他归并」；
 *    金额格式化走 `core/Money`，占比条纯 CSS 宽度（禁止 echarts）；
 * 3. **跨月如实说明**：P0 结果页是单月口径（/stats 同口径）；跨月问法只统计覆盖区间的
 *    最后一个自然月，并在口径行明确写出实际区间，绝不让人误以为算了三个月。
 *
 * 唯一的 router.push 场景：「在统计页看全部」次路径（透传同一 query）。
 */
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { formatMoney, Money } from '@/core/Money'
import {
  lastMonthOf,
  monthKeyOfDate,
  spanMonthCount,
  type NlQuery,
  type TimeRange,
} from '@/core/nlq'
import { categoryShares, type CategoryShare } from '@/core/reports'
import { statsTotals } from '@/core/stats'
import { transactionApi } from '@/api/client'
import type { TransactionView } from '@/api/types'
import type { ReportTxn } from '@/core/reports'
import { useLedgerDataStore } from '@/stores/ledgerData'
import SelectSheet from '@/components/shell/SelectSheet.vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    /** 已确认执行的查询（null 时不加载）。 */
    query: NlQuery | null
    /** 用户原话（问句回显）。 */
    text: string
    /** 「在统计页看全部」的次路径 query（statsQueryOf 产物）；null 时不给次路径。 */
    statsQuery?: Record<string, string> | null
  }>(),
  {
    statsQuery: null,
  },
)

const emit = defineEmits<{
  close: []
}>()

const router = useRouter()
const ledger = useLedgerDataStore()

/** 排行保留条数（与 /stats 环图同口径），超出归并「其他」。 */
const TOP_N = 8

/** 单币种分组：支出合计 + Top 排行（其他已归并）。 */
interface CurrencyBreakdown {
  commodity: string
  total: string
  rows: CategoryShare[]
  /** 归并后的「其他」金额（Money 定点；无归并时为 null）。 */
  otherAmount: string | null
  otherRatio: number
}

type LoadState = 'loading' | 'error' | 'ready'

const state = ref<LoadState>('loading')
const breakdown = ref<CurrencyBreakdown[]>([])
/** 实际统计区间（单月口径，`YYYY-MM-DD` 半开）。 */
const effective = ref<TimeRange | null>(null)

const monthLabelOf = (dayKey: string): string => {
  const year = Number(dayKey.slice(0, 4))
  const month = Number(dayKey.slice(5, 7))
  return `${year}年${month}月`
}

/** 浮层标题按意图区分（避免「趋势 / 对比」问法标题也写成同一句）。 */
const sheetTitle = computed<string>(() => {
  switch (props.query?.intent) {
    case 'expense_total':
      return '问问账的结果：支出合计'
    case 'expense_breakdown':
      return '问问账的结果：支出构成'
    default:
      // compare / trend：P0 只交付分类排行，标题不出现「对比 / 趋势」承诺。
      return '问问账的结果：P0 分类排行'
  }
})

/**
 * 意图差异说明（显式降级）：趋势 / 对比在 P0 只交付「区间末月的分类排行」，
 * 文案只出现「先看分类排行 / P1 支持」的降级表述，**不得出现任何承诺性表述
 * （对比结果 / 趋势图）**——确认条与浮层是同一口径。
 */
const intentNote = computed<string | null>(() => {
  const intent = props.query?.intent
  if (intent === 'expense_trend') {
    return 'P0 先给你分类排行；跨月趋势在 P1 支持（当前按区间末月统计）。'
  }
  if (intent === 'expense_compare') {
    return 'P0 先给你分类排行；跨月对比在 P1 支持（当前按区间末月统计）。'
  }
  return null
})

/** 口径说明行（与实际计算严格一致）。 */
const scopeText = computed<string>(() => {
  if (props.query === null) {
    return ''
  }
  const parts: string[] = ['仅支出（不含收入与内部转账）', '分币种展示不混加']
  if (props.query.categoryPrefix !== null) {
    const label = props.query.categoryLabel ?? props.query.categoryPrefix
    parts.unshift(`分类：${label}（前缀 ${props.query.categoryPrefix}）`)
  }
  return `口径：${parts.join(' · ')}`
})

/** 跨月事实：问法覆盖 N 个月但只统计最后一月 → 如实说明。 */
const spanNote = computed<string | null>(() => {
  if (props.query === null || effective.value === null) {
    return null
  }
  const span = spanMonthCount(props.query.range)
  if (span <= 1) {
    return null
  }
  return `问法覆盖 ${span} 个月；本页 P0 单月口径，仅统计 ${monthLabelOf(effective.value.from)}（${effective.value.from} 起，不含 ${effective.value.to}）`
})

/** 单月统计区间行（总是展示，口径不靠猜）。 */
const windowText = computed<string>(() => {
  if (effective.value === null) {
    return ''
  }
  return `统计区间：${monthLabelOf(effective.value.from)}（${effective.value.from} ~ ${effective.value.to}，不含端点）`
})

/** 区间内交易日过滤（半开）。 */
function inWindow(txn: TransactionView, range: TimeRange): boolean {
  return txn.date >= range.from && txn.date < range.to
}

/** 分类前缀过滤：只在**分录级**筛（同一交易里其它分类不混入）。 */
function filterByCategory(txns: TransactionView[], prefix: string | null): ReportTxn[] {
  if (prefix === null) {
    return txns
  }
  const out: ReportTxn[] = []
  for (const txn of txns) {
    const postings = txn.postings.filter((posting) => posting.account.startsWith(prefix))
    if (postings.length === 0) {
      continue
    }
    out.push({ ...txn, postings })
  }
  return out
}

/** 快照是否覆盖该月（fullReady 视为全覆盖）。 */
function covered(range: TimeRange): boolean {
  if (ledger.fullReady) {
    return true
  }
  return ledger.hasMonthWindow(range.from.slice(0, 7))
}

/** 取区间交易：快照优先（不重复请求），缺口走既有全量接口（不传 limit）。 */
async function fetchTxns(range: TimeRange): Promise<TransactionView[]> {
  if (covered(range)) {
    return ledger.txns.filter((txn) => inWindow(txn, range))
  }
  const page = await transactionApi.listPage({ from: range.from, to: range.to })
  const rows = Array.isArray(page?.transactions) ? page.transactions : []
  return rows.filter((txn) => inWindow(txn, range))
}

/** Top N + 「其他」归并（排序由 categoryShares 保证，金额只走 Money）。 */
function topWithOther(shares: CategoryShare[]): {
  rows: CategoryShare[]
  otherAmount: string | null
  otherRatio: number
} {
  if (shares.length <= TOP_N) {
    return { rows: shares, otherAmount: null, otherRatio: 0 }
  }
  const rows = shares.slice(0, TOP_N)
  let other = Money.zero()
  let topRatio = 0
  for (const row of rows) {
    topRatio += row.ratio
  }
  for (const row of shares.slice(TOP_N)) {
    try {
      other = other.plus(Money.from(row.amount))
    } catch {
      // 脏金额跳过（不参与归并，也不静默改数）。
    }
  }
  return { rows, otherAmount: other.toString(), otherRatio: Math.max(0, 1 - topRatio) }
}

/** 参与支出的币种集合（按出现序，不做集合运算，保持确定性）。 */
function expenseCommodities(
  txns: ReadonlyArray<{ postings: ReadonlyArray<{ account?: string; commodity: string }> }>,
): string[] {
  const out: string[] = []
  for (const txn of txns) {
    for (const posting of txn.postings) {
      const account = posting.account ?? ''
      if (account.startsWith('Expenses:') && posting.commodity !== '' && out.indexOf(posting.commodity) < 0) {
        out.push(posting.commodity)
      }
    }
  }
  return out
}

/** 加载并聚合（视图层只做筛选与归并，聚合函数全部来自既有 core）。 */
async function load(): Promise<void> {
  const query = props.query
  if (query === null) {
    return
  }
  state.value = 'loading'
  breakdown.value = []
  const window = lastMonthOf(query.range)
  if (window === null) {
    state.value = 'error'
    return
  }
  effective.value = window
  try {
    const txns = filterByCategory(await fetchTxns(window), query.categoryPrefix)
    const accounts = ledger.accounts
    const groups: CurrencyBreakdown[] = []
    for (const commodity of expenseCommodities(txns)) {
      const shares = categoryShares(txns.slice(), accounts, commodity, 200, 'Expenses')
      if (shares.length === 0) {
        continue
      }
      const totals = statsTotals(txns, accounts, commodity)
      const picked = topWithOther(shares)
      groups.push({
        commodity,
        total: totals.expense,
        rows: picked.rows,
        otherAmount: picked.otherAmount,
        otherRatio: picked.otherRatio,
      })
    }
    breakdown.value = groups
    state.value = 'ready'
  } catch {
    state.value = 'error'
  }
}

// 打开（或换查询）即加载；关闭不清理（再次打开同一 query 有数据可复用）。
watch(
  () => [props.open, props.query] as const,
  ([open, query]) => {
    if (open && query !== null) {
      void load()
    }
  },
  { immediate: true },
)

/** 占比条宽度（纯 CSS，ratio 仅供几何量）。 */
function barWidth(ratio: number): string {
  const clamped = Math.max(0, Math.min(1, ratio))
  return `${Number((clamped * 100).toFixed(1))}%`
}

/** 占比百分比文案（ratio 为绘图口径，不是金额）。 */
function percentText(ratio: number): string {
  if (ratio <= 0) {
    return '0%'
  }
  const percent = ratio * 100
  return percent >= 10 ? `${Math.round(percent)}%` : `${percent.toFixed(1)}%`
}

function requestClose(): void {
  emit('close')
}

/** 次路径：在统计页看全部（唯一的 router.push 场景）。 */
function openStats(): void {
  const target = props.statsQuery
  emit('close')
  if (target === null) {
    return
  }
  void router.push({ name: 'stats', query: target })
}

/** 统计区间月键（观测 / 测试用）。 */
const effectiveMonthKey = computed<string>(() =>
  effective.value === null ? '' : effective.value.from.slice(0, 7),
)
</script>

<template>
  <SelectSheet
    :open="open"
    :title="sheetTitle"
    :dialog-label="sheetTitle"
    @close="requestClose"
  >
    <template #footer>
      <div class="nlr__actions">
        <button type="button" class="nlr__close" data-testid="nlr-close" @click="requestClose">关闭</button>
        <button
          v-if="statsQuery !== null"
          type="button"
          class="nlr__stats"
          data-testid="nlr-open-stats"
          @click="openStats"
        >在统计页看全部</button>
      </div>
    </template>

    <div class="nlr" data-testid="nlr" :data-effective="effectiveMonthKey">
      <p class="nlr__echo" data-testid="nlr-echo">「{{ text }}」</p>
      <p class="nlr__scope" data-testid="nlr-scope">{{ scopeText }}</p>
      <p class="nlr__window" data-testid="nlr-window">{{ windowText }}</p>
      <p v-if="spanNote !== null" class="nlr__span" data-testid="nlr-span">
        {{ spanNote }}
      </p>
      <p v-if="intentNote !== null" class="nlr__span" data-testid="nlr-intent-note">
        {{ intentNote }}
      </p>

      <p v-if="state === 'loading'" class="nlr__state" role="status">正在统计…</p>
      <div v-else-if="state === 'error'" class="nlr__state nlr__state--err" role="alert">
        <span>统计失败，请重试</span>
        <button type="button" class="nlr__retry" data-testid="nlr-retry" @click="load">重试</button>
      </div>
      <template v-else>
        <p v-if="breakdown.length === 0" class="nlr__state" data-testid="nlr-empty">
          该区间没有支出记录。
        </p>
        <section
          v-for="group in breakdown"
          :key="group.commodity"
          class="nlr__group"
          :data-commodity="group.commodity"
        >
          <header class="nlr__group-head">
            <span class="nlr__group-cur">{{ group.commodity }}</span>
            <span class="nlr__group-total">支出合计 {{ formatMoney(group.total, group.commodity) }}</span>
          </header>
          <ul class="nlr__rows">
            <li
              v-for="row in group.rows"
              :key="String(row.id)"
              class="nlr__row"
              data-testid="nlr-row"
            >
              <span class="nlr__label">{{ row.label }}</span>
              <span class="nlr__amount">{{ formatMoney(row.amount, group.commodity) }}</span>
              <span class="nlr__pct">{{ percentText(row.ratio) }}</span>
              <span class="nlr__bar" aria-hidden="true">
                <i :style="{ width: barWidth(row.ratio) }" />
              </span>
            </li>
            <li v-if="group.otherAmount !== null" class="nlr__row nlr__row--other" data-testid="nlr-other">
              <span class="nlr__label">其他</span>
              <span class="nlr__amount">{{ formatMoney(group.otherAmount, group.commodity) }}</span>
              <span class="nlr__pct">{{ percentText(group.otherRatio) }}</span>
              <span class="nlr__bar" aria-hidden="true">
                <i :style="{ width: barWidth(group.otherRatio) }" />
              </span>
            </li>
          </ul>
        </section>
      </template>
    </div>
  </SelectSheet>
</template>

<style scoped>
.nlr__echo {
  margin: 0;
  color: var(--fb-ink-deep);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.6;
}

.nlr__scope,
.nlr__window {
  margin: 6px 0 0;
  color: var(--fb-sub);
  font-size: 11px;
  line-height: 1.6;
}

.nlr__span {
  margin: 6px 0 0;
  padding: 6px 10px;
  border-radius: var(--fb-radius-input);
  background: var(--fb-soft);
  color: var(--fb-ink);
  font-size: 11px;
  line-height: 1.6;
}

.nlr__state {
  margin: 14px 0 0;
  color: var(--fb-sub);
  font-size: 12px;
}

.nlr__state--err {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--fb-danger-ink);
}

.nlr__retry {
  border: none;
  background: transparent;
  color: var(--fb-danger-ink);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
}

.nlr__group {
  margin: 14px 0 0;
}

.nlr__group-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--fb-line);
}

.nlr__group-cur {
  color: var(--fb-ink-deep);
  font-size: 13px;
  font-weight: 700;
}

.nlr__group-total {
  color: var(--fb-sub);
  font-size: 12px;
  font-variant-numeric: var(--fb-font-numeric);
}

.nlr__rows {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
}

.nlr__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  grid-template-areas:
    'label amount pct'
    'bar bar bar';
  gap: 2px 10px;
  padding: 7px 0;
}

.nlr__label {
  grid-area: label;
  min-width: 0;
  overflow: hidden;
  color: var(--fb-ink);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nlr__amount {
  grid-area: amount;
  color: var(--fb-ink);
  font-size: 13px;
  font-variant-numeric: var(--fb-font-numeric);
}

.nlr__pct {
  grid-area: pct;
  min-width: 44px;
  color: var(--fb-sub);
  font-size: 11px;
  text-align: right;
  font-variant-numeric: var(--fb-font-numeric);
}

.nlr__bar {
  grid-area: bar;
  display: block;
  height: 4px;
  overflow: hidden;
  border-radius: var(--fb-radius-pill);
  background: var(--fb-soft);
}

.nlr__bar i {
  display: block;
  height: 100%;
  border-radius: var(--fb-radius-pill);
  background: var(--fb-blue);
}

.nlr__row--other .nlr__label {
  color: var(--fb-sub);
}

.nlr__row--other .nlr__bar i {
  background: var(--fb-line-strong);
}

.nlr__actions {
  display: flex;
  gap: 10px;
}

.nlr__close {
  flex: none;
  padding: 9px 18px;
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-pill);
  background: var(--fb-card);
  color: var(--fb-ink);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
}

.nlr__stats {
  flex: 1;
  padding: 9px 18px;
  border: none;
  border-radius: var(--fb-radius-pill);
  background: var(--fb-blue);
  color: var(--fb-white);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.nlr__close:focus-visible,
.nlr__stats:focus-visible {
  outline: 2px solid var(--fb-blue);
  outline-offset: 2px;
}
</style>
