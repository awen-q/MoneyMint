<script setup lang="ts">
/**
 * 应用壳（批 1）
 *
 * 业务页套 L-01 单布局（PC 侧栏 / 移动底栏）；登录、待邀请、改密三张
 * 独立全屏页不套布局，与 v2 原型一致。版本标识来自构建期注入。
 */
import { computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'

import AppLayout from '@/components/AppLayout.vue'
import { useNlqStore } from '@/stores/nlq'

const route = useRoute()
const version = __APP_VERSION__
const standalone = computed(() => route.meta.standalone === true)

// 「问一问」会话初始化（nlq P0）：装载偏好、记录打开日、评估回访型触发。
// 节律型需要账本数据，由账单页 NlQueryCard 数据就绪后补评；行为型由
// ledgerData 的 local-write 挂钩驱动。失败静默（存储不可用不影响主流程）。
onMounted(() => {
  useNlqStore().initSession(new Date())
})
</script>

<template>
  <AppLayout v-if="!standalone">
    <RouterView />
  </AppLayout>
  <div v-else class="app-standalone">
    <RouterView />
    <div class="app-standalone__version">FamBean v{{ version }}</div>
  </div>
</template>

<style scoped>
.app-standalone {
  min-height: 100vh;
  background: var(--fb-bg);
  color: var(--fb-ink);
}

.app-standalone__version {
  padding: 16px;
  text-align: center;
  font-size: 11px;
  color: var(--fb-sub);
  font-variant-numeric: var(--fb-font-numeric);
}
</style>
