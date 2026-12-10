<script setup lang="ts">
/**
 * 「问一问」统计页顶部细条（nlq P0 / E，Round 2）
 *
 * 位于 /stats hero 之下、工具卡（统计 / 标签子页 tab）之上的细条；点击展开
 * 复用输入面板。**不参与触发引擎**：不读偏好、不出会话卡、不动冷却计数，
 * 只做「输入 → 解析 → 三档门禁 → 编译 → 当前页弹结果浮层」这一条链路。
 * 查询完成不改变路由（唯一 router.push 在结果浮层的「在统计页看全部」次路径）。
 */
import { computed, ref } from 'vue'

import { compile, parse, SUGGESTED_QUERIES, statsQueryOf, type NlQuery, type ParseResult } from '@/core/nlq'
import { usePeriodStore } from '@/stores/period'
import NlConfirmBar from './NlConfirmBar.vue'
import NlQueryInput from './NlQueryInput.vue'
import NlResultSheet from './NlResultSheet.vue'

const period = usePeriodStore()

const expanded = ref(false)
const parseResult = ref<ParseResult | null>(null)
const confirming = ref(false)
const fallback = ref(false)
/** 最近一次提交的原文（mid 档确认后浮层回显用）。 */
const lastText = ref('')

/** 结果浮层状态（当前页弹层，不改变路由）。 */
const sheetOpen = ref(false)
const sheetQuery = ref<NlQuery | null>(null)
const sheetText = ref('')
const sheetStatsQuery = ref<Record<string, string> | null>(null)

/** fallback 态的推荐问法（解析失败无结果时退词典定稿）。 */
const suggestions = computed<readonly string[]>(() =>
  parseResult.value === null ? SUGGESTED_QUERIES : parseResult.value.suggestions,
)

function reset(): void {
  expanded.value = false
  parseResult.value = null
  confirming.value = false
  fallback.value = false
}

/** 打开结果浮层（编译失败按降级处理，不发请求）。 */
function openResult(query: NlQuery, text: string): void {
  const compiled = compile(query, period.commodity)
  if (!compiled.ok) {
    confirming.value = false
    fallback.value = true
    return
  }
  sheetQuery.value = query
  sheetText.value = text
  sheetStatsQuery.value = statsQueryOf(compiled.apiParams, compiled.viewConfig)
  sheetOpen.value = true
  reset()
}

async function onSubmit(text: string): Promise<void> {
  lastText.value = text
  const result = parse(text, new Date())
  parseResult.value = result
  if (result.tier === 'high' && result.query !== null) {
    openResult(result.query, text)
    return
  }
  if (result.tier === 'mid') {
    confirming.value = true
    fallback.value = false
    return
  }
  confirming.value = false
  fallback.value = true
}

async function onConfirm(): Promise<void> {
  const result = parseResult.value
  if (result === null || result.query === null) {
    reset()
    return
  }
  openResult(result.query, lastText.value)
}

function onEdit(): void {
  confirming.value = false
}

function onSheetClose(): void {
  sheetOpen.value = false
}
</script>

<template>
  <section class="nlq-strip" data-testid="nlq-strip">
    <button
      v-if="!expanded"
      type="button"
      class="nlq-strip__bar"
      data-testid="nlq-strip-toggle"
      @click="expanded = true"
    >
      <span class="nlq-strip__icon" aria-hidden="true">💬</span>
      <span class="nlq-strip__text">问问账：这个月钱花哪儿了？</span>
      <span class="nlq-strip__arrow" aria-hidden="true">›</span>
    </button>
    <template v-else>
      <NlQueryInput @submit="onSubmit" @cancel="reset" />
      <NlConfirmBar
        v-if="confirming && parseResult !== null"
        mode="confirm"
        :explanation="parseResult.explanation"
        @confirm="onConfirm"
        @edit="onEdit"
      />
      <NlConfirmBar v-else-if="fallback" mode="fallback" :suggestions="suggestions" @pick="onSubmit" />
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
.nlq-strip {
  margin: 12px 0 0;
}

.nlq-strip__bar {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 10px 14px;
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-pill);
  background: var(--fb-card);
  color: var(--fb-ink);
  font-family: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.nlq-strip__bar:focus-visible {
  outline: 2px solid var(--fb-blue);
  outline-offset: 2px;
}

.nlq-strip__icon {
  flex: none;
}

.nlq-strip__text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nlq-strip__arrow {
  flex: none;
  color: var(--fb-sub);
}

@media (min-width: 900px) {
  /* PC 通栏收窄居中（断点 900，规格 E）。 */
  .nlq-strip__bar {
    max-width: 640px;
    margin-left: auto;
    margin-right: auto;
  }
}
</style>
