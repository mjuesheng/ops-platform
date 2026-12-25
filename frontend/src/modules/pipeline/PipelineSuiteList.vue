<script setup lang="ts">
/**
 * 「按流水线」列表（迁移自旧 Web_UI/pages/test-suite.js 的套件列表）。
 *
 * 数据：GET /api/pipelines 分页拉全量（每页 200，命中不足一页即停），缓存在组件内，
 * 并同步 window.testSuiteSuiteAllData 供旧桥接与「批量改环境 / 全部流水线」作用域使用。
 * 职责：筛选栏（场景/状态/环境 IP/关键词）、列设置（localStorage 键 test-suite-columns）、
 * 客户端分页（每页 20）、批量模式（原生复选框 .batch-row-cb）、批量操作面板与批量改环境入口。
 * 约定：
 *  - 批量改环境弹窗由 PipelineManagement.vue 的 #detail-modal 承载（pipelineModals.ts），
 *    body 为 buildBatchEnvHtml 的 HTML 片段，提交/取消按钮通过 document 点击委托处理；
 *  - 批量操作面板（BatchEditModal.vue）提交成功后关闭面板、退出批量并强制重载列表；
 *  - defineExpose 暴露 load/reload/applyEnvFilter/exitBatchMode/closeBatchEditModal/isBatchMode 供父级调用。
 */
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import {
  NAlert,
  NButton,
  NCheckbox,
  NDataTable,
  NInput,
  NPopover,
  NSelect,
  type DataTableColumns,
} from 'naive-ui';
import {
  batchEditPipelines,
  getPipelineById,
  getPipelines,
  getTestScenes,
  type TestSceneRow,
} from '../../api/pipeline';
import { closePipelineDetailModal, openPipelineDetailModal } from './pipelineModals';
import BatchEditModal from './BatchEditModal.vue';
import {
  DEFAULT_SUITE_COLUMNS,
  SUITE_BATCH_LIMIT,
  SUITE_COLUMNS_STORAGE_KEY,
  SUITE_COLUMN_DEFS,
  SUITE_PAGE_SIZE,
  asRecord,
  batchEnvActionLabel,
  buildBatchEnvHtml,
  buildSuiteDetailHtml,
  crhPipelineUrl,
  errorMessage,
  expandSuiteFields,
  filterSuiteRows,
  formatDate,
  getStatusClass,
  mergeSuiteDetail,
  mergeTimedTasksForDisplay,
  normalizeVisibleColumns,
  paginateSuiteRows,
  parseBatchEnvIps,
  parseEditOutcome,
  parseIpList,
  type BatchEnvMode,
  type SuiteRow,
} from './pipelineSuiteModel';
import { getTypeName } from './sceneWorkspaceModel';

interface SuiteListExpose {
  load: (force?: boolean) => Promise<void>;
  reload: (page?: number, force?: boolean) => Promise<void>;
  applyEnvFilter: (envIp: string) => void;
  exitBatchMode: () => void;
  closeBatchEditModal: () => void;
  isBatchMode: () => boolean;
}

const allRows = shallowRef<SuiteRow[]>([]);
const scenes = shallowRef<TestSceneRow[]>([]);
const loading = ref(false);
const loaded = ref(false);
const loadError = ref('');
const sceneId = ref('');
const statusFilter = ref('');
const envIpFilter = ref('');
const keyword = ref('');
const currentPage = ref(1);
const visibleColumnKeys = ref<string[]>(readInitialColumns());
const batchMode = ref(false);
const selectedIds = ref<Array<number | string>>([]);
const batchModalOpen = ref(false);

let pendingLoad: Promise<void> | null = null;
let requestSeq = 0;
let detailSeq = 0;
let batchEnvSubmitting = false;
let disposed = false;

const statusSelectOptions = [
  { label: '全部状态', value: '' },
  { label: '执行中', value: '执行中' },
  { label: '已完成', value: '已完成' },
  { label: '待执行', value: '待执行' },
  { label: '失败', value: '失败' },
  { label: '中断', value: '中断' },
];

const sceneSelectOptions = computed(() => [
  { label: '全部场景', value: '' },
  ...scenes.value.map((scene) => ({
    label: String(scene.name ?? `场景 ${scene.id}`),
    value: String(scene.id),
  })),
]);

const filteredRows = computed(() =>
  filterSuiteRows(
    allRows.value,
    {
      sceneId: sceneId.value,
      status: statusFilter.value,
      keyword: keyword.value,
      envIp: envIpFilter.value,
    },
    scenes.value,
  ),
);

const pageSlice = computed(() =>
  paginateSuiteRows(filteredRows.value, currentPage.value, SUITE_PAGE_SIZE),
);
const pageRows = computed(() => pageSlice.value.items);
const totalPages = computed(() => pageSlice.value.totalPages);

watch(totalPages, (pages) => {
  if (currentPage.value > pages) currentPage.value = pages;
});

const tableColumns = computed<DataTableColumns<SuiteRow>>(() => {
  const columns: DataTableColumns<SuiteRow> = [];
  if (batchMode.value) {
    columns.push({
      key: '__select__',
      title: '选择',
      width: 56,
      align: 'center',
      render: (row: SuiteRow) =>
        h('input', {
          type: 'checkbox',
          class: 'batch-row-cb',
          value: rowKey(row),
          'aria-label': `选择 ${row.name || rowKey(row)}`,
          checked: isRowSelected(row),
          onChange: (event: Event) => {
            const target = event.target as HTMLInputElement | null;
            toggleRowSelection(row, target ? target.checked : false);
          },
        }),
    });
  }
  columns.push({
    type: 'expand',
    width: 36,
    renderExpand: (row: SuiteRow) => renderExpand(row),
  });
  for (const key of visibleColumnKeys.value) {
    const def = SUITE_COLUMN_DEFS.find((item) => item.key === key);
    if (!def) continue;
    columns.push({
      key: def.key,
      title: def.label,
      width: def.width,
      align: def.align,
      render: (row: SuiteRow) => renderCell(row, def.key),
    });
  }
  return columns;
});

function readInitialColumns(): string[] {
  try {
    const raw = window.localStorage.getItem(SUITE_COLUMNS_STORAGE_KEY);
    if (raw) return normalizeVisibleColumns(JSON.parse(raw) as unknown);
  } catch {
    return [...DEFAULT_SUITE_COLUMNS];
  }
  return [...DEFAULT_SUITE_COLUMNS];
}

function saveVisibleColumns(): void {
  try {
    window.localStorage.setItem(SUITE_COLUMNS_STORAGE_KEY, JSON.stringify(visibleColumnKeys.value));
  } catch {
    return;
  }
}

function toast(message: string, type: 'error' | 'warn' | 'success' | 'info' = 'info'): void {
  window.showToast?.(message, type);
}

function rowKey(row: SuiteRow): string {
  return String(row.id ?? row.pipeline_id ?? '');
}

function rowIdValue(row: SuiteRow): number | string {
  return row.id ?? row.pipeline_id ?? rowKey(row);
}

function isRowSelected(row: SuiteRow): boolean {
  const key = rowKey(row);
  return selectedIds.value.some((id) => String(id) === key);
}

function toggleRowSelection(row: SuiteRow, checked: boolean): void {
  const value = rowIdValue(row);
  if (checked) {
    if (!isRowSelected(row)) selectedIds.value = [...selectedIds.value, value];
  } else {
    selectedIds.value = selectedIds.value.filter((id) => String(id) !== String(value));
  }
}

const EXPAND_GROUPS: Array<{ title: string; labels: string[] }> = [
  {
    title: '基本信息',
    labels: ['流水线ID', '流水线编号', '路径', '特性', '流水線类型', '责任人', '状态', '进度', '描述'],
  },
  {
    title: '仓库与分支',
    labels: ['ecloud分支', 'testclaw分支', '产品仓库分支', '产品仓库地址', '测试框架', 'epoch分支'],
  },
  {
    title: '运行配置',
    labels: ['并发数', 'xdist', '运行集合', '用例目录', 'CPU类型', 'TL级别', '环境'],
  },
];

function renderExpand(row: SuiteRow) {
  const fields = expandSuiteFields(row);
  const byLabel = new Map(fields.map((field) => [field.label, field]));
  const groups = EXPAND_GROUPS.map((group) => ({
    title: group.title,
    fields: group.labels
      .map((label) => byLabel.get(label))
      .filter((field): field is { label: string; value: string } => Boolean(field)),
  })).filter((group) => group.fields.length > 0);
  const usedLabels = new Set(groups.flatMap((group) => group.fields.map((field) => field.label)));
  const rest = fields.filter((field) => !usedLabels.has(field.label));
  if (rest.length > 0) groups.push({ title: '其他', fields: rest });
  return h(
    'div',
    { class: 'suite-expand' },
    groups.map((group) =>
      h('section', { class: 'suite-expand-group', key: group.title }, [
        h('div', { class: 'suite-expand-group-title' }, group.title),
        h(
          'div',
          { class: 'suite-expand-grid' },
          group.fields.map((field) =>
            h(
              'div',
              {
                class: ['suite-expand-item', { 'suite-expand-item--full': field.label === '描述' }],
                key: field.label,
              },
              [
                h('span', { class: 'suite-expand-label' }, field.label),
                h('span', { class: 'suite-expand-value', title: field.value }, field.value),
              ],
            ),
          ),
        ),
      ]),
    ),
  );
}

function renderCell(row: SuiteRow, key: string) {
  switch (key) {
    case 'name': {
      const displayName = row.name || row.pipeline_name || '-';
      return h('span', { class: 'suite-name-text', title: String(displayName) }, String(displayName));
    }
    case 'version':
      return h('span', {}, row.version ? String(row.version) : '-');
    case 'suite_type':
      return h('span', { class: `type-${row.suite_type ?? ''}` }, getTypeName(row.suite_type));
    case 'status': {
      const status = row.status ? String(row.status) : '-';
      return h('span', { class: `st ${getStatusClass(row.status)}` }, status);
    }
    case 'is_active':
      return h('span', {}, row.is_active ? '启用' : '禁用');
    case 'tester':
      return h('span', {}, row.tester ? String(row.tester) : '-');
    case 'env_version': {
      const ips = parseIpList(row.env_version);
      if (ips.length === 0) return h('span', { class: 'suite-muted' }, '-');
      return h(
        'div',
        { class: 'suite-env-tags' },
        ips.map((ip) => h('span', { class: 'env-tag', key: ip }, ip)),
      );
    }
    case 'timed_tasks': {
      const merged = mergeTimedTasksForDisplay(row.timed_tasks);
      if (merged.length === 0) return h('span', { class: 'suite-muted' }, '-');
      return h(
        'div',
        { class: 'suite-timed-badges' },
        merged.map((item, index) =>
          h(
            'span',
            { class: 'suite-timed-badge', key: `${item.text}-${index}` },
            item.envIp ? `${item.text}(${item.envIp})` : item.text,
          ),
        ),
      );
    }
    case 'last_execution_time':
      return h('span', {}, formatDate(row.last_execution_time));
    case 'progress': {
      const progress = Number(row.progress || 0);
      return h('span', {}, `${Number.isFinite(progress) ? progress : 0}%`);
    }
    case 'issue_count': {
      const rawCount = Number(row.issue_count || 0);
      const count = Number.isFinite(rawCount) ? rawCount : 0;
      return h(
        'span',
        {
          class: 'suite-issue-count',
          style: { color: count > 0 ? 'var(--r)' : 'var(--g)', cursor: 'pointer' },
          onClick: () => viewFailures(row),
        },
        String(count),
      );
    }
    case 'config_cpu_type':
      return h('span', {}, row.config_cpu_type || row.cpu_type || '-');
    case 'config_tlx_tag':
      return h('span', {}, row.config_tlx_tag || row.tlx_tag || '-');
    case 'actions':
      return h('div', { class: 'suite-row-actions' }, renderActionButtons(row));
    default: {
      const value = row[key];
      return h('span', {}, value === null || value === undefined || value === '' ? '-' : String(value));
    }
  }
}

function renderActionButtons(row: SuiteRow) {
  const buttons = [
    h(
      NButton,
      { size: 'tiny', secondary: true, onClick: () => void showSuiteDetail(row) },
      { default: () => '详情' },
    ),
    h(NButton, { size: 'tiny', secondary: true, onClick: () => viewFailures(row) }, { default: () => '失败分析' }),
  ];
  if (crhPipelineUrl(row)) {
    buttons.push(
      h(NButton, { size: 'tiny', secondary: true, onClick: () => openCrh(row) }, { default: () => '查看' }),
    );
  }
  return buttons;
}

async function loadScenes(): Promise<void> {
  try {
    const result = await getTestScenes();
    if (disposed) return;
    scenes.value = Array.isArray(result.data) ? (result.data as TestSceneRow[]) : [];
  } catch {
    if (!disposed) scenes.value = [];
  }
}

async function fetchAllRows(seq: number): Promise<void> {
  try {
    const rows: SuiteRow[] = [];
    for (let page = 1; ; page++) {
      const result = await getPipelines({ page, limit: SUITE_BATCH_LIMIT });
      if (disposed || seq !== requestSeq) return;
      if (typeof result.error === 'string' && result.error) throw new Error(result.error);
      const batch = Array.isArray(result.data) ? (result.data as SuiteRow[]) : [];
      rows.push(...batch);
      if (batch.length < SUITE_BATCH_LIMIT) break;
    }
    if (disposed || seq !== requestSeq) return;
    allRows.value = rows;
    window.testSuiteSuiteAllData = rows;
    if (selectedIds.value.length > 0) {
      const alive = new Set(rows.map((row) => rowKey(row)));
      selectedIds.value = selectedIds.value.filter((id) => alive.has(String(id)));
    }
    loaded.value = true;
    loadError.value = '';
  } catch (error) {
    if (disposed || seq !== requestSeq) return;
    loadError.value = `加载失败: ${errorMessage(error)}`;
    loaded.value = false;
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

function load(force = false): Promise<void> {
  if (!force && loaded.value) return Promise.resolve();
  if (!force && pendingLoad) return pendingLoad;
  const seq = ++requestSeq;
  loading.value = true;
  const run = fetchAllRows(seq);
  pendingLoad = run;
  void run.then(() => {
    if (pendingLoad === run) pendingLoad = null;
  });
  return run;
}

function reload(page = 1, force = false): Promise<void> {
  currentPage.value = Math.max(1, Math.floor(page) || 1);
  return load(force);
}

function applyEnvFilter(envIp: string): void {
  if (!envIp) return;
  envIpFilter.value = envIp;
  currentPage.value = 1;
  if (!loaded.value) void load();
}

function retryLoad(): void {
  void load(true);
}

function refreshList(): void {
  void reload(currentPage.value, true);
}

function onSceneChange(value: string | null): void {
  sceneId.value = value ?? '';
  currentPage.value = 1;
}

function onStatusChange(value: string | null): void {
  statusFilter.value = value ?? '';
  currentPage.value = 1;
}

function onEnvIpChange(value: string): void {
  envIpFilter.value = value;
  currentPage.value = 1;
}

function onKeywordChange(value: string): void {
  keyword.value = value;
  currentPage.value = 1;
}

function resetFilters(): void {
  sceneId.value = '';
  statusFilter.value = '';
  envIpFilter.value = '';
  keyword.value = '';
  currentPage.value = 1;
}

function goPage(page: number): void {
  currentPage.value = Math.min(Math.max(1, Math.floor(page) || 1), totalPages.value);
}

function toggleColumn(key: string, checked: boolean): void {
  if (checked) {
    if (!visibleColumnKeys.value.includes(key)) {
      // 按列定义顺序排列
      const merged = new Set([...visibleColumnKeys.value, key]);
      visibleColumnKeys.value = SUITE_COLUMN_DEFS.map((def) => def.key).filter((item) => merged.has(item));
    }
  } else if (visibleColumnKeys.value.length > 1) {
    visibleColumnKeys.value = visibleColumnKeys.value.filter((item) => item !== key);
  }
  saveVisibleColumns();
}

function enterBatchMode(): void {
  batchMode.value = true;
  selectedIds.value = [];
}

function exitBatchMode(): void {
  batchMode.value = false;
  selectedIds.value = [];
  batchModalOpen.value = false;
}

function isBatchMode(): boolean {
  return batchMode.value;
}

function clearSelection(): void {
  selectedIds.value = [];
}

function selectAllOnPage(): void {
  const existing = new Set(selectedIds.value.map((id) => String(id)));
  const additions: Array<number | string> = [];
  for (const row of pageRows.value) {
    if (!existing.has(rowKey(row))) {
      existing.add(rowKey(row));
      additions.push(rowIdValue(row));
    }
  }
  if (additions.length > 0) selectedIds.value = [...selectedIds.value, ...additions];
}

function openBatchEditModal(): void {
  if (selectedIds.value.length === 0) {
    toast('请先选择至少一条流水线', 'error');
    return;
  }
  batchModalOpen.value = true;
}

function closeBatchEditModal(): void {
  batchModalOpen.value = false;
}

function openBatchEnvModal(): void {
  openPipelineDetailModal(
    '批量改环境',
    buildBatchEnvHtml({
      selectedCount: batchMode.value ? selectedIds.value.length : 0,
      totalCount: allRows.value.length,
    }),
  );
}

function onBatchEnvFromModal(): void {
  batchModalOpen.value = false;
  openBatchEnvModal();
}

function onBatchActionDone(): void {
  closeBatchEditModal();
  exitBatchMode();
  void reload(1, true);
}

async function runBatchEnvAction(): Promise<void> {
  const actionEl = document.getElementById('batch-env-action') as HTMLSelectElement | null;
  const ipsEl = document.getElementById('batch-env-ips') as HTMLTextAreaElement | null;
  const scopeEl = document.querySelector('input[name="batch-env-scope"]:checked') as HTMLInputElement | null;
  const modeValue = actionEl?.value ?? 'add';
  const mode: BatchEnvMode =
    modeValue === 'add' || modeValue === 'remove' || modeValue === 'overwrite' ? modeValue : 'add';
  const ips = parseBatchEnvIps(ipsEl?.value ?? '');
  if (mode !== 'overwrite' && ips.length === 0) {
    toast('请输入有效的环境 IP', 'error');
    return;
  }
  if (
    mode === 'overwrite' &&
    ips.length === 0 &&
    !window.confirm('确认要清空所选流水线的环境列表？此操作不可撤销。')
  ) {
    return;
  }
  const label = batchEnvActionLabel(mode);
  const scope = scopeEl?.value === 'all' ? 'all' : 'selected';
  const pipelineIds =
    scope === 'all'
      ? allRows.value.map((row) => rowIdValue(row))
      : [...selectedIds.value];
  if (pipelineIds.length === 0) {
    toast('没有可操作的流水线', 'error');
    return;
  }
  if (
    pipelineIds.length > 50 &&
    !window.confirm(`将对 ${pipelineIds.length} 条流水线执行「${label}环境」，确认继续？`)
  ) {
    return;
  }
  try {
    const result = await batchEditPipelines({
      pipeline_ids: pipelineIds,
      action: `${mode}_env`,
      values: ips,
    });
    if (typeof result.error === 'string' && result.error) {
      toast(`操作失败: ${result.error}`, 'error');
      return;
    }
    const outcome = parseEditOutcome(result);
    toast(
      `${label}环境: 成功 ${outcome.succ} 条，失败 ${outcome.fail} 条`,
      outcome.fail > 0 ? 'warn' : 'success',
    );
    closePipelineDetailModal();
    if (batchMode.value) exitBatchMode();
    void reload(1, true);
  } catch (error) {
    toast(`操作异常: ${errorMessage(error)}`, 'error');
  }
}

async function executeBatchEnvAction(): Promise<void> {
  if (batchEnvSubmitting) return;
  batchEnvSubmitting = true;
  try {
    await runBatchEnvAction();
  } finally {
    batchEnvSubmitting = false;
  }
}

function onDocumentClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (target.closest('[data-batch-env-cancel]')) {
    closePipelineDetailModal();
    return;
  }
  if (target.closest('[data-batch-env-submit]')) void executeBatchEnvAction();
}

async function showSuiteDetail(row: SuiteRow): Promise<void> {
  const seq = ++detailSeq;
  let fetched: unknown = null;
  if (row.id !== undefined && row.id !== null && row.id !== '') {
    try {
      const result = await getPipelineById(row.id);
      if (disposed || seq !== detailSeq) return;
      const record = asRecord(result);
      fetched = record.data !== undefined && record.data !== null ? record.data : result;
    } catch {
      if (disposed || seq !== detailSeq) return;
      fetched = null;
    }
  }
  if (disposed || seq !== detailSeq) return;
  const merged = mergeSuiteDetail({ ...row }, fetched);
  openPipelineDetailModal(merged.name || merged.pipeline_name || '测试套详情', buildSuiteDetailHtml(merged));
}

function viewFailures(row: SuiteRow): void {
  const pipelineId = row.pipeline_id;
  if (pipelineId === undefined || pipelineId === null || pipelineId === '') {
    toast('缺少流水线ID', 'error');
    return;
  }
  window.ConsoleRouter?.go('pipeline-detail', { pipeline_id: String(pipelineId) });
}

function openCrh(row: SuiteRow): void {
  const url = crhPipelineUrl(row);
  if (!url) return;
  window.open(url, '_blank', 'noopener,noreferrer');
}

defineExpose<SuiteListExpose>({
  load,
  reload,
  applyEnvFilter,
  exitBatchMode,
  closeBatchEditModal,
  isBatchMode,
});

onMounted(() => {
  document.addEventListener('click', onDocumentClick);
  void loadScenes();
  void load();
});

onBeforeUnmount(() => {
  disposed = true;
  requestSeq += 1;
  detailSeq += 1;
  pendingLoad = null;
  document.removeEventListener('click', onDocumentClick);
  if (window.testSuiteSuiteAllData === allRows.value) window.testSuiteSuiteAllData = [];
});
</script>

<template>
  <div class="suite-list-panel">
    <div id="ts-suite-table-container" class="suite-table-container">
      <div class="suite-toolbar">
        <div class="suite-filters">
          <NSelect
            :value="sceneId"
            :options="sceneSelectOptions"
            class="suite-filter-select"
            aria-label="场景筛选"
            @update:value="onSceneChange"
          />
          <NSelect
            :value="statusFilter"
            :options="statusSelectOptions"
            class="suite-filter-select"
            aria-label="状态筛选"
            @update:value="onStatusChange"
          />
          <NInput
            :value="envIpFilter"
            class="suite-filter-input"
            placeholder="环境 IP 过滤"
            aria-label="环境过滤"
            clearable
            @update:value="onEnvIpChange"
          />
          <NInput
            :value="keyword"
            class="suite-filter-input"
            placeholder="搜索流水线名称/ID/责任人"
            aria-label="关键词搜索"
            clearable
            @update:value="onKeywordChange"
          />
          <NButton secondary @click="resetFilters">重置筛选</NButton>
        </div>
        <div class="suite-toolbar-actions">
          <NButton secondary :disabled="loading" @click="refreshList">刷新列表</NButton>
          <NPopover trigger="click" placement="bottom-end">
            <template #trigger>
              <NButton secondary>列设置</NButton>
            </template>
            <div class="suite-column-settings">
              <div class="suite-column-settings-title">显示列</div>
              <div class="suite-column-settings-list">
                <NCheckbox
                  v-for="def in SUITE_COLUMN_DEFS"
                  :key="def.key"
                  :checked="visibleColumnKeys.includes(def.key)"
                  @update:checked="(checked: boolean) => toggleColumn(def.key, checked)"
                >
                  {{ def.label }}
                </NCheckbox>
              </div>
            </div>
          </NPopover>
        </div>
      </div>

      <div v-if="!batchMode" class="suite-batch-entry">
        <NButton secondary @click="enterBatchMode">批量编辑</NButton>
        <NButton secondary @click="openBatchEnvModal">批量改环境</NButton>
      </div>
      <div v-else class="suite-batch-bar">
        <span id="batch-selected-count" class="suite-batch-count">已选 {{ selectedIds.length }} 条</span>
        <NButton size="small" secondary @click="selectAllOnPage">全选本页</NButton>
        <NButton size="small" secondary :disabled="selectedIds.length === 0" @click="clearSelection">
          清空已选
        </NButton>
        <div class="suite-batch-actions">
          <NButton type="primary" @click="openBatchEditModal">批量操作</NButton>
          <NButton secondary @click="openBatchEnvModal">批量改环境</NButton>
          <NButton secondary @click="exitBatchMode">退出批量</NButton>
        </div>
      </div>

      <NAlert v-if="loadError" type="error" class="suite-error" :title="loadError">
        <div class="suite-error-actions">
          <NButton size="small" secondary @click="retryLoad">重试</NButton>
        </div>
      </NAlert>

      <div v-if="loading" class="suite-loading">加载中...</div>
      <template v-else>
        <NDataTable
          v-if="allRows.length > 0 && pageRows.length > 0"
          class="suite-table"
          :columns="tableColumns"
          :data="pageRows"
          :row-key="rowKey"
          :pagination="false"
          size="small"
        />
        <div v-else-if="allRows.length === 0" class="suite-empty">
          {{ loadError ? '加载失败，请重试' : '暂无流水线数据' }}
        </div>
        <div v-else class="suite-empty">没有符合条件的流水线</div>
      </template>

      <div v-if="allRows.length > 0 && pageRows.length > 0" class="suite-pagination">
        <span class="suite-page-info">
          第 {{ pageSlice.page }} / {{ totalPages }} 页 · 共 {{ filteredRows.length }} 条
        </span>
        <NButton size="small" secondary :disabled="pageSlice.page <= 1" @click="goPage(pageSlice.page - 1)">
          上一页
        </NButton>
        <NButton
          size="small"
          secondary
          :disabled="pageSlice.page >= totalPages"
          @click="goPage(pageSlice.page + 1)"
        >
          下一页
        </NButton>
      </div>
    </div>

    <BatchEditModal
      v-model:show="batchModalOpen"
      :selected-ids="selectedIds"
      :rows="allRows"
      @done="onBatchActionDone"
      @batch-env="onBatchEnvFromModal"
    />
  </div>
</template>

<style scoped>
.suite-list-panel {
  --ps-fs-12: 12px;
  --ps-fs-13: 13px;
  --ps-fs-14: 14px;
  --ps-fw-600: 600;
  --ps-radius-6: 6px;
  --ps-radius-12: 12px;
  --ps-gap-4: 4px;
  --ps-gap-6: 6px;
  --ps-gap-8: 8px;
  --ps-gap-12: 12px;
  display: flex;
  flex-direction: column;
  gap: var(--ps-gap-12);
  min-width: 0;
}

.suite-table-container {
  display: flex;
  flex-direction: column;
  gap: var(--ps-gap-8);
  min-width: 0;
}

.suite-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--ps-gap-8);
}

.suite-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ps-gap-8);
}

.suite-filter-select {
  width: 160px;
}

.suite-filter-input {
  width: 200px;
}

.suite-toolbar-actions {
  display: flex;
  align-items: center;
  gap: var(--ps-gap-8);
}

.suite-column-settings {
  display: flex;
  flex-direction: column;
  gap: var(--ps-gap-8);
  min-width: 180px;
  max-height: 320px;
  overflow: auto;
}

.suite-column-settings-title {
  font-size: var(--ps-fs-12);
  color: var(--t2);
}

.suite-column-settings-list {
  display: flex;
  flex-direction: column;
  gap: var(--ps-gap-4);
}

.suite-batch-entry {
  display: flex;
  align-items: center;
  gap: var(--ps-gap-8);
}

.suite-batch-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ps-gap-8);
  padding: var(--ps-gap-8) var(--ps-gap-12);
  border: 1px solid color-mix(in srgb, var(--c) 35%, transparent);
  border-radius: var(--ps-radius-6);
  background: color-mix(in srgb, var(--c) 8%, transparent);
}

.suite-batch-count {
  font-size: var(--ps-fs-13);
  font-weight: var(--ps-fw-600);
  color: var(--t);
}

.suite-batch-actions {
  display: flex;
  align-items: center;
  gap: var(--ps-gap-8);
  margin-left: auto;
}

.suite-loading,
.suite-empty {
  padding: var(--ps-gap-12) 0;
  font-size: var(--ps-fs-13);
  color: var(--t2);
  text-align: center;
}

.suite-error-actions {
  display: flex;
  justify-content: flex-end;
}

.suite-pagination {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--ps-gap-8);
}

.suite-page-info {
  font-size: var(--ps-fs-12);
  color: var(--t2);
}

.suite-name-text {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--c);
}

.suite-muted {
  font-size: var(--ps-fs-12);
  color: var(--t2);
}

.suite-env-tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ps-gap-4);
  max-width: 180px;
}

.suite-timed-badges {
  display: flex;
  flex-direction: column;
  gap: var(--ps-gap-4);
  max-width: 340px;
}

.suite-timed-badge {
  display: inline-block;
  max-width: 100%;
  padding: 2px 8px;
  overflow: hidden;
  border-radius: var(--ps-radius-12);
  background: color-mix(in srgb, var(--c) 15%, transparent);
  color: var(--c);
  font-size: var(--ps-fs-12);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.suite-issue-count {
  display: inline-block;
  min-width: 20px;
  font-weight: var(--ps-fw-600);
}

.suite-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--ps-gap-4);
}

:deep(.suite-expand) {
  display: flex;
  flex-direction: column;
  gap: var(--ps-gap-12);
  padding: var(--ps-gap-12);
}

:deep(.suite-expand-group) {
  display: flex;
  flex-direction: column;
  gap: var(--ps-gap-8);
  padding: var(--ps-gap-8) var(--ps-gap-12);
  border: 1px solid var(--border);
  border-radius: var(--ps-radius-6);
  background: var(--surface-2);
}

:deep(.suite-expand-group-title) {
  padding-bottom: var(--ps-gap-4);
  border-bottom: 1px solid var(--border);
  font-size: var(--ps-fs-12);
  font-weight: var(--ps-fw-600);
  color: var(--c);
}

:deep(.suite-expand-grid) {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--ps-gap-6) var(--ps-gap-12);
}

:deep(.suite-expand-item) {
  display: flex;
  gap: var(--ps-gap-8);
  min-width: 0;
  font-size: var(--ps-fs-12);
  line-height: 1.6;
}

:deep(.suite-expand-item--full) {
  grid-column: 1 / -1;
}

:deep(.suite-expand-label) {
  flex: 0 0 96px;
  color: var(--t2);
}

:deep(.suite-expand-value) {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--t);
  word-break: break-all;
}
</style>
