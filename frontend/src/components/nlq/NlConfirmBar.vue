<script setup lang="ts">
/**
 * 「问一问」确认条（nlq P0 / E）
 *
 * 两种形态：
 * - `confirm`（中置信）：「我理解你想问的是：{explanation}。对不对？」
 *   + [确认执行] / [修改]；
 * - `fallback`（低置信 / 未识别）：推荐问法卡片 + 「去搜索页手动筛选」提示
 *   （P0 该按钮仅文案，/search 手动筛选联动 P1 挂载）。
 */
import { SUGGESTED_QUERIES } from '@/core/nlq'

withDefaults(
  defineProps<{
    mode: 'confirm' | 'fallback'
    /** confirm 形态的确认文案主体（不含外壳句式）。 */
    explanation?: string
    /** fallback 形态的推荐问法；缺省用词典定稿四条。 */
    suggestions?: readonly string[]
  }>(),
  {
    explanation: '',
    suggestions: () => SUGGESTED_QUERIES,
  },
)

const emit = defineEmits<{
  confirm: []
  edit: []
  pick: [text: string]
}>()
</script>

<template>
  <div
    v-if="mode === 'confirm'"
    class="nlq-confirm"
    data-testid="nlq-confirm"
    role="status"
  >
    <p class="nlq-confirm__text">我理解你想问的是：{{ explanation }}。对不对？</p>
    <div class="nlq-confirm__actions">
      <button type="button" class="nlq-confirm__ok" data-testid="nlq-confirm-ok" @click="emit('confirm')">确认执行</button>
      <button type="button" class="nlq-confirm__edit" data-testid="nlq-confirm-edit" @click="emit('edit')">修改</button>
    </div>
  </div>
  <div v-else class="nlq-fallback" data-testid="nlq-fallback">
    <p class="nlq-fallback__text">没太听懂这个问题。可以试试这些问法，或去搜索页手动筛选：</p>
    <div class="nlq-fallback__chips" role="group" aria-label="推荐问法">
      <button
        v-for="query in suggestions"
        :key="query"
        type="button"
        class="nlq-fallback__chip"
        @click="emit('pick', query)"
      >{{ query }}</button>
    </div>
    <p class="nlq-fallback__note">「去搜索页手动筛选」入口即将上线，当前可先看推荐问法。</p>
  </div>
</template>

<style scoped>
.nlq-confirm {
  margin: 10px 0 0;
  padding: 10px 12px;
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-input);
  background: var(--fb-soft);
}

.nlq-confirm__text {
  margin: 0;
  color: var(--fb-ink);
  font-size: 13px;
  line-height: 1.6;
}

.nlq-confirm__actions {
  display: flex;
  gap: 8px;
  margin: 10px 0 0;
}

.nlq-confirm__ok {
  padding: 7px 16px;
  border: none;
  border-radius: var(--fb-radius-pill);
  background: var(--fb-blue);
  color: var(--fb-white);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.nlq-confirm__edit {
  padding: 7px 16px;
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-pill);
  background: var(--fb-card);
  color: var(--fb-ink);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
}

.nlq-confirm__ok:focus-visible,
.nlq-confirm__edit:focus-visible {
  outline: 2px solid var(--fb-blue);
  outline-offset: 2px;
}

.nlq-fallback {
  margin: 10px 0 0;
  padding: 10px 12px;
  border: 1px dashed var(--fb-line);
  border-radius: var(--fb-radius-input);
  background: var(--fb-soft);
}

.nlq-fallback__text,
.nlq-fallback__note {
  margin: 0;
  color: var(--fb-sub);
  font-size: 12px;
  line-height: 1.6;
}

.nlq-fallback__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0 0;
}

.nlq-fallback__chip {
  padding: 6px 12px;
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-pill);
  background: var(--fb-card);
  color: var(--fb-ink);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.nlq-fallback__chip:focus-visible {
  outline: 2px solid var(--fb-blue);
  outline-offset: 2px;
}

.nlq-fallback__note {
  margin: 8px 0 0;
  font-size: 11px;
}
</style>
