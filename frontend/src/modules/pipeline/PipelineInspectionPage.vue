<script setup lang="ts">
/**
 * 流水线巡检页（迁移自旧 Web_UI/pages/pipeline-inspection.js）。
 * 数据来源：GET /api/ops/inspections/:id、.../pipeline-failures、.../ai-analysis；
 * 操作：巡检信息与失败用例表格（搜索/列筛选/排序/分页/列设置）、AI 分析 tab（触发/进度轮询）。
 * 页面无 props/emits，入口经 window 事件 pipeline-inspection-activate/deactivate 与 defineExpose。
 */
import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { PropType, VNodeChild } from 'vue';
import type { DataTableColumn, DataTableColumns } from 'naive-ui';
import { NButton, NCheckbox, NCheckboxGroup, NDataTable, NInput, NPopover } from 'naive-ui';
import { ArrowLeft, RefreshCw } from 'lucide-vue-next';
import {
  analyzeInspectionFailures,
  getInspection,
  getInspectionAiAnalysis,
  getInspectionAnalyzeStatus,
  getInspectionPipelineFailures,
} from '../../api/pipeline';
import {
  PIPELINE_INSP_COLUMNS,
  PIPELINE_INSP_PAGE_SIZE,
  TEST_RESULT_FILTER_LABELS,
  applyVisibleColumnsChange,
  buildAiCardView,
  buildAiProgressView,
  buildDetailNavParams,
  buildFilterChips,
  buildInspectionInfoView,
  buildTriggerToast,
  columnFilterOptions,
  errorMessage,
  failureTypeTag,
  filterCount,
  filterInspectionRows,
  formatDateTime,
  getPipelineInspWindow,
  handleResultTag,
  isFailureRecordClassifiable,
  loadVisibleColumns,
  nextSortState,
  saveVisibleColumns,
  showPipelineInspToast,
  testResultBadge,
  truncateText,
  type ColumnFilterState,
  type InspectionInfoView,
  type InspectionTab,
  type PipelineInspectionRow,
} from './pipelineInspectionModel';

const PAGE_SIZE_OPTIONS = [20, 50, 100, 200];

function emptyInfo(): InspectionInfoView {
  return { id: '-', envText: '-', typeText: '-', timeText: '-', rangeText: '-' };
}

function normalizeAiRows(data: unknown): Record<string, unknown>[] {
  if (!Array.isArray(data)) return [];
  return data.map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>) : {}));
}

const SelectFilterMenu = defineComponent({
  name: 'PipelineInspectSelectFilterMenu',
  props: {
    options: {
      type: Array as PropType<Array<{ label: string; value: string }>>,
      default: () => [],
    },
    values: { type: Array as PropType<string[]>, default: () => [] },
  },
  emits: ['change'],
  setup(props, { emit }) {
    return () => {
      const selected = props.values;
      const allChecked = props.options.length > 0
        && props.options.every((option) => selected.includes(option.value));
      const indeterminate = !allChecked && selected.length > 0;
      return h('div', { class: 'pi-filter-menu' }, [
        h(
          NCheckbox,
          {
            checked: allChecked,
            indeterminate,
            'onUpdate:checked': (checked: boolean) => {
              emit('change', checked ? props.options.map((option) => option.value) : []);
            },
          },
          { default: () => '全部' },
        ),
        ...props.options.map((option) => h(
          NCheckbox,
          {
            key: option.value,
            class: 'pi-filter-option',
            checked: selected.includes(option.value),
            'onUpdate:checked': (checked: boolean) => {
              const next = checked
                ? Array.from(new Set([...selected, option.value]))
                : selected.filter((value) => value !== option.value);
              emit('change', next);
            },
          },
          { default: () => option.label },
        )),
      ]);
    };
  },
});

const TextFilterMenu = defineComponent({
  name: 'PipelineInspectTextFilterMenu',
  props: {
    value: { type: String, default: '' },
    placeholder: { type: String, default: '' },
  },
  emits: ['apply'],
  setup(props, { emit }) {
    const draft = ref(props.value);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clearTimer = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    watch(
      () => props.value,
      (value) => {
        draft.value = value;
        clearTimer();
      },
    );
    onBeforeUnmount(clearTimer);
    const applyNow = (): void => {
      clearTimer();
      emit('apply', draft.value);
    };
    const onInput = (value: string): void => {
      draft.value = value;
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        emit('apply', draft.value);
      }, 800);
    };
    return () => h(
      'div',
      {
        class: 'pi-filter-menu pi-text-menu',
        onKeydown: (event: KeyboardEvent) => {
          if (event.key === 'Enter' && !event.isComposing) applyNow();
        },
      },
      [
        h(NInput, {
          size: 'small',
          value: draft.value,
          placeholder: props.placeholder,
          'onUpdate:value': onInput,
        }),
      ],
    );
  },
});

let active = false;
let infoSeq = 0;
let failuresSeq = 0;
let aiSeq = 0;
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let aiPollTimer: ReturnType<typeof setInterval> | null = null;
let aiPollInFlight = false;
let rowKeySeq = 0;
const rowKeys = new WeakMap<object, string>();

function rowKeyOf(row: PipelineInspectionRow): string {
  let key = rowKeys.get(row);
  if (!key) {
    key = `pi-row-${++rowKeySeq}`;
    rowKeys.set(row, key);
  }
  return key;
}

const inspectionId = ref('');
const missingId = ref(false);
const info = shallowRef<InspectionInfoView>(emptyInfo());
const rows = shallowRef<PipelineInspectionRow[]>([]);
const failuresLoading = ref(false);
const failuresLoaded = ref(false);
const notFound = ref(false);
const failuresError = ref(false);
const tab = ref<InspectionTab>('failures');

const filterState = ref<ColumnFilterState>({});
const searchInput = ref('');
const appliedSearch = ref('');
const sortColumn = ref<string | null>('failure_count');
const sortDirection = ref<'asc' | 'desc' | null>('desc');
const page = ref(1);
const pageSize = ref(PIPELINE_INSP_PAGE_SIZE);
const countMode = ref<'total' | 'filtered'>('total');
const visibleColumns = ref<string[]>(loadVisibleColumns());
const columnSettingsOpen = ref(false);

const aiStarted = ref(false);
const aiLoading = ref(false);
const aiError = ref('');
const aiProgress = ref<Record<string, unknown> | null>(null);
const aiRows = shallowRef<Record<string, unknown>[]>([]);
const aiAnalyzing = ref(false);

const filteredRows = computed(() => filterInspectionRows(
  rows.value,
  appliedSearch.value,
  filterState.value,
  sortColumn.value,
  sortDirection.value,
));

const displayCount = computed(() => {
  if (missingId.value || notFound.value) return 0;
  return countMode.value === 'filtered' ? filteredRows.value.length : rows.value.length;
});

const chips = computed(() => buildFilterChips(filterState.value));
const clearFiltersLabel = computed(() => {
  const count = filterCount(filterState.value, appliedSearch.value);
  return count ? `清除筛选 (${count})` : '清除筛选';
});
const showClearFilters = computed(() => (
  filterCount(filterState.value, appliedSearch.value) > 0
  || !!sortColumn.value
  || page.value > 1
));

const tableScrollX = computed(() => {
  const visible = new Set(visibleColumns.value);
  return PIPELINE_INSP_COLUMNS
    .filter((column) => visible.has(column.key))
    .reduce((total, column) => total + column.width, 0);
});

const pagination = computed(() => ({
  page: page.value,
  pageSize: pageSize.value,
  showSizePicker: true,
  pageSizes: PAGE_SIZE_OPTIONS.map((value) => ({ label: `${value} 条/页`, value })),
  pageSlot: 5,
  prefix: (infoArg: { startIndex: number; endIndex: number; itemCount?: number }) => {
    const total = infoArg.itemCount ?? 0;
    if (!total) return '共 0 条';
    return `第 ${infoArg.startIndex + 1}–${infoArg.endIndex + 1} 条，共 ${total} 条`;
  },
  'onUpdate:page': (value: number) => {
    page.value = value;
  },
  'onUpdate:pageSize': (value: number) => {
    pageSize.value = value;
    page.value = 1;
  },
}));

const aiProgressView = computed(() => (
  aiProgress.value ? buildAiProgressView(aiProgress.value) : null
));

const aiCards = computed(() => aiRows.value.map((row, index) => ({
  key: `${String(row.signature || row.id || row.case_name || 'card')}-${index}`,
  view: buildAiCardView(row),
})));

function sortOrderOf(key: string): 'ascend' | 'descend' | false {
  if (sortColumn.value !== key || !sortDirection.value) return false;
  return sortDirection.value === 'desc' ? 'descend' : 'ascend';
}

function compareRows(key: string, a: PipelineInspectionRow, b: PipelineInspectionRow): number {
  const aVal = a[key] ?? '';
  const bVal = b[key] ?? '';
  if (typeof aVal === 'number' && typeof bVal === 'number') return aVal - bVal;
  return String(aVal).localeCompare(String(bVal), 'zh-CN', { numeric: true });
}

function selectOptionsFor(key: string): Array<{ label: string; value: string }> {
  return columnFilterOptions(key, rows.value).map((value) => ({
    value,
    label: key === 'test_result' ? TEST_RESULT_FILTER_LABELS[value] || value : value,
  }));
}

function selectValuesOf(key: string): string[] {
  const value = filterState.value[key];
  return Array.isArray(value) ? value : [];
}

function textValueOf(key: string): string {
  const value = filterState.value[key];
  return typeof value === 'string' ? value : '';
}

function renderCell(key: string, row: PipelineInspectionRow): VNodeChild {
  if (key === 'pipeline_name') {
    return h('span', String(row.pipeline_name || '-'));
  }
  if (key === 'case_name') {
    return h('span', String(row.real_case_name || row.case_name || '-'));
  }
  if (key === 'failure_reason') {
    const raw = row.failure_reason;
    return h('span', {
      class: 'pi-reason',
      title: raw ? String(raw) : '',
    }, truncateText(raw, 50));
  }
  if (key === 'failure_count') {
    return h('span', String(row.failure_count || 1));
  }
  if (key === 'last_occurrence') {
    return h('span', { class: 'pi-time' }, formatDateTime(row.last_occurrence));
  }
  if (key === 'failure_type') {
    const tag = failureTypeTag(row.failure_type);
    return h('span', { class: ['tag', tag.cls] }, tag.label);
  }
  if (key === 'test_result') {
    const badge = testResultBadge(row.test_result);
    return h('span', { class: ['status-badge', badge.cls] }, badge.label);
  }
  if (key === 'handle_result') {
    const tag = handleResultTag(row.handle_result || row.process_status);
    return h('span', { class: ['tag', tag.cls] }, tag.label);
  }
  if (key === 'actions') {
    const classifiable = isFailureRecordClassifiable(row);
    return h('div', { class: 'pi-actions-cell' }, [
      h(NButton, {
        size: 'tiny',
        onClick: () => openDetail(row),
      }, { default: () => '详情' }),
      h(NButton, {
        size: 'tiny',
        disabled: !classifiable,
        class: classifiable ? undefined : 'pi-action-disabled',
        title: classifiable ? undefined : '无失败分类记录，请到测试套-失败分析页面创建',
        onClick: () => openClassify(row),
      }, { default: () => '分类' }),
    ]);
  }
  return h('span', String(row[key] ?? '-'));
}

const tableColumns = computed<DataTableColumns<PipelineInspectionRow>>(() => {
  const visible = new Set(visibleColumns.value);
  const list: DataTableColumns<PipelineInspectionRow> = [];
  for (const def of PIPELINE_INSP_COLUMNS) {
    if (!visible.has(def.key)) continue;
    const column: DataTableColumn<PipelineInspectionRow> = {
      key: def.key,
      title: def.label,
      width: def.width,
      sorter: def.sortable ? (a: PipelineInspectionRow, b: PipelineInspectionRow) => compareRows(def.key, a, b) : undefined,
      sortOrder: def.sortable ? sortOrderOf(def.key) : undefined,
      render: (row: PipelineInspectionRow) => renderCell(def.key, row),
    };
    if (def.filterKind === 'select') {
      column.filter = true;
      column.filterMultiple = true;
      column.filterOptions = selectOptionsFor(def.key);
      column.filterOptionValues = selectValuesOf(def.key);
      column.renderFilterMenu = () => h(SelectFilterMenu, {
        options: selectOptionsFor(def.key),
        values: selectValuesOf(def.key),
        onChange: (values: string[]) => applySelectFilter(def.key, values),
      });
    } else if (def.filterKind === 'text') {
      column.filter = true;
      column.filterMultiple = false;
      column.filterOptionValue = textValueOf(def.key) || null;
      column.renderFilterMenu = () => h(TextFilterMenu, {
        value: textValueOf(def.key),
        placeholder: `筛选 ${def.label}...`,
        onApply: (value: string) => applyTextFilter(def.key, value),
      });
    }
    list.push(column);
  }
  return list;
});

function markFilteredCount(): void {
  countMode.value = 'filtered';
}

function applyTextFilter(key: string, value: string): void {
  const next: ColumnFilterState = { ...filterState.value };
  if (value) next[key] = value;
  else delete next[key];
  filterState.value = next;
  page.value = 1;
  markFilteredCount();
}

function applySelectFilter(key: string, values: string[]): void {
  const next: ColumnFilterState = { ...filterState.value };
  if (values.length) next[key] = values;
  else delete next[key];
  filterState.value = next;
  page.value = 1;
  markFilteredCount();
}

function removeFilterChip(key: string): void {
  const next: ColumnFilterState = { ...filterState.value };
  delete next[key];
  filterState.value = next;
  page.value = 1;
  markFilteredCount();
}

function clearSearchTimer(): void {
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
}

function applySearch(value: string): void {
  clearSearchTimer();
  appliedSearch.value = value;
  page.value = 1;
  markFilteredCount();
}

function onSearchInput(value: string): void {
  searchInput.value = value;
  clearSearchTimer();
  searchTimer = setTimeout(() => {
    searchTimer = null;
    appliedSearch.value = searchInput.value;
    page.value = 1;
    markFilteredCount();
  }, 800);
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.isComposing) {
    applySearch(searchInput.value);
  }
}

function clearAllFilters(): void {
  clearSearchTimer();
  searchInput.value = '';
  appliedSearch.value = '';
  filterState.value = {};
  sortColumn.value = null;
  sortDirection.value = null;
  page.value = 1;
  markFilteredCount();
}

function onSorterChange(sortState: unknown): void {
  const state = Array.isArray(sortState) ? sortState[0] : sortState;
  const key = state && typeof state === 'object' && 'columnKey' in state
    ? String((state as { columnKey?: unknown }).columnKey ?? '')
    : '';
  if (!key) {
    sortColumn.value = null;
    sortDirection.value = null;
  } else {
    const next = nextSortState(sortColumn.value, sortDirection.value, key);
    sortColumn.value = next.sortColumn;
    sortDirection.value = next.sortDirection;
  }
  page.value = 1;
  markFilteredCount();
}

function onVisibleColumnsChange(keys: Array<string | number>): void {
  const next = applyVisibleColumnsChange(keys);
  if (!next) {
    showPipelineInspToast('至少保留一列', 'info');
    visibleColumns.value = [...visibleColumns.value];
    return;
  }
  visibleColumns.value = next;
  saveVisibleColumns(next);
}

function onColumnSettingsShow(value: boolean): void {
  columnSettingsOpen.value = value;
}

function stopAiPolling(): void {
  if (aiPollTimer !== null) {
    clearInterval(aiPollTimer);
    aiPollTimer = null;
  }
}

async function checkAiRunning(id = inspectionId.value): Promise<Record<string, unknown>> {
  if (!id) return { running: false };
  try {
    const status = await getInspectionAnalyzeStatus(id);
    return (status && typeof status === 'object' ? status : {}) as Record<string, unknown>;
  } catch {
    // 状态查询失败按未运行处理，随后尝试拉取结果；结果失败会在界面展示
    return { running: false };
  }
}

async function loadInfo(): Promise<void> {
  const id = inspectionId.value;
  if (!id) return;
  const seq = ++infoSeq;
  try {
    const data = await getInspection(id);
    if (seq !== infoSeq || !active) return;
    info.value = buildInspectionInfoView(data as unknown as Record<string, unknown>);
  } catch (e) {
    if (seq !== infoSeq || !active) return;
    showPipelineInspToast(`加载巡检信息失败: ${errorMessage(e)}`, 'error');
  }
}

async function loadFailures(): Promise<void> {
  const id = inspectionId.value;
  if (!id) return;
  const seq = ++failuresSeq;
  failuresLoading.value = true;
  failuresLoaded.value = false;
  notFound.value = false;
  failuresError.value = false;
  try {
    const result = await getInspectionPipelineFailures(id);
    if (seq !== failuresSeq || !active) return;
    rows.value = Array.isArray(result.data) ? (result.data as PipelineInspectionRow[]) : [];
    failuresLoading.value = false;
    failuresLoaded.value = true;
    countMode.value = 'total';
    if (!result.inspection) {
      notFound.value = true;
    }
  } catch {
    if (seq !== failuresSeq || !active) return;
    failuresLoading.value = false;
    failuresLoaded.value = true;
    failuresError.value = true;
  }
}

function startAiPolling(): void {
  stopAiPolling();
  aiPollTimer = setInterval(async () => {
    if (aiPollInFlight) return;
    if (tab.value !== 'ai') {
      stopAiPolling();
      return;
    }
    aiPollInFlight = true;
    try {
      const pollId = inspectionId.value;
      const pollSeq = ++aiSeq;
      const status = await checkAiRunning(pollId);
      if (
        !active ||
        tab.value !== 'ai' ||
        inspectionId.value !== pollId ||
        aiSeq !== pollSeq
      ) {
        return;
      }
      if (status.running && status.progress && typeof status.progress === 'object') {
        aiProgress.value = status.progress as Record<string, unknown>;
        return;
      }
      stopAiPolling();
      aiAnalyzing.value = false;
      if (!pollId) {
        aiProgress.value = null;
        return;
      }
      try {
        const result = await getInspectionAiAnalysis(pollId);
        if (
          !active ||
          tab.value !== 'ai' ||
          inspectionId.value !== pollId ||
          aiSeq !== pollSeq
        ) {
          return;
        }
        aiRows.value = normalizeAiRows(result.data);
        aiProgress.value = null;
        aiError.value = '';
        showPipelineInspToast('AI 分析完成', 'success');
      } catch {
        if (
          !active ||
          tab.value !== 'ai' ||
          inspectionId.value !== pollId ||
          aiSeq !== pollSeq
        ) {
          return;
        }
        aiProgress.value = null;
        aiError.value = '结果拉取失败';
        showPipelineInspToast('AI 分析已完成，但结果拉取失败，请手动刷新', 'error');
      }
    } finally {
      aiPollInFlight = false;
    }
  }, 2000);
}

async function loadAiAnalysis(): Promise<void> {
  const id = inspectionId.value;
  if (!id) return;
  const seq = ++aiSeq;
  aiStarted.value = true;
  stopAiPolling();
  aiLoading.value = true;
  aiError.value = '';
  const status = await checkAiRunning(id);
  if (seq !== aiSeq || !active) return;
  if (status.running && status.progress && typeof status.progress === 'object') {
    aiAnalyzing.value = true;
    aiLoading.value = false;
    aiProgress.value = status.progress as Record<string, unknown>;
    startAiPolling();
    return;
  }
  aiAnalyzing.value = false;
  aiProgress.value = null;
  try {
    const result = await getInspectionAiAnalysis(id);
    if (seq !== aiSeq || !active) return;
    aiRows.value = normalizeAiRows(result.data);
    aiLoading.value = false;
  } catch {
    if (seq !== aiSeq || !active) return;
    aiLoading.value = false;
    aiError.value = '加载失败';
  }
}

async function triggerAiAnalysis(force: boolean): Promise<void> {
  const id = inspectionId.value;
  if (!id) return;
  if (aiAnalyzing.value) {
    showPipelineInspToast('当前正在分析中，请等待完成', 'info');
    return;
  }
  aiAnalyzing.value = true;
  try {
    const result = await analyzeInspectionFailures(id, force);
    if (!active) return;
    const payload = result as Record<string, unknown>;
    if (payload.already_running) {
      showPipelineInspToast('该巡检的分析正在后台运行，进入进度视图', 'info');
      aiLoading.value = false;
      aiError.value = '';
      aiProgress.value = payload.progress && typeof payload.progress === 'object'
        ? payload.progress as Record<string, unknown>
        : null;
      startAiPolling();
      return;
    }
    const toast = buildTriggerToast({
      analyzed: Number(payload.analyzed) || 0,
      skipped: Number(payload.skipped) || 0,
      failed: Number(payload.failed) || 0,
      total: Number(payload.total) || 0,
    });
    showPipelineInspToast(toast.message, toast.type);
    aiAnalyzing.value = false;
    await loadAiAnalysis();
  } catch (e) {
    if (!active) return;
    showPipelineInspToast(`AI 分析失败: ${errorMessage(e)}`, 'error');
    aiAnalyzing.value = false;
    await loadAiAnalysis();
  }
}

function switchTab(next: InspectionTab): void {
  tab.value = next;
  if (next === 'ai') {
    void loadAiAnalysis();
  } else {
    stopAiPolling();
  }
}

function back(): void {
  getPipelineInspWindow().switchPage?.('inspection-detail', { id: inspectionId.value });
}

function refresh(): void {
  if (!inspectionId.value) return;
  void loadInfo();
  void loadFailures();
  if (tab.value === 'ai') void loadAiAnalysis();
}

function openDetail(row: PipelineInspectionRow): void {
  const result = buildDetailNavParams(row);
  if (!result.ok) {
    showPipelineInspToast(result.error || '未找到对应的失败记录', 'error');
    return;
  }
  getPipelineInspWindow().switchPage?.('pipeline-detail', result.params);
}

function openClassify(row: PipelineInspectionRow): void {
  const win = getPipelineInspWindow();
  if (typeof win.openClassifyModal === 'function') {
    void win.openClassifyModal(
      String(row.id ?? ''),
      String(row.failure_type || '待确认'),
      String(row.process_status || '待确认'),
      row,
    );
  } else {
    showPipelineInspToast('分类函数未加载', 'info');
  }
}

function resetState(): void {
  infoSeq += 1;
  failuresSeq += 1;
  aiSeq += 1;
  clearSearchTimer();
  stopAiPolling();
  inspectionId.value = '';
  missingId.value = false;
  info.value = emptyInfo();
  rows.value = [];
  failuresLoading.value = false;
  failuresLoaded.value = false;
  notFound.value = false;
  failuresError.value = false;
  tab.value = 'failures';
  filterState.value = {};
  searchInput.value = '';
  appliedSearch.value = '';
  sortColumn.value = 'failure_count';
  sortDirection.value = 'desc';
  page.value = 1;
  pageSize.value = PIPELINE_INSP_PAGE_SIZE;
  countMode.value = 'total';
  visibleColumns.value = loadVisibleColumns();
  columnSettingsOpen.value = false;
  aiStarted.value = false;
  aiLoading.value = false;
  aiError.value = '';
  aiProgress.value = null;
  aiRows.value = [];
  aiAnalyzing.value = false;
}

function activate(): void {
  active = true;
  resetState();
  const params = getPipelineInspWindow().getPageParams?.('pipeline-inspection');
  const id = params && params.id ? String(params.id) : '';
  if (!id) {
    missingId.value = true;
    return;
  }
  inspectionId.value = id;
  void loadInfo();
  void loadFailures();
}

function deactivate(): void {
  active = false;
  resetState();
}

onMounted(() => {
  window.addEventListener('pipeline-inspection-activate', activate);
  window.addEventListener('pipeline-inspection-deactivate', deactivate);
  const pageEl = document.getElementById('page-pipeline-inspection');
  if (pageEl && !pageEl.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('pipeline-inspection-activate', activate);
  window.removeEventListener('pipeline-inspection-deactivate', deactivate);
  active = false;
  resetState();
});

defineExpose({ activate, deactivate, refresh });
</script>

<template>
  <article class="pipeline-inspection-page">
    <div class="header pi-header">
      <div>
        <h1>流水线巡检</h1>
        <p class="sub">
          巡检ID: <span id="pipeline-insp-id">{{ info.id }}</span> | 环境:
          <span id="pipeline-insp-env-ip">{{ info.envText }}</span> | 类型:
          <span id="pipeline-insp-type">{{ info.typeText }}</span> | 巡检时间:
          <span id="pipeline-insp-time">{{ info.timeText }}</span>
        </p>
      </div>
      <div class="pi-actions">
        <NButton size="small" @click="back">
          <template #icon><ArrowLeft :size="14" aria-hidden="true" /></template>
          返回巡检详情
        </NButton>
        <NButton size="small" @click="refresh">
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          刷新
        </NButton>
      </div>
    </div>

    <div class="control-panel pi-panel">
      <div class="pi-panel-row">
        <div>
          <div class="pi-panel-label">巡检时间范围</div>
          <div id="pipeline-insp-range" class="pi-panel-range">{{ info.rangeText }}</div>
        </div>
        <div class="pi-panel-count-wrap">
          <div id="pipeline-insp-count" class="pi-panel-count">共 {{ displayCount }} 条</div>
        </div>
      </div>
    </div>

    <div class="pi-tabs">
      <button
        id="pipeline-insp-tab-failures"
        type="button"
        class="tab-btn pi-tab"
        :class="{ 'pi-tab-active': tab === 'failures' }"
        @click="switchTab('failures')"
      >
        失败用例
      </button>
      <button
        id="pipeline-insp-tab-ai"
        type="button"
        class="tab-btn pi-tab"
        :class="{ 'pi-tab-active': tab === 'ai' }"
        @click="switchTab('ai')"
      >
        AI 分析
      </button>
    </div>

    <div id="pipeline-insp-panel-failures" v-show="tab === 'failures'">
      <div id="pipeline-insp-table-container" class="pi-card">
        <div v-if="missingId" class="empty">缺少巡检ID参数</div>
        <div v-else-if="failuresLoading" class="loading">加载中...</div>
        <div v-else-if="notFound" class="empty pi-notfound">
          <div class="pi-notfound-title">
            未找到 ID 为 <b>{{ inspectionId }}</b> 的巡检记录
          </div>
          <div class="pi-notfound-hint">请从运维-巡检历史的"查看"按钮进入</div>
          <NButton size="small" @click="back">
            <template #icon><ArrowLeft :size="14" aria-hidden="true" /></template>
            返回巡检详情
          </NButton>
        </div>
        <div v-else-if="failuresError" class="empty pi-error">加载失败</div>
        <div v-else-if="failuresLoaded" class="pi-table-area">
          <div class="pi-toolbar">
            <div class="pi-search-wrap" @keydown="onSearchKeydown">
              <NInput
                size="small"
                :value="searchInput"
                placeholder="搜索列表"
                :input-props="{ 'aria-label': '搜索列表' }"
                @update:value="onSearchInput"
              />
            </div>
            <NPopover
              :show="columnSettingsOpen"
              trigger="click"
              placement="bottom-end"
              @update:show="onColumnSettingsShow"
            >
              <template #trigger>
                <NButton size="small">列设置</NButton>
              </template>
              <div class="pi-col-picker">
                <strong>选择显示列</strong>
                <NCheckboxGroup :value="visibleColumns" @update:value="onVisibleColumnsChange">
                  <div class="pi-col-list">
                    <NCheckbox
                      v-for="col in PIPELINE_INSP_COLUMNS"
                      :key="col.key"
                      :value="col.key"
                      :label="col.label"
                    />
                  </div>
                </NCheckboxGroup>
              </div>
            </NPopover>
            <NButton v-if="showClearFilters" size="small" @click="clearAllFilters">
              {{ clearFiltersLabel }}
            </NButton>
          </div>
          <div v-if="chips.length" class="pi-filter-chips" aria-label="已选筛选条件">
            <button
              v-for="chip in chips"
              :key="chip.key"
              type="button"
              class="pi-chip"
              :title="chip.label"
              :aria-label="`移除筛选 ${chip.label}`"
              @click="removeFilterChip(chip.key)"
            >
              <span>{{ chip.label }}</span>
              <span aria-hidden="true">×</span>
            </button>
          </div>
          <NDataTable
            :columns="tableColumns"
            :data="filteredRows"
            :row-key="rowKeyOf"
            :pagination="pagination"
            :bordered="false"
            :single-line="false"
            size="small"
            :scroll-x="tableScrollX"
            @update:sorter="onSorterChange"
          />
        </div>
      </div>
    </div>

    <div id="pipeline-insp-panel-ai" v-show="tab === 'ai'">
      <div id="pipeline-insp-ai-container" class="pi-card">
        <div v-if="aiLoading" class="loading">加载中...</div>
        <div v-else-if="aiError" class="empty pi-error">{{ aiError }}</div>
        <template v-else-if="aiProgressView">
          <div class="pi-progress-head">
            <span class="tag tag-pending">分析中</span>
            <span class="pi-progress-count">
              <strong>{{ aiProgressView.finished }}</strong> / {{ aiProgressView.total }}
              ({{ aiProgressView.percent }}%)
            </span>
            <span class="pi-progress-elapsed">已耗时 {{ aiProgressView.elapsedSec }}s</span>
          </div>
          <div class="pi-progress-bar">
            <div class="pi-progress-bar-inner" :style="{ width: `${aiProgressView.percent}%` }"></div>
          </div>
          <div class="pi-progress-summary">
            新增 {{ aiProgressView.analyzed }}，跳过 {{ aiProgressView.skipped }}，失败
            {{ aiProgressView.failed }}
          </div>
          <div v-if="aiProgressView.groups.length === 0" class="pi-progress-empty">准备中...</div>
          <div v-else>
            <div
              v-for="(group, index) in aiProgressView.groups"
              :key="`${group.caseName}-${group.stepLabel}-${index}`"
              class="pi-progress-group"
            >
              <span class="pi-progress-icon">{{ group.icon }}</span>
              <strong>{{ group.caseName }}</strong>
              <span class="pi-progress-step"> — {{ group.stepLabel }}</span>
              <div v-if="group.error" class="pi-progress-error">{{ group.error }}</div>
            </div>
          </div>
        </template>
        <div v-else-if="!aiStarted" class="loading">点击「AI 分析失败」按钮触发分析</div>
        <div v-else-if="aiRows.length === 0" class="empty pi-ai-empty">
          <div class="pi-ai-empty-text">暂无 AI 分析结果</div>
          <NButton size="small" type="primary" @click="triggerAiAnalysis(false)">AI 分析失败</NButton>
        </div>
        <template v-else>
          <div class="pi-ai-toolbar">
            <NButton size="small" type="primary" @click="triggerAiAnalysis(false)">AI 分析失败</NButton>
            <NButton size="small" @click="triggerAiAnalysis(true)">重新分析</NButton>
            <span class="pi-ai-total">共 {{ aiRows.length }} 条</span>
          </div>
          <div id="pipeline-insp-ai-cards">
            <div v-for="card in aiCards" :key="card.key" class="card pi-ai-card">
              <div class="pi-ai-card-head">
                <strong class="pi-ai-card-title">{{ card.view.caseName }}</strong>
                <div class="pi-ai-card-tags">
                  <span class="tag tag-bug">{{ card.view.failureCountText }}</span>
                  <span class="tag" :class="card.view.fixCls">{{ card.view.fixLabel }}</span>
                  <span class="tag" :class="card.view.analysisCls" :title="card.view.errorMsg">
                    {{ card.view.analysisLabel }}
                  </span>
                </div>
              </div>
              <div class="pi-ai-row">
                <strong>失败原因:</strong>
                <span :title="card.view.reasonTitle">{{ card.view.reasonText }}</span>
              </div>
              <div v-if="card.view.suspectedRootCause" class="pi-ai-row">
                <strong>🤖 根因分析:</strong> {{ card.view.suspectedRootCause }}
              </div>
              <div v-if="card.view.errorType" class="pi-ai-row pi-ai-row-sm">
                <strong>异常类型:</strong> <code class="pi-code">{{ card.view.errorType }}</code>
              </div>
              <div v-if="card.view.testFile" class="pi-ai-row pi-ai-row-sm">
                <strong>测试文件:</strong>
                {{ card.view.testFile }}{{ card.view.testFileLine ? ':' + card.view.testFileLine : '' }}{{ card.view.testFileDesc ? ' (' + card.view.testFileDesc + ')' : '' }}
              </div>
              <div v-if="card.view.testMethod" class="pi-ai-row pi-ai-row-sm">
                <strong>测试方法:</strong> <code class="pi-code">{{ card.view.testMethod }}</code>
              </div>
              <div v-if="card.view.fixCommitShort" class="pi-ai-row pi-ai-row-sm">
                <strong>修复 commit:</strong> <code class="pi-code">{{ card.view.fixCommitShort }}</code>
                {{ card.view.fixCommitMessage }} ({{ card.view.fixAuthor }}, {{ card.view.fixDate }})
              </div>
              <div v-if="card.view.testRepo" class="pi-ai-row pi-ai-row-sm pi-ai-row-t3">
                <strong>仓库:</strong>
                {{ card.view.testRepo }}{{ card.view.testBranch ? ' (' + card.view.testBranch + ')' : '' }}
              </div>
              <div class="pi-ai-time">分析时间: {{ card.view.analysisTime }}</div>
              <div v-if="card.view.errorLine" class="pi-ai-error">错误: {{ card.view.errorLine }}</div>
            </div>
          </div>
        </template>
      </div>
    </div>
  </article>
</template>

<style scoped>
.pipeline-inspection-page {
  --pi-fs-11: 11px;
  --pi-fs-12: 12px;
  --pi-fs-13: 13px;
  --pi-fs-14: 14px;
  --pi-fs-15: 15px;
  --pi-fw-600: 600;
  --pi-radius-2: 2px;
  --pi-radius-6: 6px;
  --pi-radius-12: 12px;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  width: 100%;
}

.pi-header {
  align-items: center;
  gap: 12px;
}

.pi-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.pi-panel-row {
  display: flex;
  gap: 24px;
  flex-wrap: wrap;
  align-items: center;
}

.pi-panel-label {
  font-size: var(--pi-fs-12);
  color: var(--t2);
  margin-bottom: 4px;
}

.pi-panel-range {
  font-size: var(--pi-fs-14);
  color: var(--t);
}

.pi-panel-count-wrap {
  margin-left: auto;
}

.pi-panel-count {
  font-size: var(--pi-fs-12);
  color: var(--t2);
  text-align: right;
}

.pi-tabs {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--bd);
}

.pi-tab {
  border: none;
  border-bottom: 2px solid transparent;
  border-radius: 0;
  background: transparent;
  padding: 6px 10px;
  font-size: var(--pi-fs-13);
  color: var(--t2);
  cursor: pointer;
}

.pi-tab-active {
  border-bottom-color: var(--primary);
  color: var(--t);
  font-weight: var(--pi-fw-600);
}

.pi-card {
  background: var(--surface-solid);
  border: 1px solid var(--bd);
  border-radius: var(--pi-radius-12);
  padding: 16px;
}

.pi-toolbar {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.pi-search-wrap {
  width: 220px;
  max-width: 100%;
}

.pi-col-picker {
  min-width: 180px;
}

.pi-col-picker strong {
  display: block;
  margin-bottom: 6px;
  font-size: var(--pi-fs-13);
}

.pi-col-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pi-filter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}

.pi-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--pi-radius-12);
  color: var(--t2);
  font-size: var(--pi-fs-12);
  cursor: pointer;
}

.pi-reason {
  display: inline-block;
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: middle;
  font-size: var(--pi-fs-12);
  color: var(--t2);
}

.pi-time {
  font-size: var(--pi-fs-12);
  color: var(--t2);
}

.pi-actions-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pi-action-disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.pi-error {
  color: var(--r);
}

.pi-notfound-title {
  font-size: var(--pi-fs-14);
  color: var(--t2);
  margin-bottom: 8px;
}

.pi-notfound-hint {
  font-size: var(--pi-fs-12);
  color: var(--t3);
  margin-bottom: 8px;
}

.pi-filter-menu {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 160px;
  max-height: 240px;
  overflow-y: auto;
  padding: 4px;
}

.pi-text-menu {
  min-width: 180px;
}

.pi-ai-toolbar {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.pi-ai-total {
  font-size: var(--pi-fs-12);
  color: var(--t2);
}

.pi-ai-empty-text {
  margin-bottom: 8px;
}

.pi-ai-card {
  margin-bottom: 12px;
  padding: 16px;
  background: var(--bg);
  border-radius: var(--pi-radius-6);
}

.pi-ai-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
  flex-wrap: wrap;
  gap: 8px;
}

.pi-ai-card-title {
  font-size: var(--pi-fs-15);
}

.pi-ai-card-tags {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.pi-ai-row {
  font-size: var(--pi-fs-13);
  color: var(--t2);
  margin-bottom: 8px;
  word-break: break-word;
}

.pi-ai-row-sm {
  font-size: var(--pi-fs-12);
  margin-bottom: 6px;
}

.pi-ai-row-t3 {
  color: var(--t3);
}

.pi-code {
  font-size: var(--pi-fs-12);
  color: var(--t2);
}

.pi-ai-time {
  font-size: var(--pi-fs-11);
  color: var(--t3);
  margin-top: 6px;
}

.pi-ai-error {
  font-size: var(--pi-fs-12);
  color: var(--r);
  margin-top: 6px;
}

.pi-progress-head {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.pi-progress-count {
  font-size: var(--pi-fs-13);
}

.pi-progress-elapsed {
  font-size: var(--pi-fs-12);
  color: var(--t3);
}

.pi-progress-bar {
  height: 4px;
  background: var(--bd);
  border-radius: var(--pi-radius-2);
  overflow: hidden;
  margin-bottom: 12px;
}

.pi-progress-bar-inner {
  height: 100%;
  background: var(--primary);
  transition: width .3s;
}

.pi-progress-summary {
  margin-bottom: 8px;
  font-size: var(--pi-fs-12);
  color: var(--t2);
}

.pi-progress-empty {
  font-size: var(--pi-fs-12);
  color: var(--t3);
}

.pi-progress-group {
  font-size: var(--pi-fs-12);
  color: var(--t2);
  padding: 4px 0;
  border-bottom: 1px solid var(--bd);
}

.pi-progress-icon {
  display: inline-block;
  width: 24px;
}

.pi-progress-step {
  color: var(--t3);
}

.pi-progress-error {
  color: var(--r);
  font-size: var(--pi-fs-11);
  margin-left: 24px;
}
</style>
