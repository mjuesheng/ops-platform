<script setup lang="ts">
/**
 * 日志详情页（迁移自旧 Web_UI/pages/log-detail.js）。
 * 数据来源：GET /api/ops/inspections/:id、GET /api/ops/inspections/:id/logs（4 类一次并行拉全量缓存）、
 * GET /api/ops/logs/:id、POST /api/experience/match、POST /api/experience/execute、GET /api/gitlab/config；
 * 操作：类型 tab / 状态筛选 / 列筛选排序分页与列设置 / 日志详情弹窗 / 推荐诊断弹窗 / 创建或查看 Issue。
 * 页面无 props/emits，入口经 window 事件 log-detail-activate/deactivate 与 defineExpose。
 */
import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import type { PropType, VNodeChild } from 'vue';
import type { DataTableColumn, DataTableColumns } from 'naive-ui';
import { NButton, NCheckbox, NCheckboxGroup, NDataTable, NInput, NModal, NPopover } from 'naive-ui';
import { ArrowLeft, RefreshCw } from 'lucide-vue-next';
import {
  executeExperience,
  getInspectionLogs,
  getOpsLog,
  matchExperience,
  type ExperienceMatch,
  type InspectionLogRow,
  type OpsLogDetail,
} from '../../api/ops';
import { getGitlabConfig, getInspection } from '../../api/pipeline';
import {
  LOG_COLUMNS_BY_TYPE,
  LOG_TAB_LABELS,
  LOG_TYPES,
  buildInspectionInfoView,
  buildLogDetailFieldViews,
  buildLogIssueDraft,
  buildMatchPayload,
  buildSimilarLogViews,
  columnFilterOptions,
  diagnosisResultText,
  filterLogRows,
  formatDateTime,
  isValidLogType,
  loadVisibleColumns,
  logTypeBadge,
  saveVisibleColumns,
  searchLogRows,
  severityBadge,
  sortLogRows,
  statusBadge,
  type GitlabConfigLite,
  type LogColumnFilterState,
  type LogDetailFieldVM,
  type LogType,
  type SimilarLogVM,
} from './logDetailModel';

const PAGE_SIZE_OPTIONS = [20, 50, 100, 200];
const DEFAULT_PAGE_SIZE = 20;
const STATUS_OPTIONS = ['', '失败', '告警', '超时'];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toast(message: string, type: 'success' | 'error' | 'info' | 'warning' = 'info'): void {
  if (typeof window.showToast === 'function') window.showToast(message, type);
}

const SelectFilterMenu = defineComponent({
  name: 'LogDetailSelectFilterMenu',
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
      return h('div', { class: 'ld-filter-menu' }, [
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
            class: 'ld-filter-option',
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

let active = false;
let infoSeq = 0;
let logsSeq = 0;
let detailSeq = 0;
let diagnosisSeq = 0;

const inspectionId = ref('');
const missingId = ref(false);
const info = shallowRef(buildInspectionInfoView(null));
const infoLoaded = ref(false);

const currentTab = ref<LogType>('hci_ulog');
const tabFromUrl = ref(false);
const logsByType = shallowRef<Record<LogType, InspectionLogRow[]>>({
  hci_ulog: [],
  hci_alert: [],
  scp_ulog: [],
  scp_alert: [],
});
const tabTotals = ref<Record<LogType, number>>({
  hci_ulog: 0,
  hci_alert: 0,
  scp_ulog: 0,
  scp_alert: 0,
});
const statusFilter = ref('');
const logsLoading = ref(false);
const logsLoaded = ref(false);
const logsError = ref(false);

const filterState = ref<LogColumnFilterState>({});
const searchInput = ref('');
const appliedSearch = ref('');
const sortColumn = ref<string | null>(null);
const sortDirection = ref<'asc' | 'desc' | null>(null);
const page = ref(1);
const pageSize = ref(DEFAULT_PAGE_SIZE);
const visibleColumns = ref<string[]>(loadVisibleColumns('hci_ulog'));
const columnSettingsOpen = ref(false);

const diagnosisByKey = shallowRef<Record<string, ExperienceMatch[]>>({});
const diagOpen = ref(false);
const diagLogId = ref('');
const diagMatches = shallowRef<ExperienceMatch[]>([]);
const diagSelectedId = ref('');
const diagNodeIp = ref('');
const diagResult = ref('');
const diagError = ref('');
const diagExecuting = ref(false);
let diagMatchSeq = 0;

const detailOpen = ref(false);
const detailLoading = ref(false);
const detailLog = shallowRef<OpsLogDetail | null>(null);
const detailFields = shallowRef<LogDetailFieldVM[]>([]);
const detailSimilar = shallowRef<SimilarLogVM[]>([]);

let rowKeySeq = 0;
const rowKeys = new WeakMap<object, string>();
let searchTimer: ReturnType<typeof setTimeout> | null = null;

function rowKeyOf(row: InspectionLogRow): string {
  let key = rowKeys.get(row);
  if (!key) {
    key = row.id !== undefined && row.id !== null && row.id !== ''
      ? `log-${String(row.id)}`
      : `log-row-${++rowKeySeq}`;
    rowKeys.set(row, key);
  }
  return key;
}

function diagKeyFor(type: LogType, row: InspectionLogRow): string {
  return `${type}:${rowKeyOf(row)}`;
}

const currentRows = computed<InspectionLogRow[]>(() => logsByType.value[currentTab.value] || []);
const displayCount = computed(() => (missingId.value ? 0 : currentRows.value.length));
const shownColumns = computed(() => LOG_COLUMNS_BY_TYPE[currentTab.value] || LOG_COLUMNS_BY_TYPE.hci_ulog);

const filteredRows = computed(() => {
  const rows = filterLogRows(currentTab.value, currentRows.value, filterState.value);
  const searched = searchLogRows(currentTab.value, rows, appliedSearch.value);
  return sortLogRows(searched, sortColumn.value, sortDirection.value);
});

const activeFilterChips = computed(() => {
  const list: Array<{ key: string; label: string }> = [];
  for (const def of shownColumns.value) {
    const selected = filterState.value[def.key];
    if (Array.isArray(selected) && selected.length) {
      list.push({ key: def.key, label: `${def.label}: ${selected.join('、')}` });
    }
  }
  return list;
});

const hasActiveConditions = computed(() => (
  activeFilterChips.value.length > 0
  || !!appliedSearch.value
  || !!sortColumn.value
  || page.value > 1
));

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

const tableScrollX = computed(() => {
  const visible = new Set(visibleColumns.value);
  return shownColumns.value
    .filter((column) => visible.has(column.key))
    .reduce((total, column) => total + (parseInt(column.width || '', 10) || 120), 0);
});

const diagScriptText = computed(() => {
  const selected = diagMatches.value.find((item) => String(item.id) === diagSelectedId.value);
  return selected?.script_command ? String(selected.script_command) : '(脚本文件)';
});

const detailHasIssue = computed(() => !!detailLog.value?.issue_url);

function sortOrderOf(key: string): 'ascend' | 'descend' | false {
  if (sortColumn.value !== key || !sortDirection.value) return false;
  return sortDirection.value === 'desc' ? 'descend' : 'ascend';
}

function selectOptionsFor(type: LogType, key: string): Array<{ label: string; value: string }> {
  return columnFilterOptions(type, key, currentRows.value as unknown as Record<string, unknown>[])
    .map((value) => ({ value, label: value }));
}

function selectValuesOf(key: string): string[] {
  const value = filterState.value[key];
  return Array.isArray(value) ? value : [];
}

function renderCell(key: string, row: InspectionLogRow, tab: LogType): VNodeChild {
  if (key === 'datetime') {
    return h('span', { class: 'ld-cell-time' }, String(row.time_period || row.create_time || '-'));
  }
  if (key === 'start_time' || key === 'end_time') {
    return h('span', { class: 'ld-cell-time' }, formatDateTime(row[key]));
  }
  if (key === 'status' || key === 'state') {
    const badge = statusBadge(row[key]);
    return h('span', { class: badge.cls }, badge.text);
  }
  if (key === 'severity_level') {
    const badge = severityBadge(row[key]);
    return h('span', { class: badge.cls }, badge.text);
  }
  if (key === 'hostname' || key === 'target' || key === 'object_name' || key === 'object_type' || key === 'alarm_name') {
    const value = String(row[key] ?? '-');
    return h('span', { class: 'ld-cell-ellipsis', title: value }, value);
  }
  if (key === 'type' || key === 'action') {
    const value = String(row[key] ?? '-');
    const badge = logTypeBadge(tab);
    return h('span', { class: badge.cls, title: value }, value);
  }
  if (key === 'errcode_tracing' || key === 'error_code') {
    const value = String(row[key] ?? '-');
    return h('span', { class: 'ld-cell-code', title: value }, value);
  }
  if (key === 'description') {
    const value = String(row[key] ?? '-');
    return h('span', { class: 'ld-cell-desc', title: value }, value);
  }
  if (key === 'actions') {
    return renderActions(row, tab);
  }
  return h('span', String(row[key] ?? '-'));
}

function renderActions(row: InspectionLogRow, tab: LogType): VNodeChild {
  const key = rowKeyOf(row);
  if (row.log_type === 'pipeline_check' && (row.pipeline_id || row.log_id)) {
    return h('div', { class: 'ld-actions-cell' }, [
      h(
        NButton,
        {
          size: 'tiny',
          type: 'primary',
          onClick: () => viewPipeline(row),
        },
        { default: () => '查看流水线' },
      ),
    ]);
  }
  const matches = diagnosisByKey.value[diagKeyFor(tab, row)] || [];
  const buttons: VNodeChild[] = [];
  if (matches.length > 0) {
    buttons.push(h(
      NButton,
      {
        id: `diag-btn-${String(row.id ?? '')}`,
        size: 'tiny',
        class: 'ld-diag-btn',
        title: `推荐诊断: ${matches.map((item) => item.name || '').join(', ')}`,
        onClick: () => openDiagnosis(row, matches),
      },
      { default: () => '诊断' },
    ));
  }
  buttons.push(h(
    NButton,
    {
      size: 'tiny',
      type: 'primary',
      onClick: () => void openDetail(row),
    },
    { default: () => '详情' },
  ));
  if (row.issue_url) {
    buttons.push(h(
      NButton,
      {
        size: 'tiny',
        class: 'ld-issue-view-btn',
        onClick: () => window.open(String(row.issue_url), '_blank'),
      },
      { default: () => '查看问题' },
    ));
  } else {
    buttons.push(h(
      NButton,
      {
        size: 'tiny',
        type: 'error',
        onClick: () => void createIssue(row.id),
      },
      { default: () => '创建问题' },
    ));
  }
  void key;
  return h('div', { class: 'ld-actions-cell' }, buttons);
}

const tableColumns = computed<DataTableColumns<InspectionLogRow>>(() => {
  const tab = currentTab.value;
  const visible = new Set(visibleColumns.value);
  const list: DataTableColumns<InspectionLogRow> = [];
  for (const def of shownColumns.value) {
    if (!visible.has(def.key)) continue;
    const column: DataTableColumn<InspectionLogRow> = {
      key: def.key,
      title: def.label,
      width: def.width || undefined,
      ellipsis: false,
      sorter: def.sortable ? (a: InspectionLogRow, b: InspectionLogRow) => {
        const aVal = a[def.key];
        const bVal = b[def.key];
        if (typeof aVal === 'number' && typeof bVal === 'number') return aVal - bVal;
        return String(aVal ?? '').localeCompare(String(bVal ?? ''), 'zh-CN', { numeric: true });
      } : undefined,
      sortOrder: def.sortable ? sortOrderOf(def.key) : undefined,
      render: (row: InspectionLogRow) => renderCell(def.key, row, tab),
    };
    if (def.filterable) {
      column.filter = true;
      column.filterMultiple = true;
      column.filterOptions = selectOptionsFor(tab, def.key);
      column.filterOptionValues = selectValuesOf(def.key);
      column.renderFilterMenu = () => h(SelectFilterMenu, {
        options: selectOptionsFor(tab, def.key),
        values: selectValuesOf(def.key),
        onChange: (values: string[]) => applySelectFilter(def.key, values),
      });
    }
    list.push(column);
  }
  return list;
});

function loadInfo(): void {
  const seq = ++infoSeq;
  void getInspection(inspectionId.value).then((data) => {
    if (seq !== infoSeq || !active) return;
    info.value = buildInspectionInfoView(data as unknown as Record<string, unknown>);
    infoLoaded.value = true;
  }).catch(() => {
    // 旧实现加载巡检信息失败仅记录控制台，不阻塞日志列表展示
  });
}

function setTabState(tab: LogType): void {
  filterState.value = {};
  searchInput.value = '';
  appliedSearch.value = '';
  sortColumn.value = null;
  sortDirection.value = null;
  page.value = 1;
  visibleColumns.value = loadVisibleColumns(tab);
  columnSettingsOpen.value = false;
}

function resetState(): void {
  infoSeq += 1;
  logsSeq += 1;
  detailSeq += 1;
  diagnosisSeq += 1;
  diagMatchSeq += 1;
  clearSearchTimer();
  inspectionId.value = '';
  missingId.value = false;
  info.value = buildInspectionInfoView(null);
  infoLoaded.value = false;
  currentTab.value = 'hci_ulog';
  tabFromUrl.value = false;
  logsByType.value = { hci_ulog: [], hci_alert: [], scp_ulog: [], scp_alert: [] };
  tabTotals.value = { hci_ulog: 0, hci_alert: 0, scp_ulog: 0, scp_alert: 0 };
  statusFilter.value = '';
  logsLoading.value = false;
  logsLoaded.value = false;
  logsError.value = false;
  filterState.value = {};
  searchInput.value = '';
  appliedSearch.value = '';
  sortColumn.value = null;
  sortDirection.value = null;
  page.value = 1;
  pageSize.value = DEFAULT_PAGE_SIZE;
  visibleColumns.value = loadVisibleColumns('hci_ulog');
  columnSettingsOpen.value = false;
  diagnosisByKey.value = {};
  closeDiagnosis();
  closeDetail();
}

function loadDiagnosis(rows: InspectionLogRow[], tab: LogType, seq: number): void {
  void Promise.all(rows.map(async (row) => {
    try {
      const result = await matchExperience(buildMatchPayload(row as unknown as Record<string, unknown>));
      const matches = result?.data || [];
      if (seq !== diagnosisSeq || !active) return;
      if (matches.length > 0) {
        diagnosisByKey.value = { ...diagnosisByKey.value, [diagKeyFor(tab, row)]: matches };
      }
    } catch {
      // 单条匹配失败忽略，与旧实现一致
    }
  }));
}

async function loadLogs(): Promise<void> {
  if (!inspectionId.value) return;
  const seq = ++logsSeq;
  const diagSeq = ++diagnosisSeq;
  logsLoading.value = true;
  logsError.value = false;
  const status = statusFilter.value;
  const results = await Promise.all(LOG_TYPES.map((type) => (
    getInspectionLogs(
      inspectionId.value,
      { log_type: type, status: status || undefined, page: 1, limit: 5000 },
    ).catch(() => null)
  )));
  if (seq !== logsSeq || !active) return;
  if (results.every((item) => item === null)) {
    logsLoading.value = false;
    logsLoaded.value = false;
    logsError.value = true;
    return;
  }
  const nextByType: Record<LogType, InspectionLogRow[]> = {
    hci_ulog: [],
    hci_alert: [],
    scp_ulog: [],
    scp_alert: [],
  };
  const nextTotals: Record<LogType, number> = {
    hci_ulog: 0,
    hci_alert: 0,
    scp_ulog: 0,
    scp_alert: 0,
  };
  LOG_TYPES.forEach((type, index) => {
    const item = results[index];
    const rows = item?.data || [];
    nextByType[type] = rows;
    nextTotals[type] = item ? Number(item.total) || rows.length : 0;
  });
  logsByType.value = nextByType;
  tabTotals.value = nextTotals;
  if (!tabFromUrl.value) {
    const firstNonEmpty = LOG_TYPES.find((type) => nextByType[type].length > 0);
    if (firstNonEmpty && firstNonEmpty !== currentTab.value) {
      currentTab.value = firstNonEmpty;
      setTabState(firstNonEmpty);
    }
  }
  logsLoading.value = false;
  logsLoaded.value = true;
  diagnosisByKey.value = {};
  loadDiagnosis(currentRows.value, currentTab.value, diagSeq);
}

function onStatusChange(event: Event): void {
  const target = event.target as HTMLSelectElement | null;
  statusFilter.value = target ? target.value : '';
  void loadLogs();
}

function switchTab(tab: LogType): void {
  if (currentTab.value === tab) return;
  currentTab.value = tab;
  setTabState(tab);
  diagnosisByKey.value = {};
  const seq = ++diagnosisSeq;
  loadDiagnosis(currentRows.value, tab, seq);
}

function viewPipeline(row: InspectionLogRow): void {
  const id = row.pipeline_id || row.log_id;
  window.switchPage?.('pipeline-detail', { pipeline_id: String(id ?? '') });
}

function backToInspectionDetail(): void {
  window.switchPage?.('inspection-detail', { id: inspectionId.value });
}

function backToOps(): void {
  window.switchPage?.('ops');
}

function refresh(): void {
  if (!inspectionId.value) return;
  loadInfo();
  void loadLogs();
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
}

function onSearchInput(value: string): void {
  searchInput.value = value;
  clearSearchTimer();
  searchTimer = setTimeout(() => {
    searchTimer = null;
    appliedSearch.value = searchInput.value;
    page.value = 1;
  }, 800);
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.isComposing) {
    applySearch(searchInput.value);
  }
}

function applySelectFilter(key: string, values: string[]): void {
  const next: LogColumnFilterState = { ...filterState.value };
  if (values.length) next[key] = values;
  else delete next[key];
  filterState.value = next;
  page.value = 1;
}

function removeFilterChip(key: string): void {
  const next: LogColumnFilterState = { ...filterState.value };
  delete next[key];
  filterState.value = next;
  page.value = 1;
}

function clearAllFilters(): void {
  clearSearchTimer();
  searchInput.value = '';
  appliedSearch.value = '';
  filterState.value = {};
  sortColumn.value = null;
  sortDirection.value = null;
  page.value = 1;
}

function onSorterChange(sortState: unknown): void {
  const state = Array.isArray(sortState) ? sortState[0] : sortState;
  const key = state && typeof state === 'object' && 'columnKey' in state
    ? String((state as { columnKey?: unknown }).columnKey ?? '')
    : '';
  if (!key) {
    if (sortColumn.value) sortDirection.value = 'asc';
  } else if (sortColumn.value === key) {
    sortDirection.value = sortDirection.value === 'asc' ? 'desc' : 'asc';
  } else {
    sortColumn.value = key;
    sortDirection.value = 'asc';
  }
  page.value = 1;
}

function onVisibleColumnsChange(keys: Array<string | number>): void {
  const next = keys.map(String).filter((key) => shownColumns.value.some((col) => col.key === key));
  if (next.length === 0) {
    toast('至少保留一列', 'info');
    visibleColumns.value = [...visibleColumns.value];
    return;
  }
  visibleColumns.value = next;
  saveVisibleColumns(currentTab.value, next);
}

function onColumnSettingsShow(value: boolean): void {
  columnSettingsOpen.value = value;
}

async function openDetail(row: InspectionLogRow): Promise<void> {
  const seq = ++detailSeq;
  detailLoading.value = true;
  detailLog.value = null;
  detailFields.value = [];
  detailSimilar.value = [];
  detailOpen.value = true;
  try {
    const log = await getOpsLog(String(row.id));
    if (seq !== detailSeq || !active) return;
    detailLog.value = log;
    detailFields.value = buildLogDetailFieldViews(log);
    detailSimilar.value = buildSimilarLogViews(log.similar_logs);
  } catch (error) {
    if (seq !== detailSeq || !active) return;
    detailOpen.value = false;
    toast(`获取日志详情失败: ${errorText(error)}`, 'error');
  } finally {
    if (seq === detailSeq) detailLoading.value = false;
  }
}

function closeDetail(): void {
  detailSeq += 1;
  detailOpen.value = false;
  detailLoading.value = false;
  detailLog.value = null;
  detailFields.value = [];
  detailSimilar.value = [];
}

async function createIssue(logId: string | number | undefined): Promise<void> {
  try {
    const log = await getOpsLog(String(logId ?? ''));
    const config = await getGitlabConfig();
    const payload = buildLogIssueDraft(
      log,
      (config || {}) as GitlabConfigLite,
      logId ?? '',
    );
    if (typeof window.openIssueDraft === 'function') window.openIssueDraft(payload);
    else toast('Issue 弹窗不可用', 'error');
  } catch (error) {
    toast(`获取数据失败: ${errorText(error)}`, 'error');
  }
}

function openDiagnosis(row: InspectionLogRow, matches: ExperienceMatch[]): void {
  diagMatchSeq += 1;
  diagLogId.value = String(row.id ?? '');
  diagMatches.value = matches;
  diagSelectedId.value = String(matches[0]?.id ?? '');
  diagNodeIp.value = String(row.hostname ?? row.target ?? '') || '';
  diagResult.value = '';
  diagError.value = '';
  diagExecuting.value = false;
  diagOpen.value = true;
}

function closeDiagnosis(): void {
  diagMatchSeq += 1;
  diagOpen.value = false;
  diagExecuting.value = false;
  diagResult.value = '';
  diagError.value = '';
  diagMatches.value = [];
  diagSelectedId.value = '';
  diagNodeIp.value = '';
  diagLogId.value = '';
}

async function executeDiagnosis(): Promise<void> {
  if (diagExecuting.value) return;
  const selected = diagMatches.value.find((item) => String(item.id) === diagSelectedId.value);
  if (!selected) {
    diagError.value = '请选择诊断脚本';
    return;
  }
  const seq = diagMatchSeq;
  diagExecuting.value = true;
  diagResult.value = '';
  diagError.value = '';
  try {
    const raw = (await getInspection(inspectionId.value)) as unknown as Record<string, unknown>;
    if (seq !== diagMatchSeq) return;
    const envIp = raw && raw.env_ip ? String(raw.env_ip) : '';
    if (!envIp) {
      diagError.value = '无法获取环境信息';
      return;
    }
    const nodeIp = diagNodeIp.value.trim();
    const result = await executeExperience({
      experience_id: selected.id as number | string,
      env_ip: envIp,
      node_ip: nodeIp || undefined,
      inspection_id: inspectionId.value,
      log_id: diagLogId.value,
    });
    if (seq !== diagMatchSeq) return;
    if (result && result.success) {
      diagResult.value = diagnosisResultText(result.output, result.error ? String(result.error) : undefined);
    } else {
      diagError.value = String(result?.error || '执行失败');
    }
  } catch (error) {
    if (seq !== diagMatchSeq) return;
    diagError.value = errorText(error);
  } finally {
    if (seq === diagMatchSeq) diagExecuting.value = false;
  }
}

function handleFilterReload(): void {
  if (active && inspectionId.value) void loadLogs();
}

function activate(): void {
  active = true;
  resetState();
  const params = window.getPageParams?.('log-detail') || {};
  const id = params.id || '';
  if (!id) {
    missingId.value = true;
    logsLoaded.value = true;
    return;
  }
  inspectionId.value = id;
  if (isValidLogType(params.log_type)) {
    currentTab.value = params.log_type;
    tabFromUrl.value = true;
    visibleColumns.value = loadVisibleColumns(params.log_type);
  } else {
    tabFromUrl.value = false;
  }
  loadInfo();
  void loadLogs();
}

function deactivate(): void {
  active = false;
  resetState();
}

onMounted(() => {
  window.filterLogDetailLogs = handleFilterReload;
  window.addEventListener('log-detail-activate', activate);
  window.addEventListener('log-detail-deactivate', deactivate);
  const pageEl = document.getElementById('page-log-detail');
  if (pageEl && !pageEl.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('log-detail-activate', activate);
  window.removeEventListener('log-detail-deactivate', deactivate);
  if (window.filterLogDetailLogs === handleFilterReload) {
    // 清理本组件注册的全局句柄，避免指向已卸载组件
    try {
      delete window.filterLogDetailLogs;
    } catch {
      window.filterLogDetailLogs = undefined;
    }
  }
  active = false;
  resetState();
});

defineExpose({ activate, deactivate, refresh });
</script>

<template>
  <article class="log-detail-page">
    <div class="header ld-header">
      <div>
        <h1>巡检日志详情</h1>
        <p class="sub">
          巡检ID: <span id="log-detail-inspection-id">{{ info.id }}</span> | 环境:
          <span id="log-detail-env-ip">{{ info.envText }}</span>
        </p>
      </div>
      <div class="ld-actions">
        <NButton size="small" :disabled="!inspectionId" @click="backToInspectionDetail">
          <template #icon><ArrowLeft :size="14" aria-hidden="true" /></template>
          返回巡检详情
        </NButton>
        <NButton size="small" @click="backToOps">返回运维页面</NButton>
        <NButton size="small" @click="refresh">
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          刷新
        </NButton>
      </div>
    </div>

    <div class="control-panel ld-panel">
      <div class="ld-overview-grid">
        <div class="ld-overview-cell">
          <div id="log-detail-info-fail" class="ld-overview-value ld-tone-fail">{{ info.failText }}</div>
          <div class="ld-overview-label">失败日志</div>
        </div>
        <div class="ld-overview-cell">
          <div id="log-detail-info-alert" class="ld-overview-value ld-tone-warn">{{ info.alertText }}</div>
          <div class="ld-overview-label">告警日志</div>
        </div>
        <div class="ld-overview-cell">
          <div id="log-detail-info-timeout" class="ld-overview-value ld-tone-timeout">{{ info.timeoutText }}</div>
          <div class="ld-overview-label">耗时长日志</div>
        </div>
        <div class="ld-overview-cell">
          <div id="log-detail-info-type" class="ld-overview-value ld-tone-plain">{{ info.typeText }}</div>
          <div class="ld-overview-label">环境类型</div>
        </div>
        <div class="ld-overview-cell">
          <div id="log-detail-info-time" class="ld-overview-value ld-tone-plain">{{ info.timeText }}</div>
          <div class="ld-overview-label">巡检时间</div>
        </div>
      </div>
      <div v-if="info.report" id="log-detail-report-section" class="ld-report-section">
        <div class="ld-report-label">巡检报告</div>
        <pre id="log-detail-report-content" class="ld-report-content">{{ info.report }}</pre>
      </div>
    </div>

    <div id="log-detail-type-tabs" class="log-detail-tabs ld-tabs">
      <button
        v-for="type in LOG_TYPES"
        :key="type"
        type="button"
        class="log-detail-tab ld-tab"
        :class="{ active: currentTab === type }"
        :data-log-type="type"
        @click="switchTab(type)"
      >
        {{ LOG_TAB_LABELS[type] }}
        <span class="tab-count" :data-count-type="type">{{ tabTotals[type] || 0 }}</span>
      </button>
    </div>

    <div class="filter-bar ld-filter-bar">
      <div class="filter-group">
        <span class="filter-label">状态</span>
        <select
          id="log-detail-status-filter"
          class="filter-select"
          aria-label="巡检状态"
          :value="statusFilter"
          @change="onStatusChange"
        >
          <option v-for="option in STATUS_OPTIONS" :key="option" :value="option">
            {{ option || '全部' }}
          </option>
        </select>
      </div>
      <div class="ld-count-info">
        <span id="log-detail-count-info">共 {{ displayCount }} 条</span>
      </div>
    </div>

    <div id="log-detail-table-container" class="ld-table-container">
      <div v-if="missingId" class="empty ld-empty">缺少巡检ID参数</div>
      <div v-else-if="logsLoading" class="loading ld-empty">加载中...</div>
      <div v-else-if="logsError" class="empty ld-empty">日志加载失败</div>
      <div v-else-if="!logsLoaded" class="loading ld-empty">加载中...</div>
      <div v-else-if="currentRows.length === 0" class="empty ld-empty">暂无该类型日志</div>
      <div v-else class="ld-table-area">
        <div class="ld-toolbar">
          <div class="ld-search-wrap" @keydown="onSearchKeydown">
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
            <div class="ld-col-picker">
              <strong>选择显示列</strong>
              <NCheckboxGroup :value="visibleColumns" @update:value="onVisibleColumnsChange">
                <div class="ld-col-list">
                  <NCheckbox
                    v-for="col in shownColumns"
                    :key="col.key"
                    :value="col.key"
                    :label="col.label"
                  />
                </div>
              </NCheckboxGroup>
            </div>
          </NPopover>
          <NButton v-if="hasActiveConditions" size="small" @click="clearAllFilters">
            清除筛选
          </NButton>
        </div>
        <div v-if="activeFilterChips.length" class="ld-filter-chips" aria-label="已选筛选条件">
          <button
            v-for="chip in activeFilterChips"
            :key="chip.key"
            type="button"
            class="ld-chip"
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

    <NModal
      :show="detailOpen"
      preset="card"
      title="日志详情"
      :style="{ width: '760px', maxWidth: 'calc(100vw - 32px)' }"
      :bordered="false"
      @update:show="(value: boolean) => { if (!value) closeDetail(); }"
    >
      <div id="log-detail-info-modal" class="ld-modal-body">
        <div v-if="detailLoading" class="loading ld-empty">加载中...</div>
        <template v-else-if="detailLog">
          <div class="ld-detail-grid">
            <div
              v-for="(field, index) in detailFields"
              :key="`${field.label}-${index}`"
              class="ld-detail-field"
              :class="{ 'ld-detail-field-full': field.full }"
            >
              <div class="ld-detail-label">{{ field.label }}</div>
              <div class="ld-detail-value">{{ field.value }}</div>
            </div>
          </div>
          <div v-if="detailSimilar.length" class="ld-similar-section">
            <div class="ld-similar-title">相似历史日志 (已关联Issue)</div>
            <div class="ld-similar-list">
              <div v-for="(item, index) in detailSimilar" :key="`${item.typeLabel}-${item.hostname}-${index}`" class="ld-similar-item">
                <span class="tag tag-other">{{ item.typeLabel }}</span>
                <span class="ld-similar-host">{{ item.hostname }}</span>
                <span class="ld-similar-time">{{ item.timeText }}</span>
                <a v-if="item.issueUrl" :href="item.issueUrl" target="_blank" rel="noopener noreferrer" class="ld-similar-link">
                  查看Issue →
                </a>
              </div>
            </div>
          </div>
        </template>
      </div>
      <template #footer>
        <div class="ld-modal-footer">
          <NButton v-if="!detailHasIssue && detailLog" size="small" type="primary" @click="createIssue(detailLog?.id)">
            创建问题
          </NButton>
          <NButton size="small" @click="closeDetail">关闭</NButton>
        </div>
      </template>
    </NModal>

    <NModal
      :show="diagOpen"
      preset="card"
      title="执行诊断脚本"
      :style="{ width: '700px', maxWidth: 'calc(100vw - 32px)' }"
      :bordered="false"
      @update:show="(value: boolean) => { if (!value) closeDiagnosis(); }"
    >
      <div id="log-detail-diag-modal" class="ld-diag-body">
        <div class="ld-diag-section">
          <div class="ld-detail-label">选择诊断脚本</div>
          <select v-model="diagSelectedId" class="ld-diag-select" aria-label="选择诊断脚本">
            <option v-for="item in diagMatches" :key="String(item.id)" :value="String(item.id)">
              {{ item.name }} - {{ item.script_description }}
            </option>
          </select>
        </div>
        <div class="ld-diag-section">
          <div class="ld-detail-label">脚本内容：</div>
          <pre class="ld-diag-script">{{ diagScriptText }}</pre>
        </div>
        <div class="ld-diag-section">
          <label class="ld-detail-label" for="log-diag-node-ip">执行节点</label>
          <NInput
            id="log-diag-node-ip"
            v-model:value="diagNodeIp"
            size="small"
            placeholder="节点IP，默认为日志所在主机"
            aria-label="执行节点"
          />
        </div>
        <div v-if="diagResult" class="ld-diag-result">{{ diagResult }}</div>
        <div v-if="diagError" class="ld-diag-error">{{ diagError }}</div>
      </div>
      <template #footer>
        <div class="ld-modal-footer">
          <NButton size="small" @click="closeDiagnosis">关闭</NButton>
          <NButton size="small" type="primary" :disabled="diagExecuting" :loading="diagExecuting" @click="executeDiagnosis">
            执行诊断
          </NButton>
        </div>
      </template>
    </NModal>
  </article>
</template>

<style scoped>
.log-detail-page {
  --ld-fs-11: 11px;
  --ld-fs-12: 12px;
  --ld-fs-13: 13px;
  --ld-fs-14: 14px;
  --ld-fs-16: 16px;
  --ld-fs-24: 24px;
  --ld-fw-600: 600;
  --ld-fw-700: 700;
  --ld-radius-2: 2px;
  --ld-radius-6: 6px;
  --ld-radius-8: 8px;
  --ld-radius-12: 12px;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  width: 100%;
}

.ld-header {
  align-items: center;
  gap: 12px;
}

.ld-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ld-panel {
  padding: 20px;
}

.ld-overview-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 20px;
}

.ld-overview-cell {
  text-align: center;
  min-width: 0;
}

.ld-overview-value {
  font-size: var(--ld-fs-24);
  font-weight: var(--ld-fw-700);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ld-tone-fail {
  color: var(--r);
}

.ld-tone-warn {
  color: var(--y);
}

.ld-tone-timeout {
  color: var(--o);
}

.ld-tone-plain {
  color: var(--t);
}

.ld-overview-label {
  font-size: var(--ld-fs-12);
  color: var(--t2);
  margin-top: 4px;
}

.ld-report-section {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid var(--bd);
}

.ld-report-label {
  font-size: var(--ld-fs-12);
  color: var(--t2);
  margin-bottom: 8px;
}

.ld-report-content {
  margin: 0;
  font-family: monospace;
  font-size: var(--ld-fs-12);
  color: var(--t);
  background: var(--surface-2);
  padding: 12px;
  border-radius: var(--ld-radius-8);
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 200px;
  overflow-y: auto;
}

.ld-tabs {
  display: flex;
  gap: 4px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--bd);
  padding-bottom: 0;
}

.ld-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  color: var(--t2);
  font-size: var(--ld-fs-13);
  cursor: pointer;
}

.ld-tab.active {
  color: var(--c);
  border-bottom-color: var(--c);
  font-weight: var(--ld-fw-600);
}

.ld-tab .tab-count {
  display: inline-block;
  min-width: 22px;
  height: 18px;
  line-height: 18px;
  padding: 0 6px;
  text-align: center;
  background: var(--surface-2);
  border-radius: var(--ld-radius-12);
  font-size: var(--ld-fs-11);
  color: var(--t2);
}

.ld-tab.active .tab-count {
  background: color-mix(in srgb, var(--c) 15%, transparent);
  color: var(--c);
}

.ld-filter-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}

.ld-count-info {
  margin-left: auto;
  color: var(--t2);
  font-size: var(--ld-fs-13);
}

.ld-table-container {
  flex: 1;
  min-height: 0;
}

.ld-empty {
  padding: 40px;
  text-align: center;
  color: var(--t2);
}

.ld-table-area {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ld-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ld-search-wrap {
  width: 220px;
  max-width: 100%;
}

/* 搜索框聚焦效果与全站 filter-input 一致（34px/13px 字、青色边框 + 3px 柔光、无内层 outline） */
.ld-search-wrap :deep(.n-input) {
  --n-height: 34px !important;
  --n-font-size: 13px !important;
  --n-border-focus: 1px solid var(--c) !important;
  --n-box-shadow-focus: 0 0 0 3px color-mix(in srgb, var(--c) 15%, transparent) !important;
}

.ld-search-wrap :deep(.n-input input:focus-visible) {
  outline: none !important;
}

.ld-col-picker {
  min-width: 180px;
}

.ld-col-picker strong {
  display: block;
  margin-bottom: 6px;
  font-size: var(--ld-fs-13);
}

.ld-col-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ld-filter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ld-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--ld-radius-12);
  color: var(--t2);
  font-size: var(--ld-fs-12);
  cursor: pointer;
}

.ld-filter-menu {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 160px;
  max-height: 240px;
  overflow-y: auto;
  padding: 4px;
}

.ld-cell-time {
  white-space: nowrap;
  font-size: var(--ld-fs-12);
  color: var(--t2);
}

.ld-cell-ellipsis {
  display: inline-block;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: middle;
}

.ld-cell-code {
  font-family: monospace;
  font-size: var(--ld-fs-11);
  color: var(--t2);
  white-space: nowrap;
}

.ld-cell-desc {
  display: inline-block;
  max-width: 500px;
  white-space: normal;
  word-break: break-word;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ld-actions-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
}

.ld-modal-body {
  font-size: var(--ld-fs-13);
}

.ld-detail-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 20px;
}

.ld-detail-field {
  min-width: 0;
}

.ld-detail-field-full {
  grid-column: 1 / -1;
}

.ld-detail-label {
  font-size: var(--ld-fs-12);
  color: var(--t2);
  margin-bottom: 4px;
}

.ld-detail-value {
  font-size: var(--ld-fs-13);
  color: var(--t);
  word-break: break-word;
  white-space: pre-wrap;
}

.ld-similar-section {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--bd);
}

.ld-similar-title {
  font-size: var(--ld-fs-13);
  font-weight: var(--ld-fw-600);
  color: var(--t);
  margin-bottom: 8px;
}

.ld-similar-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ld-similar-item {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 12px;
  background: var(--surface-2);
  border-radius: var(--ld-radius-6);
}

.ld-similar-host {
  font-size: var(--ld-fs-12);
  color: var(--t2);
}

.ld-similar-time {
  font-size: var(--ld-fs-12);
  color: var(--t2);
}

.ld-similar-link {
  margin-left: auto;
  color: var(--c);
  font-size: var(--ld-fs-12);
  text-decoration: none;
}

.ld-modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.ld-diag-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ld-diag-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ld-diag-select {
  padding: 6px 10px;
  border: 1px solid var(--bd);
  border-radius: var(--ld-radius-6);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--ld-fs-13);
}

.ld-diag-script {
  margin: 0;
  padding: 10px 12px;
  background: var(--surface-2);
  border-radius: var(--ld-radius-6);
  font-family: monospace;
  font-size: var(--ld-fs-12);
  color: var(--t);
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 200px;
  overflow-y: auto;
}

.ld-diag-result {
  padding: 10px 12px;
  background: color-mix(in srgb, var(--g) 12%, transparent);
  border-radius: var(--ld-radius-6);
  color: var(--t);
  font-family: monospace;
  font-size: var(--ld-fs-12);
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 260px;
  overflow-y: auto;
}

.ld-diag-error {
  padding: 10px 12px;
  background: color-mix(in srgb, var(--r) 10%, transparent);
  border-radius: var(--ld-radius-6);
  color: var(--r);
  font-size: var(--ld-fs-13);
  white-space: pre-wrap;
  word-break: break-all;
}

@media (max-width: 1000px) {
  .ld-overview-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .ld-detail-grid {
    grid-template-columns: 1fr;
  }
}
</style>

<style>
.log-detail-page :is(.n-input, .n-input-number, .n-base-selection),
#log-detail-info-modal :is(.n-input, .n-input-number, .n-base-selection),
#log-detail-diag-modal :is(.n-input, .n-input-number, .n-base-selection) {
  --n-border: 1px solid var(--input-border) !important;
  --n-border-hover: 1px solid var(--input-border-hover) !important;
  --n-border-focus: 1px solid var(--primary) !important;
  --n-border-active: 1px solid var(--primary) !important;
  --n-border-disabled: 1px solid var(--input-border) !important;
}

:root:not([data-theme='light']) .log-detail-page :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) #log-detail-info-modal :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) #log-detail-diag-modal :is(.n-input, .n-input-number, .n-base-selection) {
  --n-color: var(--surface-2) !important;
  --n-color-hover: var(--surface-2) !important;
  --n-color-focus: var(--surface-2) !important;
}
</style>
