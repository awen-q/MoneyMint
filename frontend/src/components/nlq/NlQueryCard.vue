<script setup lang="ts">
/**
 * 「问一问」触发卡片容器（nlq P0 / E，账单页专用）
 *
 * 职责：
 * - 渲染触发引擎的会话卡（默认态首句 + 问问 / 这会儿不用）；
 * - 展开态内嵌输入面板 + 确认条（三档置信度门禁流）；
 * - 查询完成（高/中置信）后**在当前页弹出结果浮层**（NlResultSheet），
 *   **不改变路由**——旧「跳 /stats」行为已按老板拍板废弃；
 * - 冷却静默期提示（累计 5 次划掉 → 「可去设置关闭」）；
 * - 挂载时等账本数据就绪后补评环境触发（节律型需要「当月 ≥1 笔支出」）。
 *
 * 插入位置：账单页 ready 态在指标带之后、折线卡之前（规格 E，StateCard 插槽内）；
 * 非 ready 态（空 / 加载 / 错误）由 BillsView 在 StateCard 外挂同一组件的兜底
 * 实例渲染 —— 回访型触发不依赖账本数据，空账本也要能看到。
 * PC 端断点 900 通栏收窄居中。本组件不参与任何金额聚合（聚合在浮层内复用 core）。
 */
import { computed, ref, watch } from 'vue'

import { statsQueryOf, type NlQuery } from '@/core/nlq'
import { useLedgerDataStore } from '@/stores/ledgerData'
import { useNlqStore, type NlRunOutcome } from '@/stores/nlq'
import NlConfirmBar from './NlConfirmBar.vue'
import NlQueryInput from './NlQueryInput.vue'
import NlResultSheet from './NlResultSheet.vue'

const emit = defineEmits<{
  open: []
  dismiss: []
  submit: [text: string]
  confirm: []
  cancelExpand: []
}>()

const nlq = useNlqStore()

/** 结果浮层状态（当前页弹层，不改变路由）。 */
const sheetOpen = ref(false)
const sheetQuery = ref<NlQuery | null>(null)
const sheetText = ref('')
const sheetStatsQuery = ref<Record<string, string> | null>(null)

/** 有内容才占位（hidden 且无静默提示时不渲染，不挤压首屏）。 */
const visible = computed<boolean>(
  () => nlq.panelState !== 'hidden' || nlq.cooldownHint,
)

/** 静默期提示文案（含截止日；tier=off 不出卡也不出提示）。 */
const silenceHint = computed<string | null>(() => {
  if (!nlq.cooldownHint || nlq.tier === 'off') {
    return null
  }
  const until = nlq.cooldownInfo?.silentUntil ?? ''
  return until === '' ? '问一问已暂时静默，可去设置关闭。' : `问一问已暂时静默（至 ${until}），可去设置关闭。`
})

// 账本数据就绪后补评节律 / 回访（evaluateAmbient 幂等：会话已出卡时恒 null）。
// **刻意不在这里调 `ensure()`**：卡片是子组件、onMounted 早于账单页的
// `setWindowMonth(当月)`，抢先拉数会用「自然月」发窗口请求，导致关注月窗口
// 永远不落地（账单页卡在聚合等待态）。取数职责只属于账单页。
watch(
  () => useLedgerDataStore().loaded,
  (loaded) => {
    if (loaded) {
      nlq.evaluateAmbient(new Date())
    }
  },
  { immediate: true },
)

function onOpen(): void {
  nlq.openCard()
  emit('open')
}

function onDismiss(): void {
  nlq.dismiss()
  emit('dismiss')
}

function onCancelExpand(): void {
  nlq.cancelExpand()
  emit('cancelExpand')
}

function onEdit(): void {
  nlq.editQuery()
}

async function handleOutcome(outcome: NlRunOutcome): Promise<void> {
  if (outcome.action !== 'sheet') {
    return
  }
  // 结果在当前页浮层展示：不改路由、不发额外请求（数据在浮层内按需取）。
  sheetQuery.value = outcome.query
  sheetText.value = nlq.lastQueryText
  sheetStatsQuery.value = statsQueryOf(outcome.compiled.apiParams, outcome.compiled.viewConfig)
  sheetOpen.value = true
}

function onSheetClose(): void {
  sheetOpen.value = false
  // 关闭浮层后恢复提问入口（有卡回默认卡态，无卡回输入面板），
  // 否则查询完成把面板置 hidden 后，同一账户页就再也没有「问问账」入口。
  nlq.reopenEntry()
}

async function onSubmit(text: string): Promise<void> {
  emit('submit', text)
  await handleOutcome(nlq.runQuery(text))
}

async function onConfirm(): Promise<void> {
  emit('confirm')
  await handleOutcome(nlq.confirmQuery())
}
</script>

<template>
  <section v-if="visible" class="nlq-card" data-testid="nlq-card">
    <p v-if="silenceHint !== null" class="nlq-card__silence" role="status" data-testid="nlq-silence-hint">
      {{ silenceHint }}
    </p>

    <!-- 默认态：触发类型首句 + 主按钮 / 划掉 -->
    <template v-if="nlq.panelState === 'card' && nlq.sessionCard !== null">
      <p class="nlq-card__headline" data-testid="nlq-headline">{{ nlq.sessionCard.headline }}</p>
      <div class="nlq-card__actions">
        <button type="button" class="nlq-card__primary" data-testid="nlq-open" @click="onOpen">问问</button>
        <button type="button" class="nlq-card__ghost" data-testid="nlq-dismiss" @click="onDismiss">这会儿不用</button>
      </div>
    </template>

    <!-- 展开态：输入面板（confirm 档追加确认条） -->
    <template v-else-if="nlq.panelState === 'input' || nlq.panelState === 'confirm'">
      <NlQueryInput @submit="onSubmit" @cancel="onCancelExpand" />
      <NlConfirmBar
        v-if="nlq.panelState === 'confirm' && nlq.parseResult !== null"
        mode="confirm"
        :explanation="nlq.parseResult.explanation"
        @confirm="onConfirm"
        @edit="onEdit"
      />
    </template>

    <!-- 降级态：推荐问法（零网络请求） -->
    <template v-else-if="nlq.panelState === 'fallback' && nlq.parseResult !== null">
      <NlConfirmBar
        mode="fallback"
        :suggestions="nlq.parseResult.suggestions"
        @pick="onSubmit"
        @cancel="onCancelExpand"
      />
    </template>
  </section>

  <!-- 结果浮层（当前页弹层；唯一 router.push 场景在浮层内的「在统计页看全部」） -->
  <NlResultSheet
    :open="sheetOpen"
    :query="sheetQuery"
    :text="sheetText"
    :stats-query="sheetStatsQuery"
    @close="onSheetClose"
  />
</template>

<style scoped>
.nlq-card {
  margin: 14px 0 0;
  padding: 12px 14px;
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-card);
  background: var(--fb-card);
  box-shadow: var(--fb-shadow-card);
}

.nlq-card__silence {
  margin: 0;
  color: var(--fb-sub);
  font-size: 12px;
  line-height: 1.6;
}

.nlq-card__headline {
  margin: 0;
  color: var(--fb-ink);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.6;
}

.nlq-card__actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 12px 0 0;
}

.nlq-card__primary {
  padding: 8px 20px;
  border: none;
  border-radius: var(--fb-radius-pill);
  background: var(--fb-blue);
  color: var(--fb-white);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.nlq-card__ghost {
  padding: 8px 16px;
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-pill);
  background: transparent;
  color: var(--fb-sub);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
}

.nlq-card__primary:focus-visible,
.nlq-card__ghost:focus-visible {
  outline: 2px solid var(--fb-blue);
  outline-offset: 2px;
}

@media (min-width: 900px) {
  /* PC 通栏收窄居中（断点 900，规格 E）。 */
  .nlq-card {
    max-width: 640px;
    margin-left: auto;
    margin-right: auto;
  }
}
</style>
