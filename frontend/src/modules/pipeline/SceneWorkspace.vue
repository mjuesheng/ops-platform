<script setup lang="ts">
/**
 * 测试场景工作区（迁移自旧 Web_UI/pages/test-suite.js 场景 Tab）。
 * 由父级 TestSuitePage 在切换到「测试场景」时调用 defineExpose 的 load()/refresh()；
 * 组件自身不监听页面激活、onMounted 不自动请求，避免隐藏标签页多余请求。
 * 保留旧 DOM 锚点：#scene-count、#scene-container、#scene-name 等。
 */
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { NButton, NModal, useDialog } from 'naive-ui';
import {
  batchEditPipelines,
  deleteTestScene,
  getSceneExecutionStats,
  getSceneTimedTasksSummary,
  getTestScenes,
  legacyErrorText,
} from '../../api/pipeline';
import {
  buildSceneCard,
  normalizeExecEntries,
  normalizeScenes,
  normalizeTimedSummaries,
  RING_CIRCUMFERENCE,
  RING_RADIUS,
  type SceneCardModel,
  type SceneExecStatsEntry,
  type SceneRow,
  type SceneTimedSummaryEntry,
} from './sceneWorkspaceModel';
import SceneEditModal from './SceneEditModal.vue';
import SceneManagePipelinesModal from './SceneManagePipelinesModal.vue';
import SceneTimedTasksModal from './SceneTimedTasksModal.vue';

interface ToggleResultLine {
  ok: boolean;
  text: string;
}

const dialog = useDialog();

const scenes = shallowRef<SceneRow[]>([]);
const execEntries = shallowRef<SceneExecStatsEntry[]>([]);
const summaryEntries = shallowRef<SceneTimedSummaryEntry[]>([]);
const loading = ref(false);
const loaded = ref(false);
const error = ref('');

let requestSeq = 0;
let inFlight: Promise<void> | null = null;
let disposed = false;

const editVisible = ref(false);
const editingScene = ref<SceneRow | null>(null);
const manageVisible = ref(false);
const manageScene = ref<SceneRow | null>(null);
const timedVisible = ref(false);
const timedScene = ref<SceneRow | null>(null);
const togglingSceneIds = ref<Set<number | string>>(new Set());
const toggleResultVisible = ref(false);
const toggleResultTitle = ref('');
const toggleResultLines = ref<ToggleResultLine[]>([]);
let toggleResultActionLabel = '';

const cards = computed<SceneCardModel[]>(() =>
  scenes.value.map((scene) => buildSceneCard(scene, execEntries.value, summaryEntries.value)),
);

function notify(message: string, type: 'error' | 'success' | 'info' | 'warn' = 'info'): void {
  window.showToast?.(message, type);
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function findScene(id: number | string): SceneRow | undefined {
  return scenes.value.find((s) => s.id === id);
}

async function load(force = false): Promise<void> {
  if (inFlight) return inFlight;
  if (loaded.value && !force) return;
  const seq = ++requestSeq;
  loading.value = true;
  error.value = '';
  inFlight = (async () => {
    try {
      const [scenesRes, statsRes, summaryRes] = await Promise.all([
        getTestScenes(),
        getSceneExecutionStats(30).catch(() => null),
        getSceneTimedTasksSummary().catch(() => null),
      ]);
      if (disposed || seq !== requestSeq) return;
      const scenesError = legacyErrorText(scenesRes);
      if (scenesError) throw new Error(scenesError);
      scenes.value = normalizeScenes(scenesRes);
      execEntries.value = normalizeExecEntries(statsRes);
      summaryEntries.value = normalizeTimedSummaries(summaryRes);
      loaded.value = true;
    } catch (e: unknown) {
      if (disposed || seq !== requestSeq) return;
      error.value = `加载失败: ${errText(e)}`;
      scenes.value = [];
      loaded.value = false; // 允许切回标签页时重新加载
    } finally {
      if (!disposed && seq === requestSeq) loading.value = false;
      if (seq === requestSeq) inFlight = null;
    }
  })();
  return inFlight;
}

async function refresh(): Promise<void> {
  return load(true);
}

function openCreateSceneModal(): void {
  editingScene.value = null;
  editVisible.value = true;
}

function openEditSceneModal(card: SceneCardModel): void {
  const scene = findScene(card.id);
  if (!scene) {
    notify('场景不存在', 'error');
    return;
  }
  editingScene.value = scene;
  editVisible.value = true;
}

function requestDeleteScene(card: SceneCardModel): void {
  const scene = findScene(card.id);
  if (!scene) {
    notify('场景不存在', 'error');
    return;
  }
  dialog.warning({
    title: '删除场景',
    content: `确定删除场景 "${scene.name || ''}"？\n该场景下的流水线关联也会被移除。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: () => {
      void deleteScene(scene);
    },
  });
}

async function deleteScene(scene: SceneRow): Promise<void> {
  try {
    const result = await deleteTestScene(scene.id);
    if (result && result.success) {
      notify('场景已删除', 'success');
      await load(true);
      return;
    }
    notify(`删除失败: ${legacyErrorText(result) || '未知错误'}`, 'error');
  } catch (e: unknown) {
    notify(`删除失败: ${errText(e)}`, 'error');
  }
}

function addIssueResult(item: unknown): string {
  if (typeof item === 'string') return item;
  if (item && typeof item === 'object') {
    const rec = item as Record<string, unknown>;
    const name = rec.name ?? rec.pipeline_name ?? rec.pipeline_id ?? rec.id;
    return name !== undefined && name !== null ? String(name) : '';
  }
  return '';
}

function addIssueError(item: unknown): string {
  if (item && typeof item === 'object') {
    const rec = item as Record<string, unknown>;
    const err = rec.error ?? rec.message ?? rec.msg;
    if (typeof err === 'string' && err) return err;
  }
  return '未知错误';
}

function requestToggle(card: SceneCardModel): void {
  const scene = findScene(card.id);
  if (!scene) {
    notify('场景不存在', 'error');
    return;
  }
  const pipelines = scene.pipelines || [];
  if (pipelines.length === 0) {
    notify('该场景下没有流水线', 'error');
    return;
  }
  const actionLabel = card.nextActionValue === 'enable' ? '启用' : '禁用';
  dialog.warning({
    title: `${actionLabel}场景`,
    content: `确认${actionLabel}场景「${scene.name || ''}」下的 ${pipelines.length} 条流水线？\n\n${actionLabel}后会同步到 CRH，已${actionLabel}的流水线保持不变。`,
    positiveText: actionLabel,
    negativeText: '取消',
    onPositiveClick: () => {
      void performToggle(card);
    },
  });
}

async function performToggle(card: SceneCardModel): Promise<void> {
  const scene = findScene(card.id);
  if (!scene) {
    notify('场景不存在', 'error');
    return;
  }
  const pipelines = scene.pipelines || [];
  if (pipelines.length === 0) {
    notify('该场景下没有流水线', 'error');
    return;
  }
  const actionValue = card.nextActionValue;
  const actionLabel = actionValue === 'enable' ? '启用' : '禁用';
  const pipelineIds = pipelines
    .map((p) => p.pipeline_info_id)
    .filter((id): id is number | string => id !== undefined && id !== null && id !== '');
  if (pipelineIds.length === 0) {
    notify('场景下流水线缺少 pipeline_info_id，无法操作', 'error');
    return;
  }
  togglingSceneIds.value = new Set(togglingSceneIds.value).add(card.id);
  try {
    notify(`正在${actionLabel} ${pipelineIds.length} 条流水线...`, 'info');
    const result = await batchEditPipelines({
      pipeline_ids: pipelineIds,
      action: 'update_active',
      values: actionValue,
    });
    if (result.error) {
      notify(`${actionLabel}失败: ${result.error}`, 'error');
      return;
    }
    const succList = Array.isArray(result.success) ? result.success : [];
    const failList = Array.isArray(result.failed) ? result.failed : [];
    const succ = succList.length;
    const fail = failList.length;
    if (fail > 0) {
      const nextLines: ToggleResultLine[] = [
        ...succList.map((item) => ({ ok: true, text: `✓ ${addIssueResult(item)}` })),
        ...failList.map((item) => ({
          ok: false,
          text:
            addIssueResult(item) && addIssueError(item)
              ? `✗ ${addIssueResult(item)}: ${addIssueError(item)}`
              : `✗ ${addIssueError(item)}`,
        })),
      ];
      if (!toggleResultVisible.value) {
        toggleResultLines.value = [];
        toggleResultActionLabel = actionLabel;
      } else if (toggleResultActionLabel !== actionLabel) {
        toggleResultActionLabel = '操作';
      }
      toggleResultLines.value = [...toggleResultLines.value, ...nextLines];
      const totalSucc = toggleResultLines.value.filter((line) => line.ok).length;
      const totalFail = toggleResultLines.value.length - totalSucc;
      toggleResultTitle.value = `${toggleResultActionLabel}结果：成功 ${totalSucc} / 失败 ${totalFail}`;
      toggleResultVisible.value = true;
    } else {
      notify(`${actionLabel}完成: 成功 ${succ} 条流水线已${actionLabel}`, 'success');
    }
    if (succ > 0 || fail > 0) await load(true);
  } catch (e: unknown) {
    notify(`${actionLabel}失败: ${errText(e)}`, 'error');
  } finally {
    const next = new Set(togglingSceneIds.value);
    next.delete(card.id);
    togglingSceneIds.value = next;
  }
}

function openManagePipelinesModal(card: SceneCardModel): void {
  const scene = findScene(card.id);
  if (!scene) {
    notify('场景不存在', 'error');
    return;
  }
  manageScene.value = scene;
  manageVisible.value = true;
}

function openSceneTimedTasksModal(card: SceneCardModel): void {
  const scene = findScene(card.id);
  if (!scene) {
    notify('未找到场景', 'error');
    return;
  }
  if ((scene.pipelines || []).length === 0) {
    notify('该场景下没有流水线，请先添加', 'error');
    return;
  }
  timedScene.value = scene;
  timedVisible.value = true;
}

function onSceneSaved(): void {
  void load(true);
}

function onPipelinesChanged(): void {
  void load(true);
}

onBeforeUnmount(() => {
  disposed = true;
  requestSeq += 1;
  inFlight = null;
});

defineExpose({ load, refresh, openCreateSceneModal });
</script>

<template>
  <div class="scene-workspace">
    <div class="scene-toolbar">
      <div class="scene-toolbar-left">
        <NButton id="scene-create-btn" type="primary" @click="openCreateSceneModal">➕ 创建场景</NButton>
        <NButton id="scene-refresh-btn" :loading="loading" @click="refresh">刷新</NButton>
      </div>
      <span id="scene-count" class="scene-count">共 {{ cards.length }} 个场景</span>
    </div>

    <div id="scene-container" class="scene-grid">
      <div v-if="loading && cards.length === 0" class="scene-state">加载中...</div>
      <div v-else-if="error" class="scene-empty scene-error" role="alert">{{ error }}</div>
      <div v-else-if="loaded && cards.length === 0" class="scene-empty">
        <div class="scene-empty-icon">🎯</div>
        <div class="scene-empty-text">暂无测试场景</div>
        <NButton type="primary" @click="openCreateSceneModal">➕ 创建场景</NButton>
      </div>
      <template v-else>
        <div
          v-for="card in cards"
          :key="card.id"
          class="scene-card"
          :class="{ 'scene-card-low': card.stats.lowPassRate }"
          :data-scene-id="card.id"
        >
          <div class="scene-card-header">
            <div class="scene-card-title">
              <span class="scene-card-icon">{{ card.icon }}</span>
              <span class="scene-card-name">{{ card.name }}</span>
            </div>
            <div class="scene-card-header-right">
              <span class="scene-status" :class="`scene-status-${card.statusTone}`">{{ card.statusLabel }}</span>
              <NButton
                quaternary
                size="tiny"
                title="编辑"
                aria-label="编辑"
                @click="openEditSceneModal(card)"
              >
                ✎
              </NButton>
              <NButton
                quaternary
                size="tiny"
                type="error"
                title="删除"
                aria-label="删除"
                @click="requestDeleteScene(card)"
              >
                🗑
              </NButton>
            </div>
          </div>

          <div class="scene-card-desc" :title="card.description">{{ card.description }}</div>

          <div class="scene-card-stats">
            <div class="scene-stat-item">
              <div class="scene-stat-value scene-stat-pipelines">{{ card.pipelineCount }}</div>
              <div class="scene-stat-label">流水线</div>
            </div>
            <div class="scene-stat-item">
              <div class="scene-stat-value scene-stat-total">{{ card.stats.total }}</div>
              <div class="scene-stat-label">总执行</div>
            </div>
            <div class="scene-stat-item">
              <div class="scene-stat-value" :class="{ 'scene-stat-issues': card.totalIssueCount > 0 }">
                {{ card.totalIssueCount }}
              </div>
              <div class="scene-stat-label">问题数</div>
            </div>
          </div>

          <div class="scene-card-exec">
            <div class="scene-ring-wrap">
              <svg class="scene-ring" width="56" height="56" viewBox="0 0 56 56" aria-hidden="true">
                <circle cx="28" cy="28" :r="RING_RADIUS" fill="none" class="scene-ring-bg" stroke-width="4" />
                <circle
                  cx="28"
                  cy="28"
                  :r="RING_RADIUS"
                  fill="none"
                  class="scene-ring-fg"
                  :class="`scene-ring-${card.stats.tone}`"
                  stroke-width="4"
                  :stroke-dasharray="RING_CIRCUMFERENCE"
                  :stroke-dashoffset="card.stats.ringOffset"
                  stroke-linecap="round"
                  transform="rotate(-90 28 28)"
                />
              </svg>
              <span class="scene-ring-text">{{ card.stats.passRateText }}</span>
            </div>
            <div class="scene-exec-right">
              <div class="scene-counts">
                <span class="scene-count-item scene-count-pass">通过 {{ card.stats.pass }}</span>
                <span class="scene-count-item scene-count-fail">失败 {{ card.stats.fail }}</span>
                <span class="scene-count-item scene-count-running">执行中 {{ card.stats.running }}</span>
                <span class="scene-count-item scene-count-pending">待执行 {{ card.stats.pending }}</span>
              </div>
              <div class="scene-last-exec">最近 {{ card.lastExecText }}</div>
            </div>
          </div>

          <template v-if="card.timedSummary">
            <div v-if="!card.timedSummary.configured" class="scene-timed scene-timed-empty">
              ⏰ 未配置定时任务
            </div>
            <div v-else class="scene-timed scene-timed-box">
              <div class="scene-timed-head">
                <span class="scene-timed-title">⏰ 定时任务</span>
                <span class="scene-timed-cycle">{{ card.timedSummary.cycleText || '未配置周期' }}</span>
              </div>
              <div class="scene-timed-envs">
                <span class="scene-timed-count">{{ card.timedSummary.envCount }} 个环境</span>
                <span class="scene-timed-env">{{ card.timedSummary.shownEnvs.join(' · ') }}</span>
                <span
                  v-if="card.timedSummary.restCount > 0"
                  class="scene-timed-more"
                  :title="card.timedSummary.restTitle"
                >
                  +{{ card.timedSummary.restCount }}
                </span>
              </div>
            </div>
          </template>

          <div class="scene-card-actions">
            <NButton size="small" title="查看/管理已关联的流水线" @click="openManagePipelinesModal(card)">
              管理流水线（{{ card.pipelineCount }}）
            </NButton>
            <NButton size="small" title="配置场景级定时任务" @click="openSceneTimedTasksModal(card)">
              ⏰ 配置定时任务
            </NButton>
            <NButton
              v-if="card.canToggle"
              size="small"
              :type="card.status === 'enabled' ? 'default' : 'primary'"
              :title="card.toggleTitle"
              :loading="togglingSceneIds.has(card.id)"
              @click="requestToggle(card)"
            >
              {{ card.nextActionIcon }} {{ card.nextActionLabel }}
            </NButton>
          </div>
        </div>
      </template>
    </div>

    <SceneEditModal v-model:show="editVisible" :scene="editingScene" @saved="onSceneSaved" />
    <SceneManagePipelinesModal
      v-model:show="manageVisible"
      :scene="manageScene"
      @changed="onPipelinesChanged"
    />
    <SceneTimedTasksModal v-model:show="timedVisible" :scene="timedScene" @saved="onSceneSaved" />

    <NModal
      v-model:show="toggleResultVisible"
      preset="card"
      :title="toggleResultTitle"
      class="scene-toggle-result"
      style="width: 520px; max-width: 94vw"
    >
      <div class="scene-toggle-result-list">
        <div
          v-for="(line, li) in toggleResultLines"
          :key="li"
          class="scene-toggle-result-line"
          :class="line.ok ? 'is-ok' : 'is-fail'"
        >
          {{ line.text }}
        </div>
      </div>
      <template #footer>
        <div class="scene-toggle-result-footer">
          <NButton type="primary" @click="toggleResultVisible = false">知道了</NButton>
        </div>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.scene-workspace {
  --sc-gap-8: 8px;
  --sc-gap-10: 10px;
  --sc-gap-12: 12px;
  --sc-gap-16: 16px;
  --sc-gap-20: 20px;
  --sc-fs-11: 11px;
  --sc-fs-12: 12px;
  --sc-fs-13: 13px;
  --sc-fs-14: 14px;
  --sc-fs-18: 18px;
  --sc-fs-20: 20px;
  --sc-fs-24: 24px;
  --sc-fs-48: 48px;
  --sc-radius-4: 4px;
  --sc-radius-8: 8px;
  --sc-radius-16: 16px;
  --sc-radius-10: 10px;
  --sc-radius-50: 50%;
  --sc-fw-600: 600;
  --sc-fw-700: 700;
  display: flex;
  flex-direction: column;
  gap: var(--sc-gap-16, 16px);
}
.scene-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sc-gap-12, 12px);
  flex-wrap: wrap;
}
.scene-toolbar-left {
  display: flex;
  align-items: center;
  gap: var(--sc-gap-8, 8px);
}
.scene-count {
  font-size: var(--sc-fs-13, 13px);
  color: var(--t2);
}
.scene-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(350px, 1fr));
  gap: var(--sc-gap-20, 20px);
}
.scene-state {
  grid-column: 1 / -1;
  text-align: center;
  padding: 40px;
  color: var(--t2);
  font-size: var(--sc-fs-13, 13px);
}
.scene-empty {
  grid-column: 1 / -1;
  text-align: center;
  padding: 60px 20px;
  color: var(--t2);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--sc-gap-12, 12px);
}
.scene-error {
  color: var(--r);
  font-size: var(--sc-fs-13, 13px);
}
.scene-empty-icon {
  font-size: var(--sc-fs-48, 48px);
  opacity: 0.5;
}
.scene-empty-text {
  font-size: var(--sc-fs-14, 14px);
}
.scene-card {
  background: var(--surface-solid);
  border: 1px solid var(--bd);
  border-radius: var(--sc-radius-16, 16px);
  padding: var(--sc-gap-20, 20px);
  position: relative;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: var(--sc-gap-12, 12px);
  transition: border-color 0.2s, transform 0.2s;
}
.scene-card:hover {
  border-color: var(--c);
  transform: translateY(-2px);
}
.scene-card-low {
  border-color: var(--r);
}
.scene-card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--sc-gap-8, 8px);
}
.scene-card-title {
  font-size: var(--sc-fs-18, 18px);
  font-weight: var(--sc-fw-600);
  color: var(--t);
  display: flex;
  align-items: center;
  gap: var(--sc-gap-8, 8px);
  min-width: 0;
}
.scene-card-icon {
  font-size: var(--sc-fs-20, 20px);
  flex: none;
}
.scene-card-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scene-card-header-right {
  display: flex;
  align-items: center;
  gap: var(--sc-gap-4, 4px);
  flex: none;
}
.scene-status {
  display: inline-flex;
  align-items: center;
  gap: var(--sc-gap-4, 4px);
  font-size: var(--sc-fs-11, 11px);
  padding: 2px 8px;
  border-radius: var(--sc-radius-10);
  flex: none;
  border: 1px solid var(--bd);
  color: var(--t2);
}
.scene-status::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: var(--sc-radius-50);
  background: var(--bd);
}
.scene-status-ok {
  color: var(--g);
  border-color: color-mix(in srgb, var(--g) 45%, transparent);
}
.scene-status-ok::before {
  background: var(--g);
}
.scene-status-warn {
  color: var(--o);
  border-color: color-mix(in srgb, var(--o) 45%, transparent);
}
.scene-status-warn::before {
  background: var(--o);
}
.scene-status-muted::before {
  background: var(--t2);
}
.scene-card-desc {
  font-size: var(--sc-fs-12, 12px);
  color: var(--t2);
  min-height: 18px;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.scene-card-stats {
  display: flex;
  gap: var(--sc-gap-16, 16px);
  padding: var(--sc-gap-12, 12px);
  background: var(--bg2);
  border-radius: var(--sc-radius-8, 8px);
}
.scene-stat-item {
  text-align: center;
  flex: 1;
  min-width: 0;
}
.scene-stat-value {
  font-size: var(--sc-fs-24, 24px);
  font-weight: var(--sc-fw-700);
  color: var(--c);
  line-height: 1.2;
}
.scene-stat-total {
  color: var(--t);
}
.scene-stat-issues {
  color: var(--r);
}
.scene-stat-label {
  font-size: var(--sc-fs-11, 11px);
  color: var(--t2);
  margin-top: var(--sc-gap-4, 4px);
}
.scene-card-exec {
  display: flex;
  align-items: center;
  gap: var(--sc-gap-16, 16px);
}
.scene-ring-wrap {
  position: relative;
  width: 56px;
  height: 56px;
  flex: none;
}
.scene-ring {
  display: block;
}
.scene-ring-bg {
  stroke: var(--bd);
}
.scene-ring-fg {
  transition: stroke-dashoffset 0.3s;
}
.scene-ring-muted {
  stroke: var(--t2);
}
.scene-ring-ok {
  stroke: var(--g);
}
.scene-ring-warn {
  stroke: var(--o);
}
.scene-ring-bad {
  stroke: var(--r);
}
.scene-ring-text {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--sc-fs-12, 12px);
  font-weight: var(--sc-fw-600);
  color: var(--t);
}
.scene-exec-right {
  display: flex;
  flex-direction: column;
  gap: var(--sc-gap-4, 4px);
  min-width: 0;
}
.scene-counts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sc-gap-8, 8px);
  font-size: var(--sc-fs-12, 12px);
}
.scene-count-item {
  white-space: nowrap;
}
.scene-count-pass {
  color: var(--g);
}
.scene-count-fail {
  color: var(--r);
}
.scene-count-running {
  color: var(--o);
}
.scene-count-pending {
  color: var(--t2);
}
.scene-last-exec {
  font-size: var(--sc-fs-11, 11px);
  color: var(--t2);
}
.scene-timed {
  font-size: var(--sc-fs-12, 12px);
  border-radius: var(--sc-radius-8, 8px);
  padding: var(--sc-gap-8, 8px) var(--sc-gap-10, 10px);
}
.scene-timed-empty {
  border: 1px dashed var(--bd);
  color: var(--t2);
}
.scene-timed-box {
  border: 1px solid var(--bd);
  background: var(--bg2);
  display: flex;
  flex-direction: column;
  gap: var(--sc-gap-4, 4px);
}
.scene-timed-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sc-gap-8, 8px);
}
.scene-timed-title {
  color: var(--t);
  font-weight: var(--sc-fw-600);
}
.scene-timed-cycle {
  color: var(--c);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scene-timed-envs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--sc-gap-6, 6px);
  color: var(--t2);
}
.scene-timed-env {
  font-family: Consolas, Menlo, monospace;
  color: var(--t2);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scene-timed-count {
  color: var(--c);
  font-size: var(--sc-fs-11, 11px);
  border: 1px solid color-mix(in srgb, var(--c) 40%, transparent);
  border-radius: var(--sc-radius-10);
  padding: 0 6px;
  flex: none;
}
.scene-timed-more {
  color: var(--t2);
  flex: none;
}
.scene-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sc-gap-8, 8px);
  margin-top: auto;
}
.scene-toggle-result-list {
  display: flex;
  flex-direction: column;
  gap: var(--sc-gap-6, 6px);
  max-height: 320px;
  overflow: auto;
  font-size: var(--sc-fs-12, 12px);
}
.scene-toggle-result-line {
  word-break: break-all;
}
.scene-toggle-result-line.is-ok {
  color: var(--g);
}
.scene-toggle-result-line.is-fail {
  color: var(--r);
}
.scene-toggle-result-footer {
  display: flex;
  justify-content: flex-end;
}
</style>
