<script setup lang="ts">
/**
 * 场景流水线管理弹窗（迁移自旧 openManagePipelinesModal / renderManagePipelinesListView /
 * switchManagePipelinesToAdd / submitAddPipelinesStaging / removePipelineFromScene）。
 * 列表视图：展示已关联流水线，支持新标签打开详情、移除（3 秒撤销窗口，到期真正发 DELETE）。
 * 添加视图：版本 → 套件类型 → 流水线树，支持搜索（3 秒防抖/回车）、分组勾选与已有项禁用。
 */
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { NButton, NCheckbox, NInput, NModal } from 'naive-ui';
import {
  addScenePipelines,
  getPipelines,
  getTestScene,
  legacyErrorText,
  removeScenePipeline,
} from '../../api/pipeline';
import type { PipelineRow } from '../../api/pipeline';
import {
  SCENE_ADD_EMPTY_TEXT,
  SCENE_PIPELINE_LOAD_ERROR_PREFIX,
  SCENE_PIPELINES_EMPTY_TEXT,
  allCheckState,
  buildAddPipelineTree,
  filterAddPipelineTree,
  pipelineDetailUrl,
  selectedAddableCount,
  toggleAllPipelines,
  togglePipelineItem,
  togglePipelineType,
  togglePipelineVersion,
  typeCheckState,
  versionCheckState,
  type PipelineTreeItem,
  type PipelineVersionGroup,
  type ScenePipeline,
  type SceneRow,
} from './sceneWorkspaceModel';

const show = defineModel<boolean>('show', { default: false });
const props = defineProps<{ scene: SceneRow | null }>();
const emit = defineEmits<{ changed: [] }>();

const view = ref<'list' | 'add'>('list');
const pipelines = ref<ScenePipeline[]>([]);
const listLoading = ref(false);
const listError = ref('');

const addLoading = ref(false);
const addError = ref('');
const tree = ref(buildAddPipelineTree([], new Set<string>()));
const staging = ref<Set<string>>(new Set());
const searchInput = ref('');
const appliedKeyword = ref('');
const expandedVersions = reactive(new Set<string>());
const expandedTypes = reactive(new Set<string>());
const submittingAdd = ref(false);
const totalPipelineCount = ref(0);

interface PendingRemove {
  timer: ReturnType<typeof setTimeout>;
  sceneId: number | string;
  pipelineId: number | string;
  pipelineName: string;
  pipeline: ScenePipeline;
  index: number;
}
const pendingRemoves = reactive(new Map<string, PendingRemove>());

let searchTimer: ReturnType<typeof setTimeout> | null = null;
let listSeq = 0;
let addSeq = 0;

const sceneName = computed(() => props.scene?.name || '');
const sceneId = computed(() => props.scene?.id);
const modalTitle = computed(() =>
  view.value === 'add' ? `+ 添加流水线 · ${sceneName.value}` : `📋 管理流水线 · ${sceneName.value}`,
);

const visibleTree = computed(() => filterAddPipelineTree(tree.value, appliedKeyword.value));
const selectedCount = computed(() => selectedAddableCount(tree.value, staging.value));
const allState = computed(() => allCheckState(tree.value, staging.value));

function notify(message: string, type: 'error' | 'success' | 'info' | 'warn' = 'info'): void {
  window.showToast?.(message, type);
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function clearSearchTimer(): void {
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
}

function flushPendingRemoves(): void {
  const pendingList = [...pendingRemoves.values()];
  pendingRemoves.clear();
  for (const pending of pendingList) {
    clearTimeout(pending.timer);
    void expireRemove(pending.sceneId, pending.pipelineId, pending);
  }
}

function isCurrentListView(seq: number, targetSceneId: number | string): boolean {
  return (
    seq === listSeq &&
    show.value &&
    view.value === 'list' &&
    sceneId.value === targetSceneId
  );
}

async function refreshPipelinesView(): Promise<void> {
  const targetSceneId = sceneId.value;
  if (targetSceneId === undefined) return;
  const seq = ++listSeq;
  listLoading.value = true;
  listError.value = '';
  try {
    const result = await getTestScene(targetSceneId);
    if (!isCurrentListView(seq, targetSceneId)) return;
    if (result && result.success !== false && result.data && Array.isArray(result.data.pipelines)) {
      pipelines.value = [...((result.data.pipelines as ScenePipeline[]) || [])];
    } else if (result && result.success === false) {
      listError.value = `${SCENE_PIPELINE_LOAD_ERROR_PREFIX}${legacyErrorText(result) || '未知错误'}`;
    } else {
      listError.value = `${SCENE_PIPELINE_LOAD_ERROR_PREFIX}响应格式异常`;
    }
  } catch (e: unknown) {
    if (!isCurrentListView(seq, targetSceneId)) return;
    listError.value = `获取场景流水线失败: ${errorText(e)}`;
  } finally {
    if (seq === listSeq) listLoading.value = false;
  }
}

function resetForOpen(): void {
  view.value = 'list';
  listError.value = '';
  addError.value = '';
  searchInput.value = '';
  appliedKeyword.value = '';
  clearSearchTimer();
  staging.value = new Set();
  flushPendingRemoves();
  pipelines.value = [...(props.scene?.pipelines || [])];
}

watch(
  show,
  (visible) => {
    if (visible) {
      resetForOpen();
      void refreshPipelinesView();
    } else {
      flushPendingRemoves();
    }
  },
  { immediate: true },
);

function openDetail(pipelineId: number | string): void {
  const url = pipelineDetailUrl(window.location.pathname, window.location.search, pipelineId);
  window.open(url, '_blank');
}

function restorePipeline(pending: PendingRemove): void {
  if (pipelines.value.some((p) => p.pipeline_id === pending.pipelineId)) return;
  const index = Math.max(0, Math.min(pending.index, pipelines.value.length));
  const next = pipelines.value.slice();
  next.splice(index, 0, pending.pipeline);
  pipelines.value = next;
}

async function expireRemove(
  id: number | string,
  pipelineId: number | string,
  pending: PendingRemove,
): Promise<void> {
  try {
    const result = await removeScenePipeline(id, pipelineId);
    if (!result || !result.success) {
      notify(
        `移除 ${pending.pipelineName} 失败: ${legacyErrorText(result) || ''}`,
        'error',
      );
      restorePipeline(pending);
      return;
    }
    emit('changed');
  } catch (e: unknown) {
    notify(`移除失败: ${errorText(e)}`, 'error');
    restorePipeline(pending);
  }
}

async function removePipeline(pipeline: ScenePipeline): Promise<void> {
  const id = sceneId.value;
  if (id === undefined) return;
  const pipelineId = pipeline.pipeline_id;
  if (pipelineId === undefined) return;
  const key = `${id}:${pipelineId}`;
  if (pendingRemoves.has(key)) return;
  const index = pipelines.value.findIndex((p) => p.pipeline_id === pipelineId);
  pipelines.value = pipelines.value.filter((p) => p.pipeline_id !== pipelineId);
  const pipelineName = pipeline.name || String(pipelineId);
  const pending: PendingRemove = {
    timer: setTimeout(() => {
      pendingRemoves.delete(key);
      void expireRemove(id, pipelineId, pending);
    }, 3000),
    sceneId: id,
    pipelineId,
    pipelineName,
    pipeline,
    index: index < 0 ? 0 : index,
  };
  pendingRemoves.set(key, pending);
  notify(`已移除 ${pipelineName}（3 秒内可撤销）`, 'info');
}

function undoRemove(pathKey: string): void {
  const pending = pendingRemoves.get(pathKey);
  if (!pending) {
    notify('撤销窗口已过期', 'error');
    return;
  }
  clearTimeout(pending.timer);
  pendingRemoves.delete(pathKey);
  restorePipeline(pending);
  notify(`已撤销移除 ${pending.pipelineName}`, 'success');
}

function undoLast(): void {
  const keys = [...pendingRemoves.keys()];
  const last = keys[keys.length - 1];
  if (last) undoRemove(last);
}

async function switchToAdd(): Promise<void> {
  if (!props.scene) return;
  const requestScene = props.scene;
  const seq = ++addSeq;
  view.value = 'add';
  addError.value = '';
  addLoading.value = true;
  staging.value = new Set();
  searchInput.value = '';
  appliedKeyword.value = '';
  clearSearchTimer();
  expandedVersions.clear();
  expandedTypes.clear();
  tree.value = buildAddPipelineTree([], new Set<string>());
  try {
    const result = await getPipelines({ page: 1, limit: 1000 });
    if (
      seq !== addSeq ||
      view.value !== 'add' ||
      !show.value ||
      props.scene !== requestScene
    ) {
      return;
    }
    const rows: PipelineRow[] = Array.isArray(result?.data) ? (result.data as PipelineRow[]) : [];
    totalPipelineCount.value = rows.length;
    const existingIds = new Set(
      (requestScene.pipelines || [])
        .map((p) => String(p.pipeline_id ?? ''))
        .filter(Boolean),
    );
    const built = buildAddPipelineTree(rows, existingIds);
    tree.value = built;
    for (const v of built) {
      expandedVersions.add(v.version);
      for (const t of v.types) expandedTypes.add(`${v.version}::${t.type}`);
    }
  } catch (e: unknown) {
    if (
      seq !== addSeq ||
      view.value !== 'add' ||
      !show.value ||
      props.scene !== requestScene
    ) {
      return;
    }
    addError.value = `${SCENE_PIPELINE_LOAD_ERROR_PREFIX}${errorText(e)}`;
  } finally {
    if (seq === addSeq) addLoading.value = false;
  }
}

function switchToList(): void {
  view.value = 'list';
  clearSearchTimer();
  void refreshPipelinesView();
}

function applySearch(): void {
  clearSearchTimer();
  appliedKeyword.value = searchInput.value;
}

watch(searchInput, (value) => {
  clearSearchTimer();
  searchTimer = setTimeout(() => {
    searchTimer = null;
    appliedKeyword.value = value;
  }, 3000);
});

function toggleVersion(version: string): void {
  if (expandedVersions.has(version)) expandedVersions.delete(version);
  else expandedVersions.add(version);
}

function toggleType(key: string): void {
  if (expandedTypes.has(key)) expandedTypes.delete(key);
  else expandedTypes.add(key);
}

function onToggleAll(checked: boolean): void {
  staging.value = toggleAllPipelines(staging.value, tree.value, checked);
}

function onToggleVersion(version: PipelineVersionGroup | undefined, checked: boolean): void {
  if (!version) return;
  staging.value = togglePipelineVersion(staging.value, version, checked);
}

function onToggleType(version: PipelineVersionGroup | undefined, typeName: string, checked: boolean): void {
  const type = version?.types.find((t) => t.type === typeName);
  if (!type) return;
  staging.value = togglePipelineType(staging.value, type, checked);
}

function onToggleItem(item: PipelineTreeItem, checked: boolean): void {
  staging.value = togglePipelineItem(staging.value, item, checked);
}

async function submitAdd(): Promise<void> {
  const id = sceneId.value;
  if (id === undefined || submittingAdd.value) return;
  const pipelineIds = [...staging.value];
  if (pipelineIds.length === 0) {
    notify('请先勾选要添加的流水线', 'error');
    return;
  }
  submittingAdd.value = true;
  try {
    const result = await addScenePipelines(id, pipelineIds);
    if (result && result.success) {
      notify(`已添加 ${pipelineIds.length} 条流水线`, 'success');
      staging.value = new Set();
      emit('changed');
      view.value = 'list';
      await refreshPipelinesView();
      return;
    }
    notify(`添加失败: ${legacyErrorText(result) || '未知错误'}`, 'error');
  } catch (e: unknown) {
    notify(`添加失败: ${errorText(e)}`, 'error');
  } finally {
    submittingAdd.value = false;
  }
}

onBeforeUnmount(() => {
  listSeq += 1;
  addSeq += 1;
  clearSearchTimer();
  flushPendingRemoves();
});

const headerBadge = computed(() => pipelines.value.length);
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    :mask-closable="false"
    class="scene-manage-pipelines"
    style="width: 760px; max-width: 95vw"
  >
    <template #header>
      <div class="scene-pl-head">
        <span class="scene-pl-title">{{ modalTitle }}</span>
        <span v-if="view === 'list'" id="manage-pipelines-count-badge" class="scene-pl-badge">
          ({{ headerBadge }})
        </span>
        <button
          v-if="view === 'add'"
          type="button"
          class="scene-pl-back-link"
          title="返回已关联流水线列表"
          @click="switchToList"
        >
          ← 返回列表
        </button>
      </div>
    </template>

    <div id="manage-pipelines-view" class="scene-pl-view">
      <template v-if="view === 'list'">
        <div v-if="listLoading" class="scene-pl-state">加载中...</div>
        <div v-else-if="listError" class="scene-pl-state scene-pl-error" role="alert">{{ listError }}</div>
        <div v-else-if="pipelines.length === 0" class="scene-pl-empty-box">
          <div class="scene-pl-empty-icon">📋</div>
          <div class="scene-pl-empty-text">{{ SCENE_PIPELINES_EMPTY_TEXT }}</div>
          <NButton type="primary" @click="switchToAdd">+ 添加流水线</NButton>
        </div>
        <template v-else>
          <div class="scene-pl-list-title">已关联流水线（{{ pipelines.length }}）</div>
          <div class="scene-pl-rows">
            <div v-for="p in pipelines" :key="String(p.pipeline_id ?? p.name)" class="scene-pl-row">
              <button
                type="button"
                class="scene-pl-name"
                :title="`在新标签页打开详情`"
                @click="openDetail(p.pipeline_id ?? '')"
              >
                {{ p.name || p.pipeline_id }}
              </button>
              <span v-if="Number(p.issue_count || 0) > 0" class="scene-pl-issue-badge">
                {{ Number(p.issue_count || 0) }} 问题
              </span>
              <NButton
                quaternary
                size="tiny"
                type="error"
                class="scene-pl-remove"
                title="从场景移除"
                aria-label="从场景移除"
                @click="removePipeline(p)"
              >
                ✕
              </NButton>
            </div>
          </div>
          <div class="scene-pl-hint">点名称在新窗口打开详情 · 点 ✕ 移除</div>
        </template>
      </template>

      <template v-else>
        <div v-if="addLoading" class="scene-pl-state">加载中...</div>
        <div v-else-if="addError" class="scene-pl-state scene-pl-error" role="alert">{{ addError }}</div>
        <template v-else>
          <div class="scene-pl-toolbar">
            <NInput
              v-model:value="searchInput"
              size="small"
              placeholder="搜索流水线名称...(回车或停顿3秒后过滤)"
              :input-props="{ id: 'pipeline-search' }"
              class="scene-pl-search"
              @keyup.enter="applySearch"
            />
            <NCheckbox
              :checked="allState.checked"
              :indeterminate="allState.indeterminate"
              label="全选"
              id="select-all-pipelines"
              @update:checked="onToggleAll"
            />
            <span class="scene-pl-summary">
              共 {{ totalPipelineCount }} 个，本次添加
              <span id="selected-pipeline-count" class="scene-pl-count">{{ selectedCount }}</span>
            </span>
          </div>
          <div id="pipeline-tree-container" class="scene-pl-tree">
            <template v-for="version in visibleTree" :key="version.version">
              <div class="scene-pl-version-head">
                <button
                  type="button"
                  class="scene-pl-toggle"
                  :title="expandedVersions.has(version.version) ? '收起版本' : '展开版本'"
                  @click="toggleVersion(version.version)"
                >
                  {{ expandedVersions.has(version.version) ? '▼' : '▶' }}
                </button>
                <NCheckbox
                  :checked="versionCheckState(version, staging).checked"
                  :indeterminate="versionCheckState(version, staging).indeterminate"
                  :disabled="version.availableCount === 0"
                  class="version-checkbox"
                  @update:checked="(checked: boolean) => onToggleVersion(version, checked)"
                />
                <span class="scene-pl-version-name">{{ version.version }}</span>
                <span class="scene-pl-count">(可加 {{ version.availableCount }}/{{ version.totalCount }})</span>
              </div>
              <template v-if="expandedVersions.has(version.version)">
                <template v-for="type in version.types" :key="type.type">
                  <div class="scene-pl-type-head">
                    <button
                      type="button"
                      class="scene-pl-toggle"
                      :title="expandedTypes.has(`${version.version}::${type.type}`) ? '收起类型' : '展开类型'"
                      @click="toggleType(`${version.version}::${type.type}`)"
                    >
                      {{ expandedTypes.has(`${version.version}::${type.type}`) ? '▼' : '▶' }}
                    </button>
                    <NCheckbox
                      :checked="typeCheckState(type, staging).checked"
                      :indeterminate="typeCheckState(type, staging).indeterminate"
                      :disabled="type.availableCount === 0"
                      class="type-checkbox"
                      @update:checked="(checked: boolean) => onToggleType(version, type.type, checked)"
                    />
                    <span class="scene-pl-type-name">{{ type.type }}</span>
                    <span class="scene-pl-count">(可加 {{ type.availableCount }}/{{ type.totalCount }})</span>
                  </div>
                  <div v-if="expandedTypes.has(`${version.version}::${type.type}`)" class="scene-pl-items">
                    <div
                      v-for="item in type.items"
                      :key="item.pipeline_id"
                      class="scene-pl-item"
                      :class="{ 'is-existing': item.existing }"
                    >
                      <NCheckbox
                        :checked="item.existing || staging.has(item.pipeline_id)"
                        :disabled="item.existing"
                        :title="item.existing ? '已关联，不可重复添加' : undefined"
                        class="pipeline-checkbox"
                        @update:checked="(checked: boolean) => onToggleItem(item, checked)"
                      />
                      <span class="scene-pl-item-name">{{ item.name }}</span>
                      <span v-if="item.existing" class="scene-pl-existing-badge">已关联</span>
                    </div>
                  </div>
                </template>
              </template>
            </template>
            <div v-if="visibleTree.length === 0" class="scene-pl-state">{{ SCENE_ADD_EMPTY_TEXT }}</div>
          </div>
        </template>
      </template>
    </div>

    <template #footer>
      <div class="scene-pl-footer">
        <template v-if="view === 'list'">
          <div class="scene-pl-footer-left">
            <NButton v-if="pendingRemoves.size > 0" size="small" title="撤销最近一次移除" @click="undoLast">
              撤销移除
            </NButton>
          </div>
          <NButton type="primary" @click="switchToAdd">+ 添加流水线</NButton>
        </template>
        <template v-else>
          <NButton @click="switchToList">← 返回列表</NButton>
          <NButton
            id="add-pipelines-submit-btn"
            type="primary"
            :disabled="selectedCount === 0 || submittingAdd"
            :loading="submittingAdd"
            @click="submitAdd"
          >
            {{ submittingAdd ? '提交中...' : `添加（${selectedCount}）` }}
          </NButton>
        </template>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.scene-manage-pipelines {
  --spl-gap-8: 8px;
  --spl-fw-600: 600;
}
.scene-pl-head {
  display: flex;
  align-items: center;
  gap: var(--spl-gap-8, 8px);
  min-width: 0;
}
.scene-pl-title {
  font-weight: var(--spl-fw-600);
  color: var(--t);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scene-pl-badge {
  font-size: var(--spl-fs-12, 12px);
  color: var(--t2);
  flex: none;
}
.scene-pl-back-link {
  margin-left: auto;
  border: none;
  background: transparent;
  color: var(--c);
  font-size: var(--spl-fs-12, 12px);
  cursor: pointer;
  flex: none;
}
.scene-pl-view {
  min-height: 160px;
}
.scene-pl-state {
  padding: 24px 0;
  text-align: center;
  color: var(--t2);
  font-size: var(--spl-fs-13, 13px);
}
.scene-pl-error {
  color: var(--r);
}
.scene-pl-empty-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--spl-gap-10, 10px);
  padding: 28px 0;
}
.scene-pl-empty-icon {
  font-size: var(--spl-fs-28, 28px);
}
.scene-pl-empty-text {
  color: var(--t2);
  font-size: var(--spl-fs-13, 13px);
}
.scene-pl-list-title {
  font-size: var(--spl-fs-12, 12px);
  color: var(--t2);
  margin-bottom: var(--spl-gap-8, 8px);
}
.scene-pl-rows {
  max-height: 360px;
  overflow: auto;
  border: 1px solid var(--bd);
  border-radius: var(--spl-radius-8, 8px);
}
.scene-pl-row {
  display: flex;
  align-items: center;
  gap: var(--spl-gap-8, 8px);
  padding: 8px 10px;
  border-bottom: 1px solid var(--bd);
}
.scene-pl-row:last-child {
  border-bottom: none;
}
.scene-pl-name {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  text-align: left;
  color: var(--c);
  font-size: var(--spl-fs-13, 13px);
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scene-pl-name:hover {
  text-decoration: underline;
}
.scene-pl-issue-badge {
  flex: none;
  font-size: var(--spl-fs-11, 11px);
  color: var(--r);
  border: 1px solid color-mix(in srgb, var(--r) 50%, transparent);
  border-radius: var(--spl-radius-10, 10px);
  padding: 1px 6px;
}
.scene-pl-hint {
  margin-top: var(--spl-gap-8, 8px);
  font-size: var(--spl-fs-12, 12px);
  color: var(--t2);
}
.scene-pl-toolbar {
  display: flex;
  align-items: center;
  gap: var(--spl-gap-10, 10px);
  flex-wrap: wrap;
  margin-bottom: var(--spl-gap-8, 8px);
}
.scene-pl-search {
  flex: 1;
  min-width: 220px;
}
.scene-pl-summary {
  font-size: var(--spl-fs-12, 12px);
  color: var(--t2);
  margin-left: auto;
}
.scene-pl-count {
  color: var(--c);
}
.scene-pl-tree {
  max-height: 340px;
  overflow: auto;
  border: 1px solid var(--bd);
  border-radius: var(--spl-radius-8, 8px);
}
.scene-pl-version-head {
  display: flex;
  align-items: center;
  gap: var(--spl-gap-8, 8px);
  padding: 6px 10px;
  background: var(--bg2);
  border-bottom: 1px solid var(--bd);
  font-size: var(--spl-fs-13, 13px);
  color: var(--t);
  font-weight: var(--spl-fw-600);
}
.scene-pl-type-head {
  display: flex;
  align-items: center;
  gap: var(--spl-gap-8, 8px);
  padding: 5px 10px 5px 26px;
  border-bottom: 1px solid var(--bd);
  font-size: var(--spl-fs-12, 12px);
  color: var(--t);
}
.scene-pl-toggle {
  border: none;
  background: transparent;
  color: var(--t2);
  cursor: pointer;
  font-size: var(--spl-fs-11, 11px);
  padding: 0 2px;
}
.scene-pl-version-name,
.scene-pl-type-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scene-pl-items {
  padding: 4px 10px 4px 44px;
}
.scene-pl-item {
  display: flex;
  align-items: center;
  gap: var(--spl-gap-8, 8px);
  padding: 3px 0;
  font-size: var(--spl-fs-12, 12px);
  color: var(--t);
  min-width: 0;
}
.scene-pl-item.is-existing {
  opacity: 0.45;
}
.scene-pl-item-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scene-pl-existing-badge {
  flex: none;
  font-size: var(--spl-fs-11, 11px);
  color: var(--t2);
  border: 1px solid var(--bd);
  border-radius: var(--spl-radius-10, 10px);
  padding: 0 5px;
}
.scene-pl-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--spl-gap-8, 8px);
}
.scene-pl-footer-left {
  display: flex;
  gap: var(--spl-gap-8, 8px);
}
</style>
