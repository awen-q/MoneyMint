<script setup lang="ts">
/**
 * 应用壳（批 1）
 *
 * 业务页套 L-01 单布局（PC 侧栏 / 移动底栏）；登录、待邀请、改密三张
 * 独立全屏页不套布局，与 v2 原型一致。版本标识来自构建期注入，
 * 经 core/appVersion.ts 消费（版本事实源唯一，不直接引 define 常量）。
 */
import { computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'

import AppLayout from '@/components/AppLayout.vue'
import { APP_VERSION } from '@/core/appVersion'
import { useNlqStore } from '@/stores/nlq'

const route = useRoute()
const standalone = computed(() => route.meta.standalone === true)

/** 独立页右下角角标文案：构建 hash 存在时拼上，git 失败注入空串则降级只留版本。 */
const versionText = computed(() => {
  const hash = APP_VERSION.buildHash
  return hash === ''
    ? `FamBean v${APP_VERSION.version}`
    : `FamBean v${APP_VERSION.version} · ${hash}`
})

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
    <div class="app-standalone__version">{{ versionText }}</div>
  </div>
</template>

<style scoped>
.app-standalone {
  min-height: 100vh;
  background: var(--fb-bg);
  color: var(--fb-ink);
}

/* 版本角标：悬浮右下角不占文档流，不推内容也不拦截点击；
   bottom 抬高避让 iOS 底部手势区（safe-area）。z-index 高于独立页
   hero/面板（1/2），低于全局浮层遮罩；fixed / pointer-events 均为
   Safari 14.1 安全特性。 */
.app-standalone__version {
  position: fixed;
  right: 12px;
  bottom: calc(8px + env(safe-area-inset-bottom, 0px));
  z-index: 5;
  font-size: 11px;
  color: var(--fb-sub);
  opacity: 0.6;
  pointer-events: none;
  font-variant-numeric: var(--fb-font-numeric);
}
</style>
