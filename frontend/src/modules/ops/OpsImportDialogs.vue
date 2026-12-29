<script setup lang="ts">
/**
 * OpsImportDialogs.vue — 环境运维「从环境管理平台导入」弹窗与「选择导入节点」子弹窗。
 * 对应旧 Web_UI/pages/ops.js 的 openImportModal / openImportNodes / importSelected / removeSelected / removeSingle。
 * 保留旧 DOM 锚点（#import-modal、#import-nodes-dialog 及内部 id/class/文案），逻辑委托 opsImportModel。
 */
import { computed, h, nextTick, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue';
import type { DataTableColumns } from 'naive-ui';
import { NButton, NDataTable, NInput, NSelect } from 'naive-ui';
import type { ImportClusterRow, ImportNodeRow, LegacyResponse } from '../../api/ops';
import {
  batchRemoveEnvironmentsRaw,
  fetchImportNodesByEnvIdRaw,
  fetchImportedNodesRaw,
  importEnvironmentsRaw,
  removeEnvironmentByKeyRaw,
  searchImportClustersRaw,
} from '../../api/ops';
import {
  IMPORT_GROUP_OPTIONS,
  IMPORT_IMPORTED_OPTIONS,
  IMPORT_PAGE_SIZE,
  IMPORT_STATUS_OPTIONS,
  batchRemoveSuccessMessage,
  buildImportClusterPayload,
  buildImportSearchQuery,
  canRemoveSelectedImport,
  countSelectedNodes,
  createImportFilters,
  errorMessageOf,
  filterImportClusters,
  formatNodeBrandModel,
  formatNodeType,
  headerSelectionState,
  importCellText,
  importClusterStatusLabel,
  importCountText,
  importEnvironmentKey,
  importEnvironmentLabel,
  importFailureMessage,
  importFilteredMessage,
  importSuccessMessage,
  nodesSavingValue,
  pruneImportSelection,
  resolveImportNodeSelection,
  selectedImportRows,
  setImportSelectionRow,
  toggleImportSelectionAll,
} from './opsImportModel';
import type {
  ImportFilterValues,
  ImportResultState,
  ImportSelectionMap,
} from './opsImportModel';

interface ImportNodeEntry {
  nodes: ImportNodeRow[];
  saved: number[];
}

interface ImportNodeContext {
  key: string;
  trigger: HTMLElement | null;
}

interface ImportActionData {
  success?: boolean;
  error?: string;
  failed?: number;
  filtered?: number;
}

const filters = reactive<ImportFilterValues>(createImportFilters());
const groupOptions = [
  { label: '全部', value: '' },
  ...IMPORT_GROUP_OPTIONS.map((group) => ({ label: group, value: group })),
];
const pagination = { pageSize: IMPORT_PAGE_SIZE };

const importOpen = ref(false);
const nodesOpen = ref(false);
const loading = ref(false);
const busy = ref(false);
const resultMessage = ref('');
const resultState = ref<ImportResultState>('');
const filteredProductCount = ref(0);
const clusters = shallowRef<ImportClusterRow[]>([]);
const selection = reactive<ImportSelectionMap>(new Map());
const nodeCache = new Map<string, ImportNodeEntry>();
const nodesLoading = ref(false);
const nodesError = ref('');
const nodesEnvironment = ref('');
const nodes = shallowRef<ImportNodeRow[]>([]);
const nodeSelected = ref<Set<number>>(new Set());
const importDialogEl = ref<HTMLDialogElement | null>(null);
const nodesDialogEl = ref<HTMLDialogElement | null>(null);

let importSearch: AbortController | null = null;
let nodeContext: ImportNodeContext | null = null;
let disposed = false;

const selectionCount = computed(() => selection.size);
const headerState = computed(() => headerSelectionState(clusters.value, selection));
const countText = computed(() =>
  importCountText({
    scope: currentScope(),
    rows: clusters.value,
    filteredProductCount: filteredProductCount.value,
  }),
);
const submitDisabled = computed(() => busy.value || selection.size === 0);
const removeDisabled = computed(
  () => busy.value || !canRemoveSelectedImport(clusters.value, selection),
);

const nodeAllIds = computed(() => nodes.value.map((node) => Number(node.node_id)));
const nodeCheckedCount = computed(() => countSelectedNodes(nodes.value, nodeSelected.value));
const nodeSelectAllState = computed(() => {
  const all = nodes.value.length;
  const checked = nodeCheckedCount.value;
  return { checked: all > 0 && checked === all, indeterminate: checked > 0 && checked < all };
});
const nodeSelectionCountText = computed(() =>
  nodes.value.length ? `已选 ${nodeCheckedCount.value} / ${nodes.value.length} 个节点` : '',
);
const nodeSaveDisabled = computed(() => nodesLoading.value || nodeCheckedCount.value === 0);

function currentScope(): string | null {
  return window.PlatformProduct?.current?.() ?? null;
}

function setImportResult(message: string, state: ImportResultState = ''): void {
  resultMessage.value = message;
  resultState.value = state;
}

function showDialog(el: HTMLDialogElement | null): void {
  if (!el || el.open) return;
  if (typeof el.showModal === 'function') {
    el.showModal();
    return;
  }
  el.setAttribute('open', '');
}

function hideDialog(el: HTMLDialogElement | null): void {
  if (!el) return;
  if (el.open && typeof el.close === 'function') {
    el.close();
    return;
  }
  el.removeAttribute('open');
}

watch(
  importOpen,
  (open) => {
    const el = importDialogEl.value;
    if (!open) {
      hideDialog(el);
      return;
    }
    showDialog(el);
    void nextTick(() => {
      document.getElementById('import-filter-ip')?.focus();
    });
  },
  { flush: 'post' },
);

watch(
  nodesOpen,
  (open) => {
    const el = nodesDialogEl.value;
    if (open) showDialog(el);
    else hideDialog(el);
  },
  { flush: 'post' },
);

async function loadImportClusters(preserveResult = false): Promise<void> {
  if (busy.value || !importOpen.value || disposed) return;
  importSearch?.abort();
  const request = new AbortController();
  importSearch = request;
  loading.value = true;
  if (!preserveResult) setImportResult('正在读取环境管理平台…');
  const snapshot = { ...filters };
  const query = buildImportSearchQuery(snapshot);
  try {
    const res = await searchImportClustersRaw(query, request.signal);
    if (request.signal.aborted || importSearch !== request || disposed) return;
    const payload = res.data;
    const rawRows = payload.data;
    if (!res.ok || !Array.isArray(rawRows)) {
      throw new Error(payload.error || '环境查询失败');
    }
    filteredProductCount.value = Number(payload.filtered_product_count) || 0;
    const rows = filterImportClusters(rawRows, snapshot);
    clusters.value = rows;
    pruneImportSelection(selection, rows);
    if (!preserveResult) {
      const filtered = importFilteredMessage(
        filteredProductCount.value,
        payload.filtered_products,
        currentScope(),
      );
      setImportResult(filtered.message, filtered.state);
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name !== 'AbortError' && importSearch === request && !disposed) {
      setImportResult(errorMessageOf(error, '环境查询失败'), 'error');
    }
  } finally {
    if (importSearch === request) {
      importSearch = null;
      loading.value = false;
    }
  }
}

function openImportModal(): void {
  if (importOpen.value) return;
  Object.assign(filters, createImportFilters());
  selection.clear();
  nodeCache.clear();
  filteredProductCount.value = 0;
  setImportResult('');
  importOpen.value = true;
  void loadImportClusters();
}

function closeImportModal(): void {
  if (busy.value) return;
  importSearch?.abort();
  importSearch = null;
  loading.value = false;
  importOpen.value = false;
}

function toggleImportSelectAll(checked: boolean): void {
  if (busy.value) return;
  toggleImportSelectionAll(selection, clusters.value, checked);
}

function onImportClusterCheckboxChange(key: string, checked: boolean): void {
  if (busy.value) return;
  setImportSelectionRow(selection, key, checked);
}

function toggleAllNodes(checked: boolean): void {
  const allIds = nodeAllIds.value;
  nodeSelected.value = checked ? new Set(allIds) : new Set();
}

function toggleImportNode(id: number, checked: boolean): void {
  const next = new Set(nodeSelected.value);
  if (checked) next.add(id);
  else next.delete(id);
  nodeSelected.value = next;
}

async function openImportNodes(
  key: string,
  trigger: HTMLElement | null = null,
): Promise<void> {
  if (busy.value || nodesOpen.value || disposed) return;
  const row = clusters.value.find((item) => importEnvironmentKey(item) === key);
  if (!row || row.id === undefined || row.id === null) return;
  const context: ImportNodeContext = { key, trigger };
  nodeContext = context;
  nodesEnvironment.value = importEnvironmentLabel(row);
  nodesError.value = '';
  nodes.value = [];
  nodeSelected.value = new Set();
  nodesLoading.value = true;
  nodesOpen.value = true;
  try {
    let entry = nodeCache.get(key);
    if (!entry) {
      const nodesPromise = fetchImportNodesByEnvIdRaw(row.id);
      const importedPromise = row.exists ? fetchImportedNodesRaw(key) : null;
      const [nodesRes, importedRes] = await Promise.all([nodesPromise, importedPromise] as const);
      if (!nodesRes.ok || !nodesRes.data.success) {
        throw new Error(nodesRes.data.error || '节点查询失败');
      }
      if (importedRes && (!importedRes.ok || !importedRes.data.success)) {
        throw new Error(importedRes.data.error || '节点查询失败');
      }
      if (disposed || nodeContext !== context || !nodesOpen.value) return;
      entry = {
        nodes: Array.isArray(nodesRes.data.nodes) ? nodesRes.data.nodes : [],
        saved: (importedRes?.data.node_ids || []).map(Number),
      };
      nodeCache.set(key, entry);
    }
    if (disposed || nodeContext !== context || !nodesOpen.value) return;
    if (!entry.nodes.length) {
      nodes.value = [];
      nodesLoading.value = false;
      return;
    }
    const allIds = entry.nodes.map((node) => Number(node.node_id));
    const picked = selection.get(key);
    const selectedIds = resolveImportNodeSelection(picked, entry.saved, allIds);
    nodes.value = entry.nodes;
    nodeSelected.value = new Set(selectedIds);
    nodesLoading.value = false;
  } catch (error) {
    if (disposed || nodeContext !== context || !nodesOpen.value) return;
    nodesLoading.value = false;
    nodesError.value = `节点加载失败：${errorMessageOf(error, '节点查询失败')}`;
  }
}

function closeNodesDialog(): void {
  const trigger = nodeContext?.trigger ?? null;
  nodeContext = null;
  nodesOpen.value = false;
  if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
}

function saveImportNodes(): void {
  const context = nodeContext;
  if (!context || nodesLoading.value) return;
  const selectedIds = nodeAllIds.value.filter((id) => nodeSelected.value.has(id));
  if (!selectedIds.length) return;
  selection.set(context.key, nodesSavingValue(selectedIds, nodes.value.length));
  closeNodesDialog();
}

async function refreshEnvironmentList(): Promise<void> {
  // legacy.d.ts 只声明了 loadEnvData / refreshEnvironmentsPage；loadOpsEnvironments 是旧 ops.js 模块内函数，不在 window。
  if (typeof window.loadEnvData === 'function') {
    await window.loadEnvData();
    return;
  }
  window.refreshEnvironmentsPage?.();
}

async function submitImportChange<T extends ImportActionData>(
  action: string,
  request: () => Promise<LegacyResponse<T>>,
  successMessage: (result: T) => string,
): Promise<void> {
  if (busy.value || disposed) return;
  busy.value = true;
  setImportResult(`正在${action}…`);
  try {
    const res = await request();
    if (disposed) return;
    if (!res.ok || !res.data.success) {
      throw new Error(res.data.error || `${action}失败`);
    }
    const data = res.data;
    const state: 'warning' | 'success' = data.failed || data.filtered ? 'warning' : 'success';
    setImportResult(successMessage(data), state);
    selection.clear();
    nodeCache.clear();
    await refreshEnvironmentList();
    if (disposed) return;
    busy.value = false;
    await loadImportClusters(true);
  } catch (error) {
    if (!disposed) {
      setImportResult(
        importFailureMessage(action, errorMessageOf(error, `${action}失败`)),
        'error',
      );
    }
  } finally {
    if (!disposed) busy.value = false;
  }
}

function importSelected(): void {
  if (busy.value || disposed) return;
  const selected = selectedImportRows(clusters.value, selection);
  if (!selected.length) return;
  const payload = selected.map((row) =>
    buildImportClusterPayload(row, selection.get(importEnvironmentKey(row))),
  );
  void submitImportChange('导入', () => importEnvironmentsRaw(payload), importSuccessMessage);
}

function removeSelected(): void {
  if (busy.value || disposed) return;
  const selected = selectedImportRows(clusters.value, selection).filter((row) => row.exists);
  if (!selected.length || !window.confirm(`确定要移除选中的 ${selected.length} 个环境吗？`)) {
    return;
  }
  const keys = selected.map(importEnvironmentKey);
  void submitImportChange('移除', () => batchRemoveEnvironmentsRaw(keys), batchRemoveSuccessMessage);
}

function removeSingle(key: string): void {
  if (busy.value || disposed || !window.confirm(`确定要移除环境 ${key} 吗？`)) return;
  void submitImportChange('移除', () => removeEnvironmentByKeyRaw(key), () => '环境已移除');
}

function clusterRowKey(row: ImportClusterRow): string {
  return importEnvironmentKey(row) || String(row.id ?? '');
}

function nodeRowKey(node: ImportNodeRow): string {
  return String(node.node_id ?? '');
}

const columns = computed<DataTableColumns<ImportClusterRow>>(() => [
  {
    key: 'select',
    title: () =>
      h('input', {
        type: 'checkbox',
        class: 'st-checkbox-header',
        'aria-label': '选择全部筛选结果',
        checked: headerState.value.checked,
        indeterminate: headerState.value.indeterminate,
        disabled: busy.value,
        onChange: (event: Event) =>
          toggleImportSelectAll((event.target as HTMLInputElement).checked),
      }),
    render: (row) => {
      const key = importEnvironmentKey(row);
      if (!key) return null;
      return h('input', {
        type: 'checkbox',
        class: 'cluster-checkbox',
        'data-import-key': key,
        'aria-label': `选择 ${importEnvironmentLabel(row)}`,
        checked: selection.has(key),
        disabled: busy.value,
        onChange: (event: Event) =>
          onImportClusterCheckboxChange(key, (event.target as HTMLInputElement).checked),
      });
    },
  },
  {
    key: 'cluster_ip',
    title: '环境',
    render: (row) => {
      const address = importEnvironmentLabel(row);
      const name = row.env_name && row.env_name !== address ? h('small', row.env_name) : null;
      return h('div', { class: 'env-import-identity' }, [address, name]);
    },
  },
  { key: 'product', title: '产品', render: (row) => importCellText(row, 'product') },
  { key: 'version', title: '版本', render: (row) => importCellText(row, 'version') },
  { key: 'arch', title: '架构', render: (row) => importCellText(row, 'arch') },
  { key: 'node_count', title: '节点数', render: (row) => importCellText(row, 'node_count') },
  {
    key: 'cluster_status',
    title: '状态',
    render: (row) => importClusterStatusLabel(row.cluster_status),
  },
  { key: 'user_info', title: '使用人', render: (row) => importCellText(row, 'user_info') },
  { key: 'group_info', title: '归属组', render: (row) => importCellText(row, 'group_info') },
  { key: 'purpose', title: '用途', render: (row) => importCellText(row, 'purpose') },
  {
    key: 'exists',
    title: '导入状态',
    render: (row) =>
      h(
        'span',
        { class: row.exists ? 'env-import-state is-imported' : 'env-import-state' },
        row.exists ? '已导入' : '未导入',
      ),
  },
  {
    key: 'actions',
    title: '操作',
    render: (row) => {
      const key = importEnvironmentKey(row);
      const actions = [];
      if (row.id !== undefined && row.id !== null) {
        actions.push(
          h(
            NButton,
            {
              size: 'tiny',
              class: 'import-action-btn',
              'data-import-key': key,
              onClick: (event: MouseEvent) => {
                const trigger = event.currentTarget;
                void openImportNodes(key, trigger instanceof HTMLElement ? trigger : null);
              },
            },
            { default: () => '选择节点' },
          ),
        );
      }
      if (row.exists) {
        actions.push(
          h(
            NButton,
            {
              size: 'tiny',
              class: 'import-action-btn',
              'data-import-key': key,
              onClick: () => removeSingle(key),
            },
            { default: () => '移除' },
          ),
        );
      }
      return h('div', { class: 'env-import-row-actions' }, actions);
    },
  },
]);

const nodeColumns = computed<DataTableColumns<ImportNodeRow>>(() => [
  {
    key: 'select',
    title: '选择',
    render: (node) => {
      const id = Number(node.node_id);
      const address = node.manage_ip || String(id);
      return h('input', {
        type: 'checkbox',
        class: 'node-checkbox',
        'data-node-id': id,
        'aria-label': `选择节点 ${address}`,
        checked: nodeSelected.value.has(id),
        onChange: (event: Event) =>
          toggleImportNode(id, (event.target as HTMLInputElement).checked),
      });
    },
  },
  {
    key: 'manage_ip',
    title: '管理 IP',
    render: (node) => {
      const id = Number(node.node_id);
      const address = node.manage_ip || String(id);
      return h('div', { class: 'env-import-identity' }, address);
    },
  },
  { key: 'node_type', title: '节点类型', render: (node) => formatNodeType(node) },
  { key: 'brand_model', title: '品牌型号', render: (node) => formatNodeBrandModel(node) },
  { key: 'esn', title: 'ESN', render: (node) => node.esn || '—' },
]);

onBeforeUnmount(() => {
  disposed = true;
  importSearch?.abort();
  importSearch = null;
  nodeContext = null;
});

defineExpose({ open: openImportModal });
</script>

<template>
  <dialog
    id="import-modal"
    ref="importDialogEl"
    class="env-import-dialog"
    aria-labelledby="env-import-title"
    @cancel.prevent="closeImportModal"
  >
    <header class="env-import-header">
      <div>
        <h2 id="env-import-title">从环境管理平台导入</h2>
        <p>选择环境，或为集群指定要导入的节点。</p>
      </div>
      <NButton attr-type="button" @click="closeImportModal">关闭</NButton>
    </header>
    <div class="env-import-body">
      <form class="env-import-filters" @submit.prevent="loadImportClusters()">
        <label>
          环境
          <NInput
            v-model:value="filters.keyword"
            placeholder="搜索 IP 或名称"
            :input-props="{ id: 'import-filter-ip', type: 'search' }"
          />
        </label>
        <label>
          使用人
          <NInput
            v-model:value="filters.userInfo"
            placeholder="搜索使用人"
            :input-props="{ id: 'import-filter-user', type: 'search' }"
          />
        </label>
        <label>
          导入状态
          <NSelect
            id="import-filter-imported"
            v-model:value="filters.imported"
            :options="IMPORT_IMPORTED_OPTIONS"
          />
        </label>
        <NButton attr-type="submit">查询</NButton>
        <details class="env-import-advanced">
          <summary>更多筛选</summary>
          <div class="env-import-filters">
            <label>
              归属组
              <NSelect
                id="import-filter-group"
                v-model:value="filters.group"
                :options="groupOptions"
              />
            </label>
            <label>
              用途
              <NInput
                v-model:value="filters.purpose"
                placeholder="搜索用途"
                :input-props="{ id: 'import-filter-purpose', type: 'search' }"
              />
            </label>
            <label>
              状态
              <NSelect
                id="import-filter-status"
                v-model:value="filters.status"
                :options="IMPORT_STATUS_OPTIONS"
              />
            </label>
          </div>
        </details>
      </form>
      <div id="import-count" class="env-import-count" aria-live="polite">{{ countText }}</div>
      <div
        id="import-result"
        class="env-import-result"
        role="status"
        aria-live="polite"
        :data-state="resultState"
      >
        {{ resultMessage }}
      </div>
      <div id="import-table-container" :aria-busy="loading ? 'true' : undefined">
        <NDataTable
          :columns="columns"
          :data="clusters"
          :row-key="clusterRowKey"
          :loading="loading"
          :pagination="pagination"
          max-height="min(420px, 46dvh)"
        >
          <template #empty>暂无数据</template>
        </NDataTable>
      </div>
    </div>
    <footer class="env-import-footer">
      <span id="import-selected-count" aria-live="polite">已选 {{ selectionCount }} 个环境</span>
      <div class="import-footer-actions">
        <NButton attr-type="button" @click="closeImportModal">取消</NButton>
        <NButton
          id="import-remove-selected"
          attr-type="button"
          type="error"
          :disabled="removeDisabled"
          @click="removeSelected"
        >
          移除选中
        </NButton>
        <NButton
          id="import-submit-selected"
          attr-type="button"
          type="primary"
          :disabled="submitDisabled"
          @click="importSelected"
        >
          导入选中
        </NButton>
      </div>
    </footer>
  </dialog>

  <dialog
    id="import-nodes-dialog"
    ref="nodesDialogEl"
    class="env-import-dialog env-import-nodes-dialog"
    aria-labelledby="import-nodes-title"
    @cancel.prevent="closeNodesDialog"
  >
    <header class="env-import-header">
      <div>
        <h2 id="import-nodes-title">选择导入节点</h2>
        <p id="import-nodes-environment">{{ nodesEnvironment }}</p>
      </div>
      <NButton attr-type="button" @click="closeNodesDialog">关闭</NButton>
    </header>
    <div id="import-nodes-list" class="env-import-body">
      <div v-if="nodesLoading" class="import-nodes-state">加载节点…</div>
      <div v-else-if="nodesError" class="import-nodes-state">{{ nodesError }}</div>
      <template v-else-if="nodes.length">
        <label class="env-import-node-select-all">
          <input
            id="import-node-all"
            type="checkbox"
            :checked="nodeSelectAllState.checked"
            :indeterminate="nodeSelectAllState.indeterminate"
            @change="toggleAllNodes(($event.target as HTMLInputElement).checked)"
          />
          全选节点
        </label>
        <div class="env-import-node-scroll">
          <NDataTable
            :columns="nodeColumns"
            :data="nodes"
            :row-key="nodeRowKey"
            :pagination="false"
            size="small"
          >
            <template #empty>暂无节点</template>
          </NDataTable>
        </div>
      </template>
      <div v-else class="import-nodes-state">暂无节点</div>
    </div>
    <footer class="env-import-footer">
      <span id="import-nodes-selection-count" aria-live="polite">
        {{ nodeSelectionCountText }}
      </span>
      <div class="import-footer-actions">
        <NButton attr-type="button" @click="closeNodesDialog">取消</NButton>
        <NButton
          id="import-save-nodes"
          attr-type="button"
          type="primary"
          :disabled="nodeSaveDisabled"
          @click="saveImportNodes"
        >
          确认节点
        </NButton>
      </div>
    </footer>
  </dialog>
</template>

<style scoped>
.env-import-dialog {
  --import-fs-12: 12px;
}

.env-import-filters > label :deep(.n-input),
.env-import-filters > label :deep(.n-select) {
  width: 180px;
}

.import-footer-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-inline-start: auto;
}

.env-import-node-scroll {
  max-height: min(360px, 42dvh);
  overflow: auto;
}

.import-nodes-state {
  padding: 18px 0;
  text-align: center;
  color: var(--t2);
  font-size: var(--import-fs-12);
}

.env-import-node-select-all {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
  color: var(--t2);
  font-size: var(--import-fs-12);
}
</style>

<style>
#import-modal :is(.n-input, .n-input-number, .n-base-selection),
#import-nodes-dialog :is(.n-input, .n-input-number, .n-base-selection) {
  --n-border: 1px solid var(--input-border);
  --n-border-hover: 1px solid var(--input-border-hover);
  --n-border-focus: 1px solid var(--primary);
  --n-border-active: 1px solid var(--primary);
  --n-border-disabled: 1px solid var(--input-border);
}

:root:not([data-theme='light']) #import-modal :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) #import-nodes-dialog :is(.n-input, .n-input-number, .n-base-selection) {
  --n-color: var(--surface-2);
  --n-color-hover: var(--surface-2);
  --n-color-focus: var(--surface-2);
}
</style>
