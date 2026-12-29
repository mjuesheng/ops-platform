<script setup lang="ts">
/**
 * 监控中心根页面（#page-monitor 容器内的 dfx-monitor-page）。
 * 承载旧 monitor.js 的 4 个顶层 Tab：监控看板/告警中心/接入管理/诊断工具，
 * 以及接入管理下的采集器运维、进程模板弹窗、自定义环境对话框。
 */
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { NButton } from 'naive-ui';
import { Plus, RefreshCw } from 'lucide-vue-next';
import MonitoringCenter from './MonitoringCenter.vue';
import InventoryPanel from './InventoryPanel.vue';
import MonitorCollectors from './MonitorCollectors.vue';
import ProcessTemplateModal from './ProcessTemplateModal.vue';
import CustomEnvDialog from './CustomEnvDialog.vue';
import LeakPanel from './LeakPanel.vue';
import MysqlProcPanel from './MysqlProcPanel.vue';
import StoragePanel from './StoragePanel.vue';
import NetworkPanel from './NetworkPanel.vue';
import {
  MONITOR_DIAGNOSTICS,
  MONITOR_TABS,
  type MonitorDiagnostic,
  type MonitorTab,
} from './monitorModel';

interface TabDef {
  key: MonitorTab;
  label: string;
}

interface DiagnosticDef {
  key: MonitorDiagnostic;
  label: string;
}

const TABS: TabDef[] = [
  { key: 'dashboard', label: '监控看板' },
  { key: 'alerts', label: '告警中心' },
  { key: 'access', label: '接入管理' },
  { key: 'diagnostics', label: '诊断工具' },
];

const DIAGNOSTICS: DiagnosticDef[] = [
  { key: 'leak', label: '泄露检测' },
  { key: 'mysql', label: 'MySQL 进程' },
  { key: 'storage', label: '存储容量' },
  { key: 'network', label: '网卡诊断' },
];

const isActive = ref(false);
const activeTab = shallowRef<MonitorTab>('dashboard');
const activeDiagnostic = shallowRef<MonitorDiagnostic>('leak');
const collectorsOpen = ref(false);
const collectorsLoaded = ref(false);
const collectorsReload = ref(0);
const templateModalOpen = ref(false);
const customEnvRef = ref<InstanceType<typeof CustomEnvDialog> | null>(null);

function ensureCollectors(force = false): void {
  if (force) {
    collectorsReload.value += 1;
    return;
  }
  if (collectorsLoaded.value) return;
  collectorsLoaded.value = true;
}

function switchMonitorTab(nextTab: string): void {
  let tab = nextTab;
  if ((MONITOR_DIAGNOSTICS as readonly string[]).includes(tab)) {
    activeDiagnostic.value = tab as MonitorDiagnostic;
    tab = 'diagnostics';
  } else if (tab === 'env') {
    collectorsOpen.value = true;
    tab = 'access';
  }
  const valid: MonitorTab = (MONITOR_TABS as readonly string[]).includes(tab)
    ? (tab as MonitorTab)
    : 'dashboard';
  activeTab.value = valid;
  if (valid === 'access' && collectorsOpen.value) ensureCollectors();
}

function switchDiagnostic(next: MonitorDiagnostic): void {
  activeDiagnostic.value = next;
}

function onCollectorToggle(event: Event): void {
  const details = event.target as HTMLDetailsElement;
  collectorsOpen.value = details.open;
  if (details.open) ensureCollectors();
}

function refreshCollectors(): void {
  if (!collectorsLoaded.value) {
    collectorsLoaded.value = true;
    return;
  }
  ensureCollectors(true);
}

function openPlatformMonitor(): void {
  window.dispatchEvent(new CustomEvent('dfx-monitor-open'));
}

function openTemplateModal(): void {
  templateModalOpen.value = true;
}

function openCustomEnv(): void {
  void customEnvRef.value?.open();
}

function onCustomEnvSaved(): void {
  if (collectorsLoaded.value) ensureCollectors(true);
}

function activate(): void {
  if (isActive.value) return;
  isActive.value = true;
  const params = window.getPageParams?.('monitor') ?? {};
  const requested = typeof params.tab === 'string' && params.tab ? params.tab : activeTab.value;
  switchMonitorTab(requested);
}

function deactivate(): void {
  if (!isActive.value) return;
  isActive.value = false;
  templateModalOpen.value = false;
}

onMounted(() => {
  window.addEventListener('monitor-activate', activate);
  window.addEventListener('monitor-deactivate', deactivate);
  const pageEl = document.getElementById('page-monitor');
  if (pageEl && !pageEl.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('monitor-activate', activate);
  window.removeEventListener('monitor-deactivate', deactivate);
});
</script>

<template>
  <div class="monitor-page">
    <header class="header monitor-header">
      <div>
        <h1>监控中心</h1>
      </div>
    </header>

    <nav class="monitor-tabs" aria-label="监控中心栏目">
      <button
        v-for="item in TABS"
        :key="item.key"
        type="button"
        class="tab-btn"
        :class="{ active: activeTab === item.key }"
        :data-monitor-tab="item.key"
        :aria-pressed="activeTab === item.key"
        @click="switchMonitorTab(item.key)"
      >
        {{ item.label }}
      </button>
    </nav>

    <div id="monitor-tab-content">
      <template v-if="isActive">
        <MonitoringCenter
          v-if="activeTab === 'dashboard' || activeTab === 'alerts'"
          :mode="activeTab === 'alerts' ? 'alerts' : 'dashboard'"
        />

        <template v-else-if="activeTab === 'access'">
          <div class="monitor-access-actions">
            <NButton type="primary" @click="openPlatformMonitor">
              <template #icon><Plus :size="14" aria-hidden="true" /></template>
              接入监控
            </NButton>
          </div>
          <InventoryPanel />
          <details
            id="monitor-collector-details"
            class="monitor-collectors"
            :open="collectorsOpen"
            @toggle="onCollectorToggle"
          >
            <summary>采集器运维</summary>
            <div class="monitor-collector-actions">
              <NButton size="small" secondary @click="refreshCollectors">
                <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
                刷新采集状态
              </NButton>
              <NButton size="small" secondary @click="openTemplateModal">进程模板</NButton>
              <NButton size="small" secondary @click="openCustomEnv">添加自定义环境</NButton>
            </div>
            <div id="monitor-collector-content">
              <MonitorCollectors v-if="collectorsLoaded" :reload-token="collectorsReload" />
            </div>
          </details>
        </template>

        <template v-else>
          <nav class="monitor-subnav" aria-label="诊断工具选项">
            <button
              v-for="item in DIAGNOSTICS"
              :key="item.key"
              type="button"
              class="tab-btn"
              :class="{ active: activeDiagnostic === item.key }"
              :data-monitor-diagnostic="item.key"
              :aria-pressed="activeDiagnostic === item.key"
              @click="switchDiagnostic(item.key)"
            >
              {{ item.label }}
            </button>
          </nav>
          <div id="monitor-diagnostic-body">
            <div class="monitor-diagnostic-panel">
              <LeakPanel v-if="activeDiagnostic === 'leak'" />
              <MysqlProcPanel v-else-if="activeDiagnostic === 'mysql'" />
              <StoragePanel v-else-if="activeDiagnostic === 'storage'" />
              <NetworkPanel v-else />
            </div>
          </div>
        </template>
      </template>
    </div>

    <template v-if="isActive">
      <ProcessTemplateModal v-model:show="templateModalOpen" />
      <CustomEnvDialog ref="customEnvRef" @saved="onCustomEnvSaved" />
    </template>
  </div>
</template>

<style scoped>
.monitor-page {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}

.monitor-header {
  margin-bottom: 24px;
}

.monitor-page :deep(.tab-btn) {
  transition:
    color 0.15s ease,
    background-color 0.15s ease,
    border-color 0.15s ease,
    transform 0.1s ease;
}
.monitor-page :deep(.tab-btn:hover:not(:disabled)) {
  color: var(--accent);
}
.monitor-page :deep(.tab-btn:active:not(:disabled)) {
  transform: translateY(1px);
}
.monitor-page :deep(.tab-btn:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.monitor-page :deep(.tab-btn:disabled) {
  cursor: not-allowed;
  opacity: 0.55;
}
.monitor-page :deep(.n-button:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.monitor-access-actions {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 12px;
}
</style>
