<script setup lang="ts">
/**
 * 环境运维页：统一页头 + 运维总览 / AI运维 / 运维配置 三个页签。
 * 数据来源：各页签组件自行请求；平台产品经 PlatformProduct 判定（ACG 隐藏采集记录入口）。
 * 约定：无 props，入口经 window 事件 ops-activate/ops-deactivate 与 defineExpose；
 * 旧全局桥接（采集记录/批量操作）仍由 AppShell 中的宿主提供。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { NButton } from 'naive-ui';
import { Activity, ListChecks, RefreshCw } from 'lucide-vue-next';
import OpsOverviewTab from './OpsOverviewTab.vue';
import OpsAiTab from './OpsAiTab.vue';
import OpsConfigTab from './OpsConfigTab.vue';
import { OPS_TABS, currentProductCode, isAcgProduct, type OpsTabKey } from './opsPageModel';

const acgProduct = computed(() => isAcgProduct(currentProductCode()));
const activeTab = ref<OpsTabKey>('overview');
const overviewRef = ref<InstanceType<typeof OpsOverviewTab> | null>(null);
const aiRef = ref<InstanceType<typeof OpsAiTab> | null>(null);
const configRef = ref<InstanceType<typeof OpsConfigTab> | null>(null);

function switchTab(tab: OpsTabKey): void {
  activeTab.value = tab;
}

function refreshActive(): void {
  if (activeTab.value === 'overview') overviewRef.value?.refresh();
  else if (activeTab.value === 'ai') aiRef.value?.refresh();
  else configRef.value?.refresh();
}

function openCollectRecords(): void {
  window.openCollectLogsListModal?.();
}

function openBatchOps(): void {
  window.openBatchOpsModal?.();
}

function viewDetail(id: number | string): void {
  window.switchPage?.('testclaw-detail', { id: String(id) });
}

function activate(): void {
  refreshActive();
}

function deactivate(): void {
  // 保留各页签当前状态，仅由子页签自行清理临时请求
}

function onEnvironmentsChanged(): void {
  refreshActive();
}

onMounted(() => {
  window.addEventListener('ops-activate', activate);
  window.addEventListener('ops-deactivate', deactivate);
  window.addEventListener('ops-environments-changed', onEnvironmentsChanged);
  const pageEl = document.getElementById('page-ops');
  if (pageEl && !pageEl.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('ops-activate', activate);
  window.removeEventListener('ops-deactivate', deactivate);
  window.removeEventListener('ops-environments-changed', onEnvironmentsChanged);
});

defineExpose({ activate, deactivate, refresh: refreshActive });
</script>

<template>
  <div class="ops-page">
    <header class="header ops-header">
      <div>
        <h1>环境运维</h1>
        <p class="sub">环境巡检与问题管理</p>
      </div>
      <div class="ops-btn-group">
        <NButton
          v-if="!acgProduct"
          id="ops-collect-records-btn"
          size="small"
          secondary
          @click="openCollectRecords"
        >
          <template #icon><ListChecks :size="14" aria-hidden="true" /></template>
          采集记录
        </NButton>
        <NButton size="small" secondary @click="openBatchOps">
          <template #icon><Activity :size="14" aria-hidden="true" /></template>
          批量操作
        </NButton>
        <NButton size="small" secondary @click="refreshActive">
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          刷新
        </NButton>
      </div>
    </header>
    <div class="control-panel ops-tabs-panel">
      <div id="ops-tabs-content">
        <div class="ops-tabs" role="tablist" aria-label="运维页签">
          <button
            v-for="tab in OPS_TABS"
            :key="tab.key"
            type="button"
            class="tab-btn"
            :class="{ active: activeTab === tab.key }"
            @click="switchTab(tab.key)"
          >
            {{ tab.label }}
          </button>
        </div>
        <div id="ops-tab-content" :class="{ 'th-fill': activeTab === 'ai' }">
          <OpsOverviewTab
            ref="overviewRef"
            v-show="activeTab === 'overview'"
            :active="activeTab === 'overview'"
            @view-envs="switchTab('config')"
            @view-detail="viewDetail"
          />
          <OpsAiTab
            ref="aiRef"
            v-show="activeTab === 'ai'"
            :active="activeTab === 'ai'"
            @view-detail="viewDetail"
          />
          <OpsConfigTab
            ref="configRef"
            v-show="activeTab === 'config'"
            :active="activeTab === 'config'"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ops-page {
  display: flex;
  flex-direction: column;
  flex: 1;
  height: 100%;
  min-height: 0;
  min-width: 0;
}

.ops-header {
  flex: none;
  margin-bottom: 24px;
}

.ops-header .sub {
  margin: 4px 0 0;
  font-size: var(--fs-13, 13px);
  color: var(--t2);
}

.ops-btn-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ops-tabs-panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  margin-bottom: 0;
  padding: 20px;
}

#ops-tabs-content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

#ops-tabs-content > .ops-tabs {
  flex: none;
  display: flex;
  gap: 6px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}

#ops-tab-content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: auto;
}
</style>

<style>
/* AI运维 tab：整页按内容撑开滚动（沿用旧 #page-ops 的 .th-fill 布局口径） */
#page-ops:has(#ops-tab-content.th-fill) {
  flex: none;
  min-height: 0;
  overflow: visible;
}

#page-ops:has(#ops-tab-content.th-fill) dfx-ops-page {
  flex: none;
  height: auto;
}

#page-ops:has(#ops-tab-content.th-fill) .ops-tabs-panel,
#page-ops:has(#ops-tab-content.th-fill) #ops-tabs-content {
  flex: none;
  min-height: 0;
}

#page-ops #ops-tab-content.th-fill {
  display: flex;
  flex-direction: column;
  flex: none;
  min-height: 0;
  overflow: visible;
}
</style>
