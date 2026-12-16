<script setup lang="ts">
import { ref } from 'vue';
import { NButton, NFlex } from 'naive-ui';
import { RefreshCw } from 'lucide-vue-next';
import TestPlanGridSheet from './TestPlanGridSheet.vue';

/** DFX计划页面：仅保留整体表格，页面头部提供刷新入口。 */
const sheetRef = ref<InstanceType<typeof TestPlanGridSheet> | null>(null);
const refreshing = ref(false);

async function refresh() {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    await sheetRef.value?.refresh();
  } finally {
    refreshing.value = false;
  }
}
</script>

<template>
  <article class="test-plan-page">
    <header class="header tp-header">
      <h1>DFX计划</h1>
      <NFlex class="tp-header-actions" align="center" :size="8" wrap>
        <NButton
          size="small"
          data-action="refresh"
          title="刷新表格数据"
          :loading="refreshing"
          :disabled="refreshing"
          @click="refresh"
        >
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          刷新
        </NButton>
      </NFlex>
    </header>
    <TestPlanGridSheet ref="sheetRef" />
  </article>
</template>

<style scoped>
.test-plan-page {
  display: flex;
  flex-direction: column;
  flex: 1;
  gap: 12px;
  min-width: 0;
  min-height: 0;
}
.tp-header {
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 10px 18px;
  margin-bottom: 0;
}
.tp-header h1 {
  margin: 0;
}
.tp-header-actions {
  flex-wrap: wrap;
  justify-content: flex-end;
}
</style>
