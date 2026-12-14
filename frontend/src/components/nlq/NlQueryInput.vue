<script setup lang="ts">
/**
 * 「问一问」输入面板（nlq P0 / E）
 *
 * 输入框（placeholder 定稿）+ 横滑问法 chips（点击 chip 即提交）。
 * 纯展示组件：不持有查询状态，提交经 emit 上抛给宿主（卡片 / 统计页细条）。
 * 文案为 product 定稿中文（nlq 域 P0 不进 i18n 词典：NLU 词表与文案同为
 * 中文数据，英文问法不在 P0 范围）。
 */
import { ref } from 'vue'

import { SUGGESTED_QUERIES } from '@/core/nlq'

const emit = defineEmits<{
  submit: [text: string]
  cancel: []
}>()

/** 输入草稿（宿主不回填：提交后本组件自清）。 */
const draft = ref('')

function submit(): void {
  const text = draft.value.trim()
  if (text === '') {
    return
  }
  emit('submit', text)
  draft.value = ''
}
</script>

<template>
  <div class="nlq-input">
    <div class="nlq-input__row">
      <input
        v-model="draft"
        class="nlq-input__field"
        type="text"
        placeholder="问问账：这个月钱花哪儿了？"
        aria-label="问问账"
        data-testid="nlq-input-field"
        @keydown.enter.prevent="submit"
      />
      <button
        type="button"
        class="nlq-input__go"
        :disabled="draft.trim() === ''"
        data-testid="nlq-input-submit"
        @click="submit"
      >问问</button>
      <button
        type="button"
        class="nlq-input__close"
        aria-label="收起问一问"
        data-testid="nlq-input-cancel"
        @click="emit('cancel')"
      >✕</button>
    </div>
    <div class="nlq-input__chips" role="group" aria-label="推荐问法">
      <button
        v-for="query in SUGGESTED_QUERIES"
        :key="query"
        type="button"
        class="nlq-input__chip"
        @click="emit('submit', query)"
      >{{ query }}</button>
    </div>
  </div>
</template>

<style scoped>
.nlq-input__row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.nlq-input__field {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-input);
  background: var(--fb-card);
  color: var(--fb-ink);
  font-family: inherit;
  /* iOS 聚焦缩放：真实输入框字号必须 >= 16px，否则 Safari 会自动放大整页。 */
  font-size: 16px;
}

.nlq-input__field:focus-visible {
  outline: 2px solid var(--fb-blue);
  outline-offset: 1px;
}

.nlq-input__field::placeholder {
  color: var(--fb-sub);
}

.nlq-input__go {
  flex: none;
  height: 36px;
  padding: 0 14px;
  border: none;
  border-radius: var(--fb-radius-input);
  background: var(--fb-blue);
  color: var(--fb-white);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.nlq-input__go:disabled {
  opacity: 0.5;
  cursor: default;
}

.nlq-input__close {
  flex: none;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-input);
  background: var(--fb-card);
  color: var(--fb-sub);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
}

.nlq-input__chip,
.nlq-input__close:focus-visible,
.nlq-input__go:focus-visible {
  outline-offset: 2px;
}

.nlq-input__chips {
  display: flex;
  gap: 8px;
  margin: 10px 0 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.nlq-input__chips::-webkit-scrollbar {
  display: none;
}

.nlq-input__chip {
  flex: none;
  padding: 6px 12px;
  border: 1px solid var(--fb-line);
  border-radius: var(--fb-radius-pill);
  background: var(--fb-soft);
  color: var(--fb-ink);
  font-family: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.nlq-input__chip:focus-visible {
  outline: 2px solid var(--fb-blue);
  outline-offset: 2px;
}

@media (min-width: 900px) {
  /* PC 通栏收窄居中（断点 900，规格 E）。 */
  .nlq-input {
    max-width: 560px;
    margin: 0 auto;
  }
}
</style>
