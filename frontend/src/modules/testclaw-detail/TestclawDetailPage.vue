<script setup lang="ts">
/**
 * TestclawDetailPage.vue — AI 运维详情页（testclaw-detail）
 *
 * 迁移自旧 `Web_UI/pages/testclaw-detail.js`（6216 行）与 `Web_UI/app.html` 的
 * `#page-testclaw-detail`（129–192 行）。职责：页头/信息卡/环境上下文/CSC 原始输出/
 * 错误提示/审核操作栏/异常表格外壳/批量关闭/确认/重跑弹窗编排与生命周期桥接。
 * 口径：纯逻辑与表格单元格 HTML 走 `testclawPageModel.ts`；接口统一 `api/testclaw.ts`
 * 的 `tcRequest`；待办/下发/批次/异常详情/重跑弹窗由并行组件提供，本页只开合与重载。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { NButton } from 'naive-ui';
import { ArrowLeft, RefreshCw } from 'lucide-vue-next';
import { tcRequest, tcResultPath } from '../../api/testclaw';
import { asRec, asStr } from './tcTypes';
import type { TcRec } from './tcTypes';
import { TC_COLUMNS_DEFAULT, TC_DETAIL_PAGE_SIZE } from './testclawDetailModel';
import TestclawAnomalyModal from './TestclawAnomalyModal.vue';
import TestclawBatchHistoryModal from './TestclawBatchHistoryModal.vue';
import TestclawDispatchModal from './TestclawDispatchModal.vue';
import TestclawPendingModal from './TestclawPendingModal.vue';
import TestclawRerunModal from './TestclawRerunModal.vue';
import {
  TC_RERUN_REFRESH_DELAY,
  tcApiFailText,
  tcApplyRestoreState,
  tcBarStats,
  tcBatchIdFromParams,
  tcBulkCloseConfirmText,
  tcBulkCloseIds,
  tcBulkCloseOutcome,
  tcBulkClosePayload,
  tcColumnFilterLabels,
  tcColumnFilterOptions,
  tcConfirmNext,
  tcConfirmParse,
  tcCscRawVm,
  tcDetailQuery,
  tcDispatchPreviewItems,
  tcEmptyActionCatalog,
  tcEnhanceRows,
  tcEnvFields,
  tcEnvToggleText,
  tcErrorMsgVm,
  tcFindBatch,
  tcGetRowValue,
  tcHasClosableRows,
  tcHeaderCheckboxState,
  tcHeaderInfo,
  tcParseActionCatalog,
  tcParseBatches,
  tcParseCorrections,
  tcParseDetailResponse,
  tcParseReviews,
  tcPendingLists,
  tcPickLastBatch,
  tcPickSessionThreadId,
  tcPruneSelectionIds,
  tcRenderCellHtml,
  tcRenderCheckboxCellHtml,
  tcRenderOpsCellHtml,
  tcResetSmartTableHost,
  tcRerunMissingIdText,
  tcRerunSuccessToast,
  tcReviewBarVm,
  tcShouldRunRerunRefresh,
  tcShouldScheduleRerunRefresh,
  tcTableColumns,
  tcTakeTableState,
  tcTogglePageSelection,
  tcSummaryBarSegments,
  tcSummaryVm,
} from './testclawPageModel';
import type { TcBarButton, TcRerunMode, TcSmartTableStateLike, TcTableState } from './testclawPageModel';

interface TcSmartTableInstance extends TcSmartTableStateLike {
  serverSide?: boolean;
  _data?: TcRec[];
  _serverTotal?: number;
  render: () => void;
  getFilteredData?: () => TcRec[];
  goPage?: (page: number) => Promise<unknown> | void;
  clearAllFilters?: (skipLoad?: boolean) => void;
}

interface TcTableHost extends HTMLElement {
  options?: Record<string, unknown>;
  dfxRefresh?: () => void;
  table?: TcSmartTableInstance | null;
}

interface TcDetailWindow extends Window {
  loadTestclawDetailInfo?: () => Promise<void>;
  confirmTestclawDetail?: () => Promise<void>;
  tcRerunInspection?: () => void;
  tcOpenAiSession?: () => Promise<void>;
  tcToggleEnvDetails?: () => void;
  openAnomalyDetailModal?: (anomalyId: unknown) => void;
  tcOpenBatchFromUrl?: () => Promise<void>;
}

interface TcAnomalyPageParams {
  page?: number;
  limit?: number;
  search?: string;
  sortColumn?: string;
  sortDirection?: string;
  filters?: Record<string, unknown>;
}

interface TcAnomalyPageResult {
  data: TcRec[];
  total: number;
}

type TcTableStateKind = 'idle' | 'loading' | 'missing' | 'error' | 'table';

const TABLE_MOUNT_RETRY_MS = 50;
const TABLE_MOUNT_MAX_ATTEMPTS = 120;
const JUMP_MAX_POLLS = 60;
const JUMP_POLL_MS = 100;
const JUMP_HIGHLIGHT_MS = 3000;

const BUCKET_COLORS: Record<string, string> = {
  r: 'var(--r)',
  y: 'var(--y)',
  b: 'var(--b)',
  g: 'var(--g)',
  pl: 'var(--pl)',
};

const tableHost = ref<HTMLElement | null>(null);
/** 详情页被激活时才挂载 SmartTable，避免页面缓存里未激活的隐藏实例 8 秒后报「表格配置未就绪」 */
const tableMounted = ref(false);
const resultId = ref('');
const detail = shallowRef<TcRec | null>(null);
const anomalies = shallowRef<TcRec[]>([]);
const allAnomalies = shallowRef<TcRec[] | null>(null);
const total = ref(0);
const summary = shallowRef<TcRec | null>(null);
const filterOptions = shallowRef<TcRec>({});
const stats = shallowRef<TcRec | null>(null);
const reviews = shallowRef<Record<string, TcRec[]>>({});
const corrections = shallowRef<Record<string, TcRec>>({});
const actionCatalog = shallowRef<TcRec | null>(null);
const batches = shallowRef<TcRec[]>([]);
const lastBatch = shallowRef<TcRec | null>(null);
const reviewSession = shallowRef<TcRec | null>(null);
const selected = shallowRef<Set<string>>(new Set<string>());
const bulkMode = ref(false);
const envOpen = ref(false);
const cscExpanded = ref(false);
const tableState = ref<TcTableStateKind>('idle');
const tableError = ref('');

const anomalyShow = ref(false);
const anomalyItem = shallowRef<TcRec | null>(null);
const pendingShow = ref(false);
const dispatchShow = ref(false);
const batchShow = ref(false);
const batchInitialId = ref<string | null>(null);
const rerunShow = ref(false);

let active = false;
let stateGen = 0;
let detailSeq = 0;
let anomalySeq = 0;
let smartTable: TcSmartTableInstance | null = null;
let restoreState: TcTableState | null = null;
let rerunRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let headerSyncTimer: ReturnType<typeof setTimeout> | null = null;
let tableMountTimer: ReturnType<typeof setInterval> | null = null;
let tableMountAttempts = 0;
let jumpSeq = 0;
let jumpTimers: ReturnType<typeof setTimeout>[] = [];
let allAnomaliesPromise: Promise<TcRec[] | null> | null = null;
const wrappedInstances = new WeakSet<TcSmartTableInstance>();

const rows = computed<TcRec[]>(() => allAnomalies.value ?? anomalies.value);

/** 弹窗 props 需要 `Record<string, TcRec>`（最新一条审核），老地图是数组形式 */
const reviewsFlat = computed<Record<string, TcRec>>(() => {
  const out: Record<string, TcRec> = {};
  for (const [key, list] of Object.entries(reviews.value)) {
    if (!Array.isArray(list) || !list.length) continue;
    out[key] = list[list.length - 1];
  }
  return out;
});

const header = computed(() => tcHeaderInfo(detail.value));
const summaryVm = computed(() => tcSummaryVm(detail.value, stats.value));
const barSegments = computed(() => tcSummaryBarSegments(summaryVm.value.buckets));
const envFields = computed(() => tcEnvFields(detail.value));
const envShow = computed(() => envFields.value.length > 0);
const envToggleText = computed(() => tcEnvToggleText(envOpen.value));
const cscVm = computed(() => tcCscRawVm(detail.value));
const cscText = computed(() => (cscExpanded.value ? cscVm.value.raw : cscVm.value.preview));
const errorVm = computed(() => tcErrorMsgVm(detail.value));
const barStats = computed(() => tcBarStats({
  summary: summary.value,
  rows: rows.value,
  reviews: reviews.value,
  corrections: corrections.value,
}));
const barVm = computed(() => tcReviewBarVm({
  summary: summary.value,
  rows: rows.value,
  reviews: reviews.value,
  corrections: corrections.value,
  batches: batches.value,
  bulkMode: bulkMode.value,
  selectedCount: selected.value.size,
}));
const historyProgress = computed(() => barVm.value.history.progress);
const historyLinkText = computed(() => barVm.value.history.linkText);
const barEmptyText = computed(() => {
  if (barVm.value.buttons.length || historyProgress.value || historyLinkText.value) return '';
  return barVm.value.emptyText;
});

function toast(text: string, type = 'info'): void {
  window.showToast?.(text, type);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function bucketColor(cls: string): string {
  return BUCKET_COLORS[cls] || 'var(--t2)';
}

function barButtonType(kind: TcBarButton['kind']): 'default' | 'primary' | 'error' {
  if (kind === 'primary') return 'primary';
  if (kind === 'danger') return 'error';
  return 'default';
}

function isCurrent(seq: number): boolean {
  return active && seq === detailSeq;
}

function findAnomaly(anomalyId: unknown): TcRec | null {
  return rows.value.find(a => asStr(a.id) === asStr(anomalyId)) || null;
}

function pruneSelection(): void {
  selected.value = tcPruneSelectionIds(selected.value, rows.value, reviews.value);
}

function clearRerunTimer(): void {
  if (rerunRefreshTimer) {
    clearTimeout(rerunRefreshTimer);
    rerunRefreshTimer = null;
  }
}

function clearHeaderSync(): void {
  if (headerSyncTimer) {
    clearTimeout(headerSyncTimer);
    headerSyncTimer = null;
  }
}

function clearTableMountTimer(): void {
  if (tableMountTimer) {
    clearInterval(tableMountTimer);
    tableMountTimer = null;
  }
  tableMountAttempts = 0;
}

function clearJumpTimers(): void {
  for (const timer of jumpTimers) clearTimeout(timer);
  jumpTimers = [];
}

function scheduleJumpTimer(fn: () => void, ms: number): void {
  const timer = setTimeout(() => {
    jumpTimers = jumpTimers.filter(item => item !== timer);
    fn();
  }, ms);
  jumpTimers.push(timer);
}

/** 当前页数据：SmartTable 已挂载时以它持有的当前页为准（批量关闭只作用当前页） */
function pageRows(): TcRec[] {
  if (smartTable && smartTable.serverSide && Array.isArray(smartTable._data)) return smartTable._data;
  return anomalies.value;
}

function toggleEnv(): void {
  envOpen.value = !envOpen.value;
}

function backToOps(): void {
  window.switchPage?.('ops');
}

function openRerun(): void {
  if (!resultId.value) {
    toast(tcRerunMissingIdText(), 'error');
    return;
  }
  rerunShow.value = true;
}

function openBatchHistory(initialBatchId: string | null = null): void {
  batchInitialId.value = initialBatchId;
  batchShow.value = true;
}

function buildTableOptions(data: TcRec[]): Record<string, unknown> {
  const columns = tcTableColumns().map(col => {
    const def: Record<string, unknown> = {
      key: col.key,
      label: col.label,
      width: col.width,
      sortable: col.sortable,
      filterable: col.filterable,
      filterType: col.filterType,
      getValue: (row: TcRec): string | number => tcGetRowValue(row, col.key),
    };
    if (col.filterable && col.filterType !== 'text') {
      def.getOptions = (): string[] => tcColumnFilterOptions(col.key, filterOptions.value).slice();
    }
    const labels = tcColumnFilterLabels(col.key);
    if (labels) def.filterLabels = labels;
    return def;
  });
  return {
    containerId: 'tc-detail-groups',
    columns,
    data,
    serverSide: true,
    onPageChange: loadAnomalyPage,
    pageSize: TC_DETAIL_PAGE_SIZE,
    pageSizeOptions: [20, 50, 100, 200, 500],
    fillContainer: true,
    fitContent: true,
    defaultVisibleColumns: TC_COLUMNS_DEFAULT,
    storageKey: 'tc_visible_columns_v3',
    showIndex: true,
    rowKey: 'pid',
    showCheckboxColumn: bulkMode.value,
    renderCheckboxCell: (row: TcRec): string => tcRenderCheckboxCellHtml(row, reviews.value, selected.value),
    onCheckboxHeaderClick: (checked: boolean): void => {
      togglePageSelection(checked);
    },
    renderCell: (row: TcRec, col: { key?: string }): string => tcRenderCellHtml(row, asStr(col.key), reviews.value),
  };
}

function syncHeaderCheckbox(): void {
  const container = document.getElementById('tc-detail-groups');
  if (!container) return;
  const headerBox = container.querySelector<HTMLInputElement>('input.st-checkbox-header');
  if (!headerBox) return;
  const state = tcHeaderCheckboxState(pageRows(), selected.value, reviews.value);
  headerBox.checked = state.checked;
  headerBox.indeterminate = state.indeterminate;
}

function onProblemCheckChange(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  if (!target.classList.contains('st-checkbox')) return;
  const pid = target.dataset.pid;
  if (!pid) return;
  const next = new Set<string>(selected.value);
  if (target.checked) next.add(pid);
  else next.delete(pid);
  selected.value = next;
  syncHeaderCheckbox();
}

function togglePageSelection(checked: boolean): void {
  selected.value = tcTogglePageSelection(selected.value, pageRows(), reviews.value, checked);
  if (smartTable) smartTable.render();
  syncHeaderCheckbox();
}

function patchTcTableExtras(): void {
  const container = document.getElementById('tc-detail-groups');
  if (!container) return;
  // 勾选事件委托在容器上：render() 每次重建 innerHTML，绑在行/输入框上会丢
  if (!container.dataset.tcBulkBound) {
    container.dataset.tcBulkBound = '1';
    container.addEventListener('change', onProblemCheckChange);
  }
  // 全选框由 SmartTable 在渲染时插入，同步与异步各对齐一次
  syncHeaderCheckbox();
  clearHeaderSync();
  headerSyncTimer = setTimeout(() => {
    headerSyncTimer = null;
    syncHeaderCheckbox();
  }, 0);
  const table = container.querySelector('table');
  if (!table) return;
  // 幂等保护：操作列已注入则跳过（避免重复按钮）
  if (table.querySelector('thead th[data-ops-col]')) return;

  const headRow = table.querySelector('thead tr');
  if (headRow) {
    const pickerTh = headRow.querySelector('th[title="列设置"]');
    const opsTh = document.createElement('th');
    opsTh.setAttribute('data-ops-col', '1');
    opsTh.style.cssText = 'width:80px;cursor:default';
    opsTh.textContent = '操作';
    if (pickerTh) headRow.insertBefore(opsTh, pickerTh);
    else headRow.appendChild(opsTh);
  }

  const pageSize = smartTable?.pageSize || TC_DETAIL_PAGE_SIZE;
  const currentPage = smartTable?.currentPage || 1;
  const pageData = smartTable
    ? (smartTable.serverSide
        ? (smartTable._data || [])
        : (smartTable.getFilteredData
            ? smartTable.getFilteredData().slice((currentPage - 1) * pageSize, currentPage * pageSize)
            : anomalies.value))
    : anomalies.value;
  const catalog = actionCatalog.value ?? tcEmptyActionCatalog();
  const trs = table.querySelectorAll('tbody tr');
  trs.forEach((tr, idx) => {
    if (idx >= pageData.length) return;
    const item = pageData[idx];
    if (!item) return;
    if (item.id !== undefined && item.id !== null) tr.setAttribute('data-tc-anomaly-id', asStr(item.id));
    if (tr.querySelector('td[data-ops-col]')) return;
    const tpl = document.createElement('template');
    tpl.innerHTML = tcRenderOpsCellHtml(item, reviews.value, corrections.value, catalog);
    const opsTd = tpl.content.firstElementChild;
    if (!opsTd) return;
    const lastTd = tr.lastElementChild;
    if (lastTd && (lastTd.textContent || '').trim() === '') tr.insertBefore(opsTd, lastTd);
    else tr.appendChild(opsTd);
  });
}

function wrapRender(inst: TcSmartTableInstance): void {
  if (wrappedInstances.has(inst)) return;
  wrappedInstances.add(inst);
  const orig = inst.render.bind(inst);
  inst.render = (): void => {
    orig();
    patchTcTableExtras();
  };
}

function tryMountSmartTable(): boolean {
  const host = tableHost.value as TcTableHost | null;
  if (!host || typeof host.dfxRefresh !== 'function') return false;
  host.dfxRefresh();
  const inst = host.table || null;
  if (!inst) return false;
  smartTable = inst;
  wrapRender(inst);
  tcApplyRestoreState(inst, restoreState);
  restoreState = null;
  if (bulkMode.value) inst.showIndex = true;
  inst._serverTotal = total.value;
  inst.render();
  return true;
}

/** 等自定义元素挂载完成后再重建 SmartTable（旧实现同步 new SmartTable；新实现组件挂载是异步的） */
function startSmartTableMountRetry(): void {
  if (tableMountTimer) return;
  tableMountAttempts = 0;
  tableMountTimer = setInterval(() => {
    tableMountAttempts++;
    if (!active) {
      clearTableMountTimer();
      return;
    }
    const host = tableHost.value as TcTableHost | null;
    if (host) host.options = buildTableOptions(tcEnhanceRows(anomalies.value));
    if (tryMountSmartTable()) {
      clearTableMountTimer();
      tableError.value = '';
      tableState.value = 'table';
      return;
    }
    if (tableMountAttempts >= TABLE_MOUNT_MAX_ATTEMPTS) {
      clearTableMountTimer();
      const message = '结果表格组件未就绪，请点击刷新重试';
      tableState.value = 'error';
      tableError.value = message;
      toast(message, 'error');
    }
  }, TABLE_MOUNT_RETRY_MS);
}

function renderSmartTable(): void {
  const container = document.getElementById('tc-detail-groups');
  if (!container) return;
  pruneSelection();
  const enhanced = tcEnhanceRows(anomalies.value);
  if (smartTable) {
    smartTable._data = enhanced;
    smartTable._serverTotal = total.value;
    smartTable.showCheckboxColumn = bulkMode.value;
    tcApplyRestoreState(smartTable, restoreState);
    restoreState = null;
    if (bulkMode.value) smartTable.showIndex = true;
    smartTable.render();
    return;
  }
  const host = tableHost.value as TcTableHost | null;
  if (!host) return;
  host.options = buildTableOptions(enhanced);
  if (tryMountSmartTable()) {
    clearTableMountTimer();
    tableError.value = '';
    tableState.value = 'table';
    return;
  }
  startSmartTableMountRetry();
}

async function loadAnomalyPage(params: TcAnomalyPageParams): Promise<TcAnomalyPageResult> {
  const id = resultId.value;
  if (!id) return { data: [], total: 0 };
  const seq = ++anomalySeq;
  const qs = new URLSearchParams({
    page: String(params.page || 1),
    limit: String(params.limit || TC_DETAIL_PAGE_SIZE),
  });
  if (params.search) qs.set('search', params.search);
  if (params.sortColumn) {
    qs.set('sortColumn', params.sortColumn);
    qs.set('sortDirection', params.sortDirection || 'asc');
  }
  if (params.filters && Object.keys(params.filters).length) {
    qs.set('filters', JSON.stringify(params.filters));
  }
  const query: Record<string, string> = {};
  qs.forEach((value, key) => {
    query[key] = value;
  });
  try {
    const resp = await tcRequest('GET', tcResultPath(id), undefined, { query });
    if (!active || seq !== anomalySeq) return { data: anomalies.value, total: total.value };
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const parsed = tcParseDetailResponse(resp.data);
    if (parsed.hasData) {
      detail.value = parsed.data;
      if (parsed.summary) summary.value = parsed.summary;
      if (Object.keys(parsed.filterOptions).length) filterOptions.value = parsed.filterOptions;
    }
    anomalies.value = parsed.anomalies;
    total.value = parsed.total;
    pruneSelection();
    return { data: anomalies.value, total: total.value };
  } catch (error) {
    if (!active || seq !== anomalySeq) return { data: anomalies.value, total: total.value };
    toast('加载运维结果失败：' + errorText(error), 'error');
    anomalies.value = [];
    total.value = 0;
    return { data: [], total: 0 };
  }
}

async function ensureAllAnomalies(): Promise<TcRec[] | null> {
  if (allAnomalies.value) return allAnomalies.value;
  if (allAnomaliesPromise) return allAnomaliesPromise;
  const gen = stateGen;
  const id = resultId.value;
  if (!id) return null;
  allAnomaliesPromise = (async (): Promise<TcRec[] | null> => {
    try {
      const resp = await tcRequest('GET', tcResultPath(id), undefined, { query: { t: Date.now() } });
      if (gen !== stateGen || !active) return null;
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const parsed = tcParseDetailResponse(resp.data);
      allAnomalies.value = parsed.anomalies;
      return parsed.anomalies;
    } catch (error) {
      if (gen !== stateGen || !active) return null;
      toast('加载全部问题失败：' + errorText(error), 'error');
      return null;
    }
  })();
  try {
    return await allAnomaliesPromise;
  } finally {
    allAnomaliesPromise = null;
  }
}

async function loadReviews(seq: number): Promise<void> {
  const id = resultId.value;
  if (!id) return;
  try {
    const resp = await tcRequest('GET', tcResultPath(id, '/reviews'), undefined, { query: { t: Date.now() } });
    if (!isCurrent(seq)) return;
    if (resp.status === 304) return;
    if (!resp.ok) {
      console.warn('[testclaw-detail] 加载审核记录失败：HTTP ' + resp.status);
      reviews.value = {};
      toast('加载审核记录失败：HTTP ' + resp.status, 'error');
      return;
    }
    reviews.value = tcParseReviews(resp.data);
  } catch (error) {
    if (!isCurrent(seq)) return;
    console.warn('[testclaw-detail] 加载审核记录失败：' + errorText(error));
    reviews.value = {};
    toast('加载审核记录失败：' + errorText(error), 'error');
  }
}

async function loadCorrections(seq: number): Promise<void> {
  const id = resultId.value;
  if (!id) return;
  try {
    const resp = await tcRequest('GET', tcResultPath(id, '/corrections'));
    if (!isCurrent(seq)) return;
    if (!resp.ok) {
      console.warn('[testclaw-detail] 加载纠正记录失败：HTTP ' + resp.status);
      toast('加载纠正记录失败：HTTP ' + resp.status, 'error');
    }
    corrections.value = resp.ok ? tcParseCorrections(resp.data) : {};
  } catch (error) {
    if (!isCurrent(seq)) return;
    console.warn('[testclaw-detail] 加载纠正记录失败：' + errorText(error));
    corrections.value = {};
    toast('加载纠正记录失败：' + errorText(error), 'error');
  }
}

async function loadActionCatalog(seq: number): Promise<void> {
  if (actionCatalog.value) return;
  try {
    const resp = await tcRequest('GET', '/api/testclaw/actions');
    if (!isCurrent(seq)) return;
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    if (!Array.isArray(asRec(resp.data).actions)) throw new Error('动作目录格式异常');
    actionCatalog.value = tcParseActionCatalog(resp.data);
  } catch (error) {
    if (!isCurrent(seq)) return;
    toast('动作清单加载失败：' + errorText(error), 'error');
  }
}

async function loadLastBatch(seq: number): Promise<void> {
  const id = resultId.value;
  if (!id) return;
  try {
    const resp = await tcRequest('GET', tcResultPath(id, '/batches'));
    if (!isCurrent(seq)) return;
    if (!resp.ok) {
      console.warn('[testclaw-detail] 加载批次记录失败：HTTP ' + resp.status);
      toast('加载批次记录失败：HTTP ' + resp.status, 'error');
      batches.value = [];
      lastBatch.value = null;
      return;
    }
    batches.value = tcParseBatches(resp.data);
    lastBatch.value = tcPickLastBatch(batches.value);
  } catch (error) {
    if (!isCurrent(seq)) return;
    console.warn('[testclaw-detail] 加载批次记录失败：' + errorText(error));
    batches.value = [];
    lastBatch.value = null;
    toast('加载批次记录失败：' + errorText(error), 'error');
  }
}

async function openBatchFromUrl(): Promise<void> {
  const batchId = tcBatchIdFromParams(window.getPageParams?.('testclaw-detail') || {});
  if (!batchId) return;
  const batch = tcFindBatch(batches.value, batchId);
  if (!batch) return;
  openBatchHistory(String(batchId));
}

/** 全量重载：detail → reviews → corrections → 动作目录 → 批次 → 表格 → 批次 URL */
async function loadDetail(): Promise<void> {
  const id = resultId.value;
  if (!id) return;
  const seq = ++detailSeq;
  restoreState = tcTakeTableState(smartTable);
  try {
    const query = { ...tcDetailQuery(restoreState), t: Date.now() };
    const resp = await tcRequest('GET', tcResultPath(id), undefined, { query });
    if (!isCurrent(seq)) return;
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const parsed = tcParseDetailResponse(resp.data);
    if (!parsed.hasData) {
      tableState.value = 'error';
      tableError.value = '获取详情失败';
      toast('获取详情失败', 'error');
      return;
    }
    detail.value = parsed.data;
    anomalies.value = parsed.anomalies;
    total.value = parsed.total;
    summary.value = parsed.summary;
    allAnomalies.value = null;
    filterOptions.value = parsed.filterOptions;
    stats.value = parsed.stats;
    cscExpanded.value = false;
    pruneSelection();
    if (anomalyShow.value && anomalyItem.value) {
      const next = findAnomaly(anomalyItem.value.id);
      if (next) anomalyItem.value = next;
    }
    await loadReviews(seq);
    if (!isCurrent(seq)) return;
    await loadCorrections(seq);
    if (!isCurrent(seq)) return;
    await loadActionCatalog(seq);
    if (!isCurrent(seq)) return;
    await loadLastBatch(seq);
    if (!isCurrent(seq)) return;
    renderSmartTable();
    if (smartTable) tableState.value = 'table';
    await openBatchFromUrl();
  } catch (error) {
    if (!isCurrent(seq)) return;
    const message = '加载详情失败: ' + errorText(error);
    tableState.value = 'error';
    tableError.value = message;
    toast(message, 'error');
  }
}

async function confirmDetail(): Promise<void> {
  const id = resultId.value;
  if (!id) return;
  if (!window.confirm('确认此运维记录的问题已处理？')) return;
  try {
    const resp = await tcRequest('PATCH', tcResultPath(id, '/confirm'), { confirmed: 1 });
    const out = tcConfirmParse(resp.ok, resp.status, resp.data);
    if (!out.success) {
      toast(out.error, 'error');
      return;
    }
    toast('确认成功', 'success');
    const next = tcConfirmNext(detail.value);
    if (next) detail.value = next;
  } catch (error) {
    toast('确认失败: ' + errorText(error), 'error');
  }
}

async function openAiSession(): Promise<void> {
  let threadId = tcPickSessionThreadId(lastBatch.value, reviewSession.value);
  if (!threadId) {
    try {
      const resp = await tcRequest('GET', tcResultPath(resultId.value, '/review-session'));
      const data = asRec(resp.data);
      if (!resp.ok || !data.success) throw new Error(asStr(data.message) || '解析审核会话失败');
      reviewSession.value = data;
      threadId = tcPickSessionThreadId(lastBatch.value, reviewSession.value);
    } catch (error) {
      toast('解析会话失败：' + errorText(error), 'error');
      return;
    }
  }
  if (!threadId) {
    toast('本次检查还没有 AI 会话，下发处理后可在会话里查看', 'info');
    return;
  }
  const url = window.thSessionUrl
    ? window.thSessionUrl(threadId)
    : `#ai-assistant?tab=runtime&thread=${encodeURIComponent(threadId)}`;
  window.open(url, '_blank', 'noopener');
}

async function openPendingList(): Promise<void> {
  const all = await ensureAllAnomalies();
  if (!all) return;
  const lists = tcPendingLists(all, reviews.value);
  if (!lists.pending.length && !lists.undelivered.length) {
    toast('没有待审核的异常', 'warning');
    return;
  }
  pendingShow.value = true;
}

async function openDispatchPreview(): Promise<void> {
  const all = await ensureAllAnomalies();
  if (!all) return;
  if (!tcDispatchPreviewItems(all, reviews.value, corrections.value).length) {
    toast('没有可下发的审核记录、纠正或动作', 'warning');
    return;
  }
  dispatchShow.value = true;
}

interface TcPositionResult {
  matched: boolean;
  page: number;
}

/** 旧 tcJumpToProblem：按 /position 返回的页码翻页，再找到行高亮滚动 */
async function jumpToProblem(anomalyId: unknown): Promise<void> {
  batchShow.value = false;
  batchInitialId.value = null;
  const key = asStr(anomalyId);
  const t = smartTable;
  if (!t) {
    toast('结果列表还没加载完，稍后再试', 'info');
    return;
  }
  const seq = ++jumpSeq;
  clearJumpTimers();
  const askPosition = async (withState: boolean): Promise<TcPositionResult> => {
    const qs = new URLSearchParams({ limit: String(t.pageSize || TC_DETAIL_PAGE_SIZE) });
    if (withState) {
      if (t.textSearch) qs.set('search', t.textSearch);
      if (t.sortColumn) {
        qs.set('sortColumn', t.sortColumn);
        qs.set('sortDirection', t.sortDirection || 'asc');
      }
      const filters = t.columnFilters || {};
      if (Object.keys(filters).length) qs.set('filters', JSON.stringify(filters));
    }
    const query: Record<string, string> = {};
    qs.forEach((value, k) => {
      query[k] = value;
    });
    const resp = await tcRequest(
      'GET',
      tcResultPath(resultId.value, '/anomalies/' + encodeURIComponent(key) + '/position'),
      undefined,
      { query },
    );
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const rec = asRec(resp.data);
    return { matched: !!rec.matched, page: Number(rec.page) || 1 };
  };
  const hasFilterState = !!t.textSearch || !!t.sortColumn || Object.keys(t.columnFilters || {}).length > 0;
  try {
    let pos = await askPosition(true);
    if (!active || seq !== jumpSeq) return;
    let clearedFilters = false;
    if (!pos.matched && hasFilterState) {
      if (typeof t.clearAllFilters === 'function') t.clearAllFilters(true);
      clearedFilters = true;
      pos = await askPosition(false);
      if (!active || seq !== jumpSeq) return;
    }
    if (!pos.matched) {
      toast(`结果列表里没有问题 #${key}（可能已被删除或不属于本次运维）`, 'info');
      return;
    }
    const page = pos.page || 1;
    if (page !== (t.currentPage || 1) || clearedFilters) {
      if (typeof t.goPage === 'function') await t.goPage(page);
    }
    if (!active || seq !== jumpSeq) return;
    scheduleJumpTimer(() => paintJumpRow(seq, key, page, 0), 0);
  } catch (error) {
    if (active && seq === jumpSeq) toast('定位失败：' + errorText(error), 'error');
  }
}

function paintJumpRow(seq: number, key: string, page: number, attempt: number): void {
  if (!active || seq !== jumpSeq) return;
  const container = document.getElementById('tc-detail-groups');
  let target: HTMLElement | null = null;
  if (container) {
    const candidates = container.querySelectorAll<HTMLElement>('tr[data-tc-anomaly-id]');
    for (const row of candidates) {
      if (row.getAttribute('data-tc-anomaly-id') === key) {
        target = row;
        break;
      }
    }
  }
  if (!target) {
    if (attempt < JUMP_MAX_POLLS) {
      scheduleJumpTimer(() => paintJumpRow(seq, key, page, attempt + 1), JUMP_POLL_MS);
    } else {
      toast(`已切到第 ${page} 页，但没找到问题 #${key} 所在行`, 'warning');
    }
    return;
  }
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.remove('tc-jump-highlight');
  void target.offsetWidth;
  target.classList.add('tc-jump-highlight');
  const row = target;
  scheduleJumpTimer(() => {
    if (active && seq === jumpSeq) row.classList.remove('tc-jump-highlight');
  }, JUMP_HIGHLIGHT_MS);
}

async function openAnomalyDetailModal(anomalyId: unknown): Promise<void> {
  const item = findAnomaly(anomalyId);
  if (!item) {
    toast('未找到该项记录', 'error');
    return;
  }
  // 旧 tcCloseOtherWindows：打开异常详情前关闭待审/批次历史弹窗，避免多层叠加
  pendingShow.value = false;
  batchShow.value = false;
  batchInitialId.value = null;
  anomalyItem.value = item;
  anomalyShow.value = true;
  const seq = detailSeq;
  await loadReviews(seq);
  if (!isCurrent(seq)) return;
  await loadCorrections(seq);
  if (!isCurrent(seq)) return;
  const fresh = findAnomaly(anomalyId);
  if (fresh) anomalyItem.value = fresh;
}

function enterBulkCloseMode(): void {
  bulkMode.value = true;
  selected.value = new Set<string>();
  if (smartTable) {
    smartTable.showCheckboxColumn = true;
    smartTable.render();
  }
}

function exitBulkCloseMode(): void {
  bulkMode.value = false;
  selected.value = new Set<string>();
  if (smartTable) {
    smartTable.showCheckboxColumn = false;
    smartTable.render();
  }
}

async function bulkCloseSelected(): Promise<void> {
  const ids = tcBulkCloseIds(selected.value);
  if (!ids.length) {
    toast('先勾选要关闭的问题', 'warning');
    return;
  }
  if (!window.confirm(tcBulkCloseConfirmText(ids.length))) return;
  const id = resultId.value;
  if (!id) return;
  try {
    const resp = await tcRequest('POST', tcResultPath(id, '/anomalies/bulk-close'), tcBulkClosePayload(ids));
    const out = tcBulkCloseOutcome(resp.ok, resp.status, resp.data);
    if (!out.success) {
      toast('批量关闭失败：' + out.error, 'error');
      return;
    }
    if (out.closedIds.length) {
      const next = new Set<string>(selected.value);
      for (const cid of out.closedIds) next.delete(String(cid));
      selected.value = next;
    }
    toast(out.message, out.level);
    await loadDetail();
    // 已经没有可关闭的条目就自动退出勾选模式
    if (!tcHasClosableRows(summary.value, rows.value, reviews.value)) exitBulkCloseMode();
  } catch (error) {
    toast('批量关闭失败：' + errorText(error), 'error');
  }
}

async function redispatchBatch(batchId: number | string): Promise<void> {
  const id = Number(batchId);
  if (!Number.isInteger(id) || id <= 0) return;
  try {
    const resp = await tcRequest('POST', `/api/testclaw/batches/${id}/redispatch`);
    if (resp.ok) {
      const body = asRec(resp.data);
      const merged = Number(body.merged) || 0;
      const totalCount = Number(body.total) || 0;
      toast(merged > 0
        ? `已合并 ${merged} 条新增动作，重新投递（共 ${totalCount} 个动作）`
        : '已重新投递', 'success');
    } else {
      toast(tcApiFailText(resp.data, '重投失败'), 'warning');
    }
  } catch (error) {
    toast('重投异常：' + errorText(error), 'error');
  } finally {
    if (active) await loadDetail();
  }
}

function onBarAction(btn: TcBarButton): void {
  switch (btn.action) {
    case 'open-pending':
      void openPendingList();
      break;
    case 'redispatch':
      void redispatchBatch(btn.batchId);
      break;
    case 'open-dispatch':
      void openDispatchPreview();
      break;
    case 'bulk-close':
      void bulkCloseSelected();
      break;
    case 'exit-bulk':
      exitBulkCloseMode();
      break;
    case 'enter-bulk':
      enterBulkCloseMode();
      break;
    default:
      break;
  }
}

function handleModalChanged(): void {
  void loadDetail();
}

/** 审核/重开/标记处理后的刷新链：detail/reviews/corrections + 全量异常 + 按 id 重开异常弹窗 */
async function handleAnomalyRefresh(): Promise<void> {
  const openId = anomalyShow.value && anomalyItem.value ? asStr(anomalyItem.value.id) : '';
  await loadDetail();
  if (!active || !resultId.value) return;
  const seq = detailSeq;
  await loadReviews(seq);
  if (!isCurrent(seq)) return;
  await loadCorrections(seq);
  if (!isCurrent(seq)) return;
  const all = await ensureAllAnomalies();
  if (!active || seq !== detailSeq) return;
  if (!openId) return;
  const pool = all || rows.value;
  const fresh = pool.find(a => asStr(a.id) === openId) || null;
  if (!fresh) {
    anomalyShow.value = false;
    anomalyItem.value = null;
    return;
  }
  anomalyShow.value = false;
  anomalyItem.value = fresh;
  await nextTick();
  if (!isCurrent(seq)) return;
  anomalyShow.value = true;
}

function handleRerunSuccess(mode: TcRerunMode): void {
  rerunShow.value = false;
  toast(tcRerunSuccessToast(mode), 'success');
  if (!tcShouldScheduleRerunRefresh(mode)) return;
  clearRerunTimer();
  rerunRefreshTimer = setTimeout(() => {
    rerunRefreshTimer = null;
    if (!active) return;
    if (!tcShouldRunRerunRefresh(resultId.value)) return;
    void loadDetail();
  }, TC_RERUN_REFRESH_DELAY);
}

function refresh(): void {
  void loadDetail();
}

function unbindContainerListener(): void {
  const container = document.getElementById('tc-detail-groups');
  if (!container) return;
  if (container.dataset.tcBulkBound) {
    container.removeEventListener('change', onProblemCheckChange);
    delete container.dataset.tcBulkBound;
  }
}

function resetState(): void {
  stateGen++;
  detailSeq++;
  anomalySeq++;
  jumpSeq++;
  clearRerunTimer();
  clearHeaderSync();
  clearTableMountTimer();
  clearJumpTimers();
  smartTable = null;
  restoreState = null;
  allAnomaliesPromise = null;
  detail.value = null;
  anomalies.value = [];
  allAnomalies.value = null;
  total.value = 0;
  summary.value = null;
  filterOptions.value = {};
  stats.value = null;
  reviews.value = {};
  corrections.value = {};
  batches.value = [];
  lastBatch.value = null;
  reviewSession.value = null;
  selected.value = new Set<string>();
  bulkMode.value = false;
  envOpen.value = false;
  cscExpanded.value = false;
  anomalyShow.value = false;
  anomalyItem.value = null;
  pendingShow.value = false;
  dispatchShow.value = false;
  batchShow.value = false;
  batchInitialId.value = null;
  rerunShow.value = false;
  tableState.value = 'idle';
  tableError.value = '';
  const host = tableHost.value as TcTableHost | null;
  tcResetSmartTableHost(host);
  const container = document.getElementById('tc-detail-groups');
  if (container) container.innerHTML = '';
}

function activate(): void {
  active = true;
  tableMounted.value = true;
  resetState();
  const params = window.getPageParams?.('testclaw-detail') || {};
  const id = asStr(params.id);
  if (!id) {
    resultId.value = '';
    tableState.value = 'missing';
    return;
  }
  resultId.value = id;
  tableState.value = 'loading';
  tableError.value = '';
  void loadDetail();
}

function deactivate(): void {
  active = false;
  resetState();
  tableMounted.value = false;
  resultId.value = '';
}

function installBridges(): void {
  const w = window as unknown as TcDetailWindow;
  w.loadTestclawDetailInfo = loadDetail;
  w.confirmTestclawDetail = confirmDetail;
  w.tcRerunInspection = openRerun;
  w.tcOpenAiSession = openAiSession;
  w.tcToggleEnvDetails = toggleEnv;
  w.openAnomalyDetailModal = openAnomalyDetailModal;
  w.tcOpenBatchFromUrl = openBatchFromUrl;
}

function uninstallBridges(): void {
  const w = window as unknown as TcDetailWindow;
  if (w.loadTestclawDetailInfo === loadDetail) delete w.loadTestclawDetailInfo;
  if (w.confirmTestclawDetail === confirmDetail) delete w.confirmTestclawDetail;
  if (w.tcRerunInspection === openRerun) delete w.tcRerunInspection;
  if (w.tcOpenAiSession === openAiSession) delete w.tcOpenAiSession;
  if (w.tcToggleEnvDetails === toggleEnv) delete w.tcToggleEnvDetails;
  if (w.openAnomalyDetailModal === openAnomalyDetailModal) delete w.openAnomalyDetailModal;
  if (w.tcOpenBatchFromUrl === openBatchFromUrl) delete w.tcOpenBatchFromUrl;
}

onMounted(() => {
  installBridges();
  window.addEventListener('testclaw-detail-activate', activate);
  window.addEventListener('testclaw-detail-deactivate', deactivate);
  const pageEl = document.getElementById('page-testclaw-detail');
  if (pageEl && !pageEl.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('testclaw-detail-activate', activate);
  window.removeEventListener('testclaw-detail-deactivate', deactivate);
  unbindContainerListener();
  uninstallBridges();
  active = false;
  tableMounted.value = false;
  resetState();
  resultId.value = '';
});

defineExpose({ activate, deactivate, refresh });
</script>

<template>
  <div class="tc-detail-page">
    <div class="header tc-header" style="margin-bottom:8px;padding-bottom:8px">
      <div>
        <h1>AI 运维详情</h1>
        <p class="sub">
          记录ID: <span id="tc-detail-id">{{ header.idText }}</span> | 环境: <span id="tc-detail-env">{{ header.envName }}</span>
        </p>
      </div>
      <div class="tc-header-btns">
        <NButton size="small" @click="backToOps">
          <template #icon><ArrowLeft :size="14" /></template>
          返回运维页面
        </NButton>
        <NButton size="small" @click="openRerun">
          <template #icon><RefreshCw :size="14" /></template>
          重新执行运维
        </NButton>
        <NButton size="small" @click="openAiSession">查看 AI 会话</NButton>
        <NButton size="small" @click="refresh">
          <template #icon><RefreshCw :size="14" /></template>
          刷新
        </NButton>
        <button
          v-if="!header.confirmed"
          id="tc-confirm-btn"
          type="button"
          class="tc-confirm-btn"
          @click="confirmDetail"
        >✓ 确认记录</button>
      </div>
    </div>

    <div class="control-panel tc-info-card">
      <div class="tc-info-l1">
        <div class="tc-ov-total"><b id="tc-summary-total">{{ summaryVm.total }}</b><i>项检查</i></div>
        <div id="tc-summary-bar" class="tc-ov-bar">
          <span
            v-for="seg in barSegments"
            :key="seg.key"
            class="tc-ov-seg"
            :class="seg.cls"
            :style="{ flex: seg.n }"
          ></span>
        </div>
        <span
          id="tc-detail-status"
          class="tc-status-pill"
          :style="{ color: header.status.color, background: header.status.bg }"
        >{{ header.status.text }}</span>
        <span id="tc-summary-confirm" class="tc-confirm" :style="{ color: summaryVm.confirmColor }">{{ summaryVm.confirmText }}</span>
      </div>
      <div id="tc-summary-legend" class="tc-info-l2">
        <span v-for="b in summaryVm.buckets" :key="b.key" class="tc-ov-leg">
          <span class="dot" :style="{ background: bucketColor(b.cls) }"></span>{{ b.label }}<b>{{ b.n }}</b>
        </span>
      </div>
      <div class="tc-info-l3">
        <div id="tc-info-meta" class="tc-ov-meta">
          <template v-for="(kv, idx) in summaryVm.kv" :key="kv.label + '-' + idx">
            <span v-if="idx > 0" class="tc-ov-dot">·</span>
            <span class="tc-ov-kv" :title="kv.title"><span>{{ kv.label }}</span><em>{{ kv.value }}</em></span>
          </template>
        </div>
        <button
          v-if="envShow"
          id="tc-env-toggle"
          type="button"
          class="tc-ov-envtoggle"
          @click="toggleEnv"
        >{{ envToggleText }}</button>
      </div>
      <div
        v-if="envShow"
        id="tc-env-context-panel"
        class="tc-info-env"
        :style="{ display: envOpen ? 'grid' : 'none' }"
      >
        <div
          v-for="f in envFields"
          :key="f.label"
          class="tc-env-row"
          :class="{ 'tc-env-wide': f.wide }"
        >
          <span class="tc-env-k">{{ f.label }}</span>
          <span class="tc-env-v" :title="f.value">{{ f.value }}</span>
        </div>
      </div>
    </div>

    <div v-if="cscVm.visible" id="tc-csc-raw-panel" style="padding:0 16px">
      <div class="control-panel" style="padding:14px 20px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px">
          <span style="font-size:15px;color:var(--c);font-weight:600">🧾 CSC 定时巡检原始输出</span>
          <div style="display:flex;align-items:center;gap:8px;flex:none">
            <span style="font-size:12px;color:var(--t2)">{{ cscVm.charCount }} 字符</span>
            <button
              v-if="cscVm.isLong"
              id="tc-csc-raw-toggle"
              type="button"
              class="tc-inline-link"
              @click="cscExpanded = !cscExpanded"
            >{{ cscExpanded ? '收起' : '展开全部' }}</button>
          </div>
        </div>
        <pre
          id="tc-csc-raw-pre"
          class="tc-pre"
          :style="{ maxHeight: cscExpanded ? '600px' : (cscVm.isLong ? '240px' : '400px') }"
        >{{ cscText }}</pre>
      </div>
    </div>

    <div v-if="errorVm.visible" id="tc-error-msg-panel" style="padding:0 16px">
      <div class="control-panel" style="padding:14px 20px;border-left:3px solid var(--r)">
        <div style="margin-bottom:8px">
          <span style="font-size:15px;color:var(--r);font-weight:600">⚠️ 失败原因</span>
        </div>
        <pre class="tc-pre tc-pre-error">{{ errorVm.msg }}</pre>
      </div>
    </div>

    <div id="tc-detail-main">
      <div id="tc-action-bar" class="tc-action-bar">
        <h3 style="margin:0;color:var(--c)">AI 运维结果</h3>
        <div id="tc-action-stats" class="tc-action-stats">
          <span
            v-for="s in barStats"
            :key="s.key"
            class="tc-chip"
            :style="{ color: s.color }"
            :title="s.tip"
          ><b>{{ s.n }}</b>{{ s.label }}</span>
        </div>
        <div id="tc-action-btns" class="tc-action-btns">
          <NButton
            v-for="btn in barVm.buttons"
            :id="btn.id"
            :key="btn.id"
            size="small"
            :type="barButtonType(btn.kind)"
            @click="onBarAction(btn)"
          >{{ btn.label }}</NButton>
          <span
            v-if="historyProgress"
            class="tc-batch-progress"
            :title="historyProgress.title"
            :style="{ color: historyProgress.color }"
          >
            {{ historyProgress.text }}
            <NButton
              v-if="historyProgress.redispatchLabel"
              size="tiny"
              @click="redispatchBatch(historyProgress.id)"
            >{{ historyProgress.redispatchLabel }}</NButton>
          </span>
          <button
            v-if="historyLinkText"
            type="button"
            class="tc-batch-link"
            title="查看本结果历次下发记录"
            @click="openBatchHistory()"
          >{{ historyLinkText }}</button>
          <span v-if="barEmptyText" class="tc-bar-empty">{{ barEmptyText }}</span>
        </div>
      </div>
      <div v-if="tableState === 'loading'" class="loading tc-table-state" style="padding:40px;text-align:center">
        <dfx-state data-kind="loading" data-label="加载中..."></dfx-state>
      </div>
      <div v-else-if="tableState === 'missing'" class="empty tc-table-state" style="padding:40px;text-align:center">
        <dfx-state data-kind="empty" data-label="缺少记录ID参数"></dfx-state>
      </div>
      <div v-else-if="tableState === 'error'" class="error tc-table-state" style="padding:40px;text-align:center">
        <dfx-state data-kind="error" data-label="加载失败"></dfx-state>
        <p v-if="tableError" class="tc-table-error">{{ tableError }}</p>
        <NButton size="small" @click="refresh">重试</NButton>
      </div>
      <div id="tc-detail-groups"></div>
      <dfx-smart-table v-if="tableMounted" ref="tableHost"></dfx-smart-table>
    </div>

    <TestclawAnomalyModal
      :show="anomalyShow"
      :result-id="resultId"
      :item="anomalyItem"
      :detail="detail"
      @close="anomalyShow = false"
      @refresh="handleAnomalyRefresh"
    />
    <TestclawPendingModal
      :show="pendingShow"
      :result-id="resultId"
      :anomalies="rows"
      :reviews="reviewsFlat"
      :corrections="corrections"
      :catalog="actionCatalog"
      @close="pendingShow = false"
      @changed="handleModalChanged"
      @open-anomaly="openAnomalyDetailModal"
    />
    <TestclawDispatchModal
      :show="dispatchShow"
      :result-id="resultId"
      :anomalies="rows"
      :reviews="reviewsFlat"
      :corrections="corrections"
      :catalog="actionCatalog"
      @close="dispatchShow = false"
      @dispatched="handleModalChanged"
    />
    <TestclawBatchHistoryModal
      :show="batchShow"
      :result-id="resultId"
      :initial-batch-id="batchInitialId"
      @close="batchShow = false"
      @changed="handleModalChanged"
      @open-anomaly="jumpToProblem"
    />
    <TestclawRerunModal
      :show="rerunShow"
      :result-id="resultId"
      :detail="detail"
      @close="rerunShow = false"
      @success="handleRerunSuccess"
    />
  </div>
</template>

<style scoped>
.tc-detail-page {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: visible;
}

.tc-detail-page > .header,
.tc-detail-page > .control-panel,
.tc-detail-page > #tc-csc-raw-panel,
.tc-detail-page > #tc-error-msg-panel {
  flex: none;
}

.tc-detail-page > #tc-detail-main {
  padding: 16px;
  display: flex;
  flex-direction: column;
  flex: none;
  min-height: 0;
  overflow: visible;
}

#tc-detail-main > .tc-action-bar {
  flex: none;
}

#tc-detail-groups {
  display: flex;
  flex-direction: column;
  flex: none;
  min-height: 0;
  overflow: visible;
}

#tc-detail-groups > :deep(div) {
  flex: none;
}

.tc-header-btns {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.tc-confirm-btn {
  padding: 5px 12px;
  border: 1px solid var(--y);
  border-radius: var(--radius-sm, 6px);
  background: color-mix(in srgb, var(--y) 15%, transparent);
  color: var(--y);
  font-size: var(--fs-13, 13px);
  cursor: pointer;
}

.tc-confirm-btn:hover {
  background: color-mix(in srgb, var(--y) 24%, transparent);
}

.tc-ov-bar .r {
  background: var(--r);
}

.tc-ov-bar .y {
  background: var(--y);
}

.tc-ov-bar .b {
  background: var(--b);
}

.tc-ov-bar .g {
  background: var(--g);
}

.tc-ov-bar .pl {
  background: var(--pl);
}

.tc-inline-link,
.tc-batch-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--c);
  font-size: var(--fs-12, 12px);
  cursor: pointer;
}

.tc-batch-link {
  color: var(--t2);
}

.tc-batch-link:hover,
.tc-inline-link:hover {
  text-decoration: underline;
}

.tc-batch-progress {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-12, 12px);
}

.tc-bar-empty {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}

.tc-table-state {
  flex: none;
}

.tc-table-error {
  margin: 8px 0;
  color: var(--r);
  font-size: var(--fs-12, 12px);
}

.tc-pre {
  margin: 0;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--fs-12, 12px);
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
  overflow: auto;
}

.tc-pre-error {
  max-height: 240px;
  color: var(--r);
}

@keyframes tc-jump-fade {
  0%,
  60% {
    background-color: color-mix(in srgb, var(--y) 45%, transparent);
  }

  100% {
    background-color: transparent;
  }
}

:deep(tr.tc-jump-highlight > td) {
  animation: tc-jump-fade 3s ease-out forwards;
}
</style>
