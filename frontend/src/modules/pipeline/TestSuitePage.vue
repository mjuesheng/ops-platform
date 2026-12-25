<script setup lang="ts">
/**
 * 流水线页面根组件：承载顶部操作、三个工作区（流水线管理 / 执行分析 / 测试场景）
 * 与旧版全局函数桥接。子工作区各自负责数据加载，这里只做编排与全局入口。
 */
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { NButton } from 'naive-ui';
import { RefreshCw, Settings } from 'lucide-vue-next';
import PipelineManagement from './PipelineManagement.vue';
import PipelineAnalysis from './PipelineAnalysis.vue';
import SceneWorkspace from './SceneWorkspace.vue';
import PipelineConfigModal from './PipelineConfigModal.vue';
import { syncPipelineBuilds, syncPipelines } from '../../api/pipeline';

type PipelineWorkspace = 'management' | 'analysis' | 'scene';
type ManagementView = 'suite' | 'env-pipeline-matrix';
type AnalysisView = 'failure' | 'env';

const managementRef = ref<InstanceType<typeof PipelineManagement> | null>(null);
const analysisRef = ref<InstanceType<typeof PipelineAnalysis> | null>(null);
const sceneRef = ref<InstanceType<typeof SceneWorkspace> | null>(null);

const active = shallowRef(false);
const workspace = shallowRef<PipelineWorkspace>('management');
const managementView = shallowRef<ManagementView>('suite');
const analysisView = shallowRef<AnalysisView>('failure');
const currentTab = shallowRef<string>('suite');
const configModalOpen = shallowRef(false);
const syncingPipelines = shallowRef(false);
const syncingBuilds = shallowRef(false);
const buildElapsed = shallowRef('');

let buildTimer: ReturnType<typeof setInterval> | null = null;

function clearBuildTimer(): void {
  if (buildTimer !== null) {
    clearInterval(buildTimer);
    buildTimer = null;
  }
}

function errorText(result: Record<string, unknown>, fallback = '未知错误'): string {
  const errors = result.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const first = errors[0];
    if (first && typeof first === 'object' && 'error' in first) {
      const value = (first as { error?: unknown }).error;
      if (typeof value === 'string' && value) return value;
    }
  }
  if (typeof result.error === 'string' && result.error) return result.error;
  if (typeof result.message === 'string' && result.message) return result.message;
  return fallback;
}

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return String(error);
}

function numberValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function switchTab(tabInput: string, force = false): Promise<void> {
  let tab = tabInput;
  if (tab === 'env-pipeline') {
    managementRef.value?.openEnvPipeline();
    tab = 'suite';
  }

  let targetWorkspace: PipelineWorkspace = 'management';
  if (tab === 'failure' || tab === 'env') {
    targetWorkspace = 'analysis';
    analysisView.value = tab;
  } else if (tab === 'scene') {
    targetWorkspace = 'scene';
  } else {
    tab = tab === 'env-pipeline-matrix' ? 'env-pipeline-matrix' : 'suite';
    managementView.value = tab === 'env-pipeline-matrix' ? 'env-pipeline-matrix' : 'suite';
  }

  if (currentTab.value !== tab && managementRef.value?.isBatchMode()) {
    managementRef.value?.exitBatchMode();
  }
  currentTab.value = tab;
  workspace.value = targetWorkspace;

  if (tab === 'failure' || tab === 'env') {
    await analysisRef.value?.loadView(tab, force);
  } else if (tab === 'env-pipeline-matrix') {
    await managementRef.value?.loadView('env-pipeline-matrix', force);
  } else if (tab === 'scene') {
    await sceneRef.value?.load(force);
  } else {
    await managementRef.value?.loadView('suite', force);
  }
}

function switchWorkspace(next: PipelineWorkspace): void {
  if (next === 'management') {
    void switchTab(managementView.value);
    return;
  }
  if (next === 'analysis') {
    void switchTab(analysisView.value);
    return;
  }
  void switchTab('scene');
}

async function refreshCurrent(): Promise<void> {
  if (currentTab.value === 'suite') {
    const overview = document.getElementById('pipeline-overview-details');
    if (overview instanceof HTMLDetailsElement && overview.open) {
      await managementRef.value?.loadOverview(true);
    }
  }
  await switchTab(currentTab.value, true);
}

async function runSyncPipelines(): Promise<void> {
  if (syncingPipelines.value) return;
  syncingPipelines.value = true;
  try {
    const result = await syncPipelines();
    if (result.success) {
      let msg = '同步完成!\n';
      const summary = result.summary;
      if (summary && typeof summary === 'object') {
        for (const [version, stats] of Object.entries(summary)) {
          if (!stats || typeof stats !== 'object') continue;
          const row = stats as Record<string, unknown>;
          msg += `\n${version}: 获取${numberValue(row.fetched)}条, 新增${numberValue(row.inserted)}条, 更新${numberValue(row.updated)}条, 配置新增${numberValue(row.configsInserted)}条`;
        }
      }
      window.showToast?.(msg, 'success');
      await managementRef.value?.reload(1, true);
    } else {
      window.showToast?.('同步失败: ' + errorText(result), 'error');
    }
  } catch (error) {
    window.showToast?.('同步失败: ' + errorMessage(error), 'error');
  } finally {
    syncingPipelines.value = false;
  }
}

async function runSyncBuilds(): Promise<void> {
  if (syncingBuilds.value) return;
  syncingBuilds.value = true;
  const startedAt = Date.now();
  const tick = (): void => {
    const sec = Math.floor((Date.now() - startedAt) / 1000);
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    buildElapsed.value = `${mm}:${ss}`;
  };
  tick();
  buildTimer = setInterval(tick, 1000);
  try {
    const result = await syncPipelineBuilds();
    const cost = Math.round((Date.now() - startedAt) / 1000);
    if (result.success) {
      window.showToast?.(
        `重拉完成（${cost} 秒）! 流水线${numberValue(result.pipelines)}个, 新增构建${numberValue(result.builds)}条, 用例${numberValue(result.cases)}条, 失败${numberValue(result.failures)}条`,
        'success',
      );
      await managementRef.value?.reload(1, true);
    } else {
      window.showToast?.('同步失败: ' + errorText(result), 'error');
    }
  } catch (error) {
    window.showToast?.('同步失败: ' + errorMessage(error), 'error');
  } finally {
    clearBuildTimer();
    buildElapsed.value = '';
    syncingBuilds.value = false;
  }
}

function openConfigModal(): void {
  configModalOpen.value = true;
}

function closeConfigModal(): void {
  configModalOpen.value = false;
}

function activate(): void {
  if (active.value) return;
  active.value = true;
  const params = window.getPageParams?.('test-suite') ?? {};
  const tabParam = typeof params.tab === 'string' ? params.tab : '';
  const envParam = typeof params.env === 'string' ? params.env : '';
  void switchTab(tabParam || currentTab.value).then(() => {
    if (envParam && active.value) {
      workspace.value = 'management';
      managementView.value = 'suite';
      currentTab.value = 'suite';
      managementRef.value?.applyEnvFilter(envParam);
    }
  });
}

function deactivate(): void {
  if (!active.value) return;
  active.value = false;
  configModalOpen.value = false;
  clearBuildTimer();
  buildElapsed.value = '';
  managementRef.value?.closeDetailModal();
  managementRef.value?.closeBatchEditModal();
}

function registerGlobals(): void {
  window.initTestSuitePage = activate;
  window.destroyTestSuitePage = deactivate;
  window.switchPipelineWorkspace = (ws: string) => {
    const next: PipelineWorkspace =
      ws === 'analysis' || ws === 'scene' ? ws : 'management';
    switchWorkspace(next);
  };
  window.testSuiteSwitchTab = (tab: string) => switchTab(tab);
  window.refreshTestSuite = refreshCurrent;
  window.syncPipelines = runSyncPipelines;
  window.syncAllBuilds = runSyncBuilds;
  window.openConfigModal = openConfigModal;
  window.closeConfigModal = closeConfigModal;
  window.closeDetailModal = () => managementRef.value?.closeDetailModal();
  window.closeBatchEditModal = () => managementRef.value?.closeBatchEditModal();
  window.exitBatchMode = () => managementRef.value?.exitBatchMode();
  window.jumpToSuiteListByEnv = (envIp: string) => managementRef.value?.jumpToSuiteListByEnv(envIp);
  window.filterSuiteByEnv = (envIp: string) => managementRef.value?.applyEnvFilter(envIp);
  window.loadTestSuiteData = () => analysisRef.value?.refresh();
  window.loadTestSuiteSuiteData = () => managementRef.value?.reload();
  window.openClassifyModal = (failureId, failureType, processStatus, rowData) =>
    analysisRef.value?.openClassifyModal(failureId, failureType, processStatus, rowData);
  window.closeClassifyModal = () => analysisRef.value?.closeClassifyModal();
  window.openBatchClassifyModal = () => analysisRef.value?.openBatchClassifyModal();
  window.closeBatchClassifyModal = () => analysisRef.value?.closeBatchClassifyModal();
  if (!Array.isArray(window.testSuiteSuiteAllData)) {
    window.testSuiteSuiteAllData = [];
  }
}

function unregisterGlobals(): void {
  if (window.initTestSuitePage === activate) window.initTestSuitePage = undefined;
  if (window.destroyTestSuitePage === deactivate) window.destroyTestSuitePage = undefined;
  window.switchPipelineWorkspace = undefined;
  window.testSuiteSwitchTab = undefined;
  window.refreshTestSuite = undefined;
  window.syncPipelines = undefined;
  window.syncAllBuilds = undefined;
  window.openConfigModal = undefined;
  window.closeConfigModal = undefined;
  window.closeDetailModal = undefined;
  window.closeBatchEditModal = undefined;
  window.exitBatchMode = undefined;
  window.jumpToSuiteListByEnv = undefined;
  window.filterSuiteByEnv = undefined;
  window.loadTestSuiteData = undefined;
  window.loadTestSuiteSuiteData = undefined;
  window.openClassifyModal = undefined;
  window.closeClassifyModal = undefined;
  window.openBatchClassifyModal = undefined;
  window.closeBatchClassifyModal = undefined;
}

onMounted(() => {
  registerGlobals();
  const pageEl = document.getElementById('page-test-suite');
  if (pageEl && !pageEl.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  deactivate();
  unregisterGlobals();
});
</script>

<template>
  <article class="pipeline-page">
    <header class="header pipeline-header">
      <div>
        <h1>流水线</h1>
      </div>
      <div class="pipeline-header-actions">
        <NButton
          id="ts-sync-pipelines-btn"
          secondary
          :disabled="syncingPipelines"
          @click="runSyncPipelines"
        >
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          {{ syncingPipelines ? '⏳ 同步中...' : '同步流水线' }}
        </NButton>
        <NButton
          id="ts-sync-builds-btn"
          secondary
          :disabled="syncingBuilds"
          @click="runSyncBuilds"
        >
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          {{ syncingBuilds ? `⏳ 重拉中 ${buildElapsed}` : '同步构建' }}
        </NButton>
        <NButton secondary @click="openConfigModal">
          <template #icon><Settings :size="14" aria-hidden="true" /></template>
          默认配置
        </NButton>
        <NButton secondary @click="refreshCurrent">
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          刷新
        </NButton>
      </div>
    </header>

    <nav class="env-tabs pipeline-workspaces" aria-label="流水线功能">
      <button
        type="button"
        class="tab-btn"
        :class="{ active: workspace === 'management' }"
        data-pipeline-workspace="management"
        :aria-pressed="workspace === 'management'"
        aria-controls="pipeline-management-workspace"
        @click="switchWorkspace('management')"
      >
        流水线管理
      </button>
      <button
        type="button"
        class="tab-btn"
        :class="{ active: workspace === 'analysis' }"
        data-pipeline-workspace="analysis"
        :aria-pressed="workspace === 'analysis'"
        aria-controls="pipeline-analysis-workspace"
        @click="switchWorkspace('analysis')"
      >
        执行分析
      </button>
      <button
        type="button"
        class="tab-btn"
        :class="{ active: workspace === 'scene' }"
        data-pipeline-workspace="scene"
        :aria-pressed="workspace === 'scene'"
        aria-controls="test-suite-tab-scene"
        @click="switchWorkspace('scene')"
      >
        测试场景
      </button>
    </nav>

    <section id="pipeline-management-workspace" v-show="workspace === 'management'">
      <PipelineManagement ref="managementRef" />
    </section>
    <section id="pipeline-analysis-workspace" v-show="workspace === 'analysis'">
      <PipelineAnalysis ref="analysisRef" />
    </section>
    <div
      id="test-suite-tab-scene"
      class="tab-content"
      :class="{ active: workspace === 'scene' }"
      v-show="workspace === 'scene'"
    >
      <SceneWorkspace ref="sceneRef" />
    </div>

    <PipelineConfigModal v-model:show="configModalOpen" />
  </article>
</template>

<style scoped>
.pipeline-page {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  width: 100%;
}

.pipeline-header {
  margin-bottom: 24px;
}

.pipeline-header-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
</style>
