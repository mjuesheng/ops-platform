<script setup lang="ts">
/**
 * 流水线管理编排器（迁移自旧 Web_UI/pages/test-suite.js 的流水线工作区切换、
 * 运行总览/环境矩阵加载入口与详情弹窗宿主）。
 *
 * 职责：
 *  - 维护「按流水线 / 按环境」子视图切换，并转发加载、刷新、按环境筛选到子组件；
 *  - 承载 PipelineSuiteList（由并行任务提供）与环境总览/矩阵；
 *  - 渲染共享详情弹窗 pipelineDetailModal（id="detail-modal"），兼容旧全局 closeDetailModal()。
 * 说明：无 props/emits，所有入口经 defineExpose 供 TestSuitePage 与旧全局桥接调用。
 */
import { ref, shallowRef } from 'vue';
import { NButton, NModal } from 'naive-ui';
import EnvPipelineOverview from './EnvPipelineOverview.vue';
import EnvPipelineMatrix from './EnvPipelineMatrix.vue';
import PipelineSuiteList from './PipelineSuiteList.vue';
import { closePipelineDetailModal, pipelineDetailModal } from './pipelineModals';
import type { EnvPipelineTimeRange } from './pipelineEnvModel';

type PipelineView = 'suite' | 'env-pipeline-matrix';

interface SuiteListExpose {
  load(force?: boolean): Promise<void>;
  reload(page?: number, force?: boolean): Promise<void>;
  applyEnvFilter(envIp: string): void;
  exitBatchMode(): void;
  closeBatchEditModal(): void;
  isBatchMode?(): boolean;
}

interface OverviewExpose {
  load(force?: boolean): Promise<void>;
  open(): void;
  isOpen?(): boolean;
}

interface MatrixExpose {
  load(force?: boolean): Promise<void>;
  setTimeRange(range: EnvPipelineTimeRange): void;
}

const suiteListRef = ref<SuiteListExpose | null>(null);
const overviewRef = ref<OverviewExpose | null>(null);
const matrixRef = ref<MatrixExpose | null>(null);

const view = shallowRef<PipelineView>('suite');
const suiteLoaded = shallowRef(false);

function isPipelineView(value: unknown): value is PipelineView {
  return value === 'suite' || value === 'env-pipeline-matrix';
}

async function loadView(nextView?: PipelineView, force = false): Promise<void> {
  if (isPipelineView(nextView)) view.value = nextView;
  if (view.value === 'suite') {
    suiteLoaded.value = true;
    await suiteListRef.value?.load(force);
    return;
  }
  await matrixRef.value?.load(force);
}

async function reloadSuite(page?: number, force?: boolean): Promise<void> {
  suiteLoaded.value = true;
  await suiteListRef.value?.reload(page, force);
}

/** TestSuitePage 同步流水线/重拉构建后调用的整页刷新入口。 */
async function reload(page = 1, force = false): Promise<void> {
  await reloadSuite(page, force);
}

async function refresh(): Promise<void> {
  if (overviewRef.value?.isOpen?.()) {
    await overviewRef.value.load(true);
  }
  if (view.value === 'suite') {
    suiteLoaded.value = true;
    await suiteListRef.value?.load(true);
    return;
  }
  await matrixRef.value?.load(true);
}

async function applyEnvFilter(envIp: string): Promise<void> {
  view.value = 'suite';
  if (!suiteLoaded.value) {
    suiteLoaded.value = true;
    await suiteListRef.value?.load();
  }
  suiteListRef.value?.applyEnvFilter(envIp);
}

async function jumpToSuiteListByEnv(envIp: string): Promise<void> {
  await applyEnvFilter(envIp);
}

async function loadOverview(force = false): Promise<void> {
  await overviewRef.value?.load(force);
}

async function openEnvPipeline(): Promise<void> {
  await overviewRef.value?.open();
}

function setEnvPipelineTimeRange(range: EnvPipelineTimeRange): void {
  matrixRef.value?.setTimeRange(range);
}

function closeDetailModal(): void {
  closePipelineDetailModal();
}

function onDetailShowChange(show: boolean): void {
  if (!show) closeDetailModal();
}

function closeBatchEditModal(): void {
  suiteListRef.value?.closeBatchEditModal();
}

function exitBatchMode(): void {
  suiteListRef.value?.exitBatchMode();
}

function isBatchMode(): boolean {
  return suiteListRef.value?.isBatchMode?.() ?? false;
}

function onFilterEnv(envIp: string): void {
  void jumpToSuiteListByEnv(envIp);
}

defineExpose({
  loadView,
  refresh,
  reloadSuite,
  jumpToSuiteListByEnv,
  loadOverview,
  openEnvPipeline,
  setEnvPipelineTimeRange,
  closeDetailModal,
  closeBatchEditModal,
  exitBatchMode,
  reload,
  applyEnvFilter,
  isBatchMode,
});
</script>

<template>
  <div class="pipeline-management">
    <EnvPipelineOverview ref="overviewRef" @filter-env="onFilterEnv" />

    <div class="pipeline-toolbar">
      <div class="pipeline-view-switch" role="group" aria-label="流水线视角">
        <button
          type="button"
          class="tab-btn"
          data-pipeline-view="suite"
          :class="{ active: view === 'suite' }"
          :aria-pressed="view === 'suite' ? 'true' : 'false'"
          aria-controls="test-suite-tab-suite"
          @click="loadView('suite')"
        >
          按流水线
        </button>
        <button
          type="button"
          class="tab-btn"
          data-pipeline-view="env-pipeline-matrix"
          :class="{ active: view === 'env-pipeline-matrix' }"
          :aria-pressed="view === 'env-pipeline-matrix' ? 'true' : 'false'"
          aria-controls="test-suite-tab-env-pipeline-matrix"
          @click="loadView('env-pipeline-matrix')"
        >
          按环境
        </button>
      </div>
    </div>

    <div class="tab-content" :class="{ active: view === 'suite' }" id="test-suite-tab-suite">
      <PipelineSuiteList ref="suiteListRef" />
    </div>
    <div
      class="tab-content"
      :class="{ active: view === 'env-pipeline-matrix' }"
      id="test-suite-tab-env-pipeline-matrix"
    >
      <EnvPipelineMatrix ref="matrixRef" />
    </div>

    <NModal
      :show="pipelineDetailModal.show"
      preset="card"
      style="width: 920px; max-width: calc(100vw - 48px)"
      @update:show="onDetailShowChange"
    >
      <div id="detail-modal" class="detail-modal-panel">
        <h3 id="detail-modal-title" class="detail-modal-title">{{ pipelineDetailModal.title }}</h3>
        <div id="detail-modal-body" class="detail-modal-body" v-html="pipelineDetailModal.bodyHtml"></div>
        <div class="detail-modal-actions">
          <NButton secondary type="primary" @click="closeDetailModal">关闭</NButton>
        </div>
      </div>
    </NModal>
  </div>
</template>

<style scoped>
.pipeline-management {
  --pm-fw-600: 600;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.detail-modal-panel {
  --dm-fs-12: 12px;
  --dm-fs-15: 15px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.detail-modal-title {
  margin: 0;
  font-size: var(--dm-fs-15);
  font-weight: var(--pm-fw-600);
  color: var(--t);
}

.detail-modal-body {
  font-size: var(--dm-fs-12);
  color: var(--t);
  min-width: 0;
  overflow-wrap: anywhere;
  max-height: 60vh;
  overflow-y: auto;
}

.detail-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
