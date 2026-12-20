<script setup lang="ts">
/**
 * 执行分析工作区（失败分析 / 执行统计），迁移自旧 Web_UI/pages/test-suite.js 的
 * loadFailOverview / loadTestSuiteData / renderFailSmartTable / switchFailView /
 * loadFailSimilarList / selectFailSimilar / renderFailSimilarDetail /
 * loadTestSuiteEnvData / renderEnvFailSmartTable / 分类弹窗与批量分类。
 *
 * 组件无 props/emits，父级 TestSuitePage 通过 defineExpose 的 loadView / refresh / switchView 驱动。
 * DOM 锚点（#fail-overview-cards、#test-suite-table-container、#fail-view-similar、#fail-date-range、
 * #env-fail-table-container 等）保持与旧实现一致，供 e2e 与旧样式复用。
 */
import { computed, h, onBeforeUnmount, ref } from 'vue';
import { NButton, NDataTable, NInput, type DataTableColumns } from 'naive-ui';
import {
  getCasesEnvironments,
  getFailures,
  getFailuresByReasons,
  getFailuresGroupedByReason,
  getFailuresOverview,
  getTestScenes,
} from '../../api/pipeline';
import type { FailureRow, TestSceneRow } from '../../api/pipeline';
import {
  DATE_RANGE_OPTIONS,
  ENV_PAGE_SIZE,
  FAIL_PAGE_SIZE,
  FAILURE_TYPE_FILTER_OPTIONS,
  HANDLE_RESULT_FILTER_OPTIONS,
  TEST_RESULT_FILTER_OPTIONS,
  batchSelectedCountText,
  buildFailureListQuery,
  buildSimilarQuery,
  envRowKey,
  errorMessage,
  failRowKeyById,
  failureTypeTag,
  formatDateTime,
  formatNumber,
  handleResultTag,
  isAnalysisView,
  isAutoFailed,
  isFailDateRange,
  isFailViewMode,
  normalizeEnvRows,
  normalizeOverview,
  parseColumnFilters,
  parseServerSort,
  parseSimilarGroups,
  responseErrorText,
  testResultBadge,
  truncateText,
  unclassifiedColor,
  type AnalysisView,
  type EnvStatRow,
  type FailDateRange,
  type FailViewMode,
  type FailureOverviewData,
  type SimilarGroupRow,
  type SortDirection,
} from './pipelineAnalysisModel';
import PipelineFailSimilar from './PipelineFailSimilar.vue';
import PipelineClassifyModal from './PipelineClassifyModal.vue';
import BatchClassifyModal from './BatchClassifyModal.vue';

const ENV_LIMIT = 10000;

const view = ref<AnalysisView>('failure');
const failView = ref<FailViewMode>('list');

// 总览
const overviewStatus = ref<'idle' | 'loading' | 'loaded' | 'error'>('idle');
const overviewData = ref<FailureOverviewData | null>(null);

// 失败列表
const failRows = ref<FailureRow[]>([]);
const failTotal = ref(0);
const failLoading = ref(false);
const failError = ref('');
const failPage = ref(1);
const failSortColumn = ref('failure_count');
const failSortDirection = ref<SortDirection>('desc');
const failFilters = ref<Record<string, string[]>>({});
const groupSimilar = ref(true);
const dateRange = ref<FailDateRange>('all');
const searchInput = ref('');
const searchQuery = ref('');

// 场景筛选
const scenes = ref<TestSceneRow[]>([]);
const sceneFilterId = ref('');
const scenesError = ref('');
const scenesLoaded = ref(false);

// 相似原因
const similarGroups = ref<SimilarGroupRow[]>([]);
const similarLoading = ref(false);
const similarError = ref('');
const selectedSignature = ref('');
const detailSelected = ref(false);
const detailSignature = ref('');
const detailMemberCount = ref(0);
const detailRows = ref<FailureRow[]>([]);
const detailLoading = ref(false);
const detailError = ref('');

// 执行统计
const envRows = ref<EnvStatRow[]>([]);
const envLoading = ref(false);
const envError = ref('');
const envPage = ref(1);

// 批量模式
const batchMode = ref(false);
const batchSelected = ref<FailureRow[]>([]);

// 弹窗
const classifyShow = ref(false);
const classifyId = ref('');
const classifyRow = ref<FailureRow | null>(null);
const classifyFailureType = ref('待确认');
const classifyProcessStatus = ref('待确认');
const batchShow = ref(false);

// 请求序号与中止控制（防竞态 + 卸载清理）
let overviewSeq = 0;
let listSeq = 0;
let similarSeq = 0;
let detailSeq = 0;
let envSeq = 0;
let sceneSeq = 0;
const controllers = new Set<AbortController>();
let searchTimer: ReturnType<typeof setTimeout> | null = null;

function trackController(): AbortController {
  const controller = new AbortController();
  controllers.add(controller);
  return controller;
}

const overviewColor = computed<string>(() =>
  overviewData.value ? unclassifiedColor(overviewData.value.unclassified_pct) : 'var(--g)',
);

// ==================== 数据加载 ====================

async function loadOverview(): Promise<void> {
  const seq = ++overviewSeq;
  overviewStatus.value = 'loading';
  overviewData.value = null;
  const controller = trackController();
  try {
    const raw = await getFailuresOverview(controller.signal);
    if (seq !== overviewSeq) return;
    if (responseErrorText(raw)) {
      overviewStatus.value = 'error';
      return;
    }
    overviewData.value = normalizeOverview(raw);
    overviewStatus.value = 'loaded';
  } catch (error) {
    void error;
    if (seq !== overviewSeq) return;
    overviewStatus.value = 'error';
  } finally {
    controllers.delete(controller);
  }
}

function currentListQuery(): ReturnType<typeof buildFailureListQuery> {
  return buildFailureListQuery({
    page: failPage.value,
    limit: FAIL_PAGE_SIZE,
    dateRange: dateRange.value,
    groupSimilar: groupSimilar.value,
    sceneId: sceneFilterId.value,
    search: searchQuery.value,
    sortColumn: failSortColumn.value,
    sortDirection: failSortDirection.value,
    filters: failFilters.value,
  });
}

async function loadFailureList(): Promise<void> {
  const seq = ++listSeq;
  failLoading.value = true;
  failError.value = '';
  const controller = trackController();
  try {
    const result = await getFailures(currentListQuery(), controller.signal);
    if (seq !== listSeq) return;
    const errorText = responseErrorText(result);
    if (errorText) {
      failRows.value = [];
      failTotal.value = 0;
      failError.value = '加载失败';
      return;
    }
    const rows = Array.isArray(result.data) ? result.data : [];
    const total = typeof result.total === 'number' && Number.isFinite(result.total) ? result.total : rows.length;
    failRows.value = rows;
    failTotal.value = total;
  } catch (error) {
    void error;
    if (seq !== listSeq) return;
    failRows.value = [];
    failTotal.value = 0;
    failError.value = '加载失败';
  } finally {
    controllers.delete(controller);
    if (seq === listSeq) failLoading.value = false;
  }
}

async function loadScenes(): Promise<void> {
  scenesLoaded.value = true;
  const seq = ++sceneSeq;
  scenesError.value = '';
  const controller = trackController();
  try {
    const result = await getTestScenes();
    if (seq !== sceneSeq) return;
    if (responseErrorText(result)) {
      scenes.value = [];
      scenesError.value = '场景加载失败';
      return;
    }
    scenes.value = Array.isArray(result.data) ? result.data : [];
  } catch (error) {
    void error;
    if (seq !== sceneSeq) return;
    scenes.value = [];
    scenesError.value = '场景加载失败';
  } finally {
    controllers.delete(controller);
  }
}

async function loadSimilarList(): Promise<void> {
  const seq = ++similarSeq;
  similarLoading.value = true;
  similarError.value = '';
  const controller = trackController();
  try {
    const result = await getFailuresGroupedByReason(
      buildSimilarQuery({ dateRange: dateRange.value, sceneId: sceneFilterId.value }),
      controller.signal,
    );
    if (seq !== similarSeq) return;
    const errorText = responseErrorText(result);
    if (errorText) {
      similarGroups.value = [];
      similarError.value = `加载失败: ${errorText}`;
      return;
    }
    similarGroups.value = parseSimilarGroups(result.data);
  } catch (error) {
    if (seq !== similarSeq) return;
    similarGroups.value = [];
    similarError.value = `加载失败: ${errorMessage(error)}`;
  } finally {
    controllers.delete(controller);
    if (seq === similarSeq) similarLoading.value = false;
  }
}

async function selectSimilar(group: SimilarGroupRow): Promise<void> {
  const exists = similarGroups.value.some((item) => item.group_signature === group.group_signature);
  if (!exists) return;
  selectedSignature.value = group.group_signature;
  detailSignature.value = group.group_signature;
  detailMemberCount.value = group.member_reasons.length;
  detailSelected.value = true;
  detailRows.value = [];
  detailError.value = '';
  const seq = ++detailSeq;
  detailLoading.value = true;
  const controller = trackController();
  try {
    const rawReasons = group.member_reasons.join('||');
    const result = await getFailuresByReasons(
      rawReasons,
      { limit: '500', date_range: dateRange.value },
      controller.signal,
    );
    if (seq !== detailSeq) return;
    const errorText = responseErrorText(result);
    if (errorText) {
      detailRows.value = [];
      detailError.value = `加载失败: ${errorText}`;
      return;
    }
    detailRows.value = Array.isArray(result.data) ? result.data : [];
  } catch (error) {
    if (seq !== detailSeq) return;
    detailRows.value = [];
    detailError.value = `加载失败: ${errorMessage(error)}`;
  } finally {
    controllers.delete(controller);
    if (seq === detailSeq) detailLoading.value = false;
  }
}

async function loadEnvStats(): Promise<void> {
  const seq = ++envSeq;
  envLoading.value = true;
  envError.value = '';
  try {
    const result = await getCasesEnvironments(ENV_LIMIT);
    if (seq !== envSeq) return;
    const errorText = responseErrorText(result);
    if (errorText) {
      envRows.value = [];
      envError.value = '加载失败';
      return;
    }
    envRows.value = normalizeEnvRows(Array.isArray(result.data) ? result.data : []);
    envPage.value = 1;
  } catch (error) {
    void error;
    if (seq !== envSeq) return;
    envRows.value = [];
    envError.value = '加载失败';
  } finally {
    if (seq === envSeq) envLoading.value = false;
  }
}

// ==================== 对外方法 ====================

async function loadFailureTab(force: boolean): Promise<void> {
  const tasks: Array<Promise<void>> = [loadOverview(), loadFailureList()];
  if (!scenesLoaded.value) tasks.push(loadScenes());
  if (force) tasks.push(loadSimilarList());
  await Promise.all(tasks);
}

async function loadView(next?: AnalysisView, force = false): Promise<void> {
  if (isAnalysisView(next)) view.value = next;
  if (view.value === 'env') {
    await loadEnvStats();
    return;
  }
  await loadFailureTab(force);
}

async function refresh(): Promise<void> {
  if (view.value === 'env') {
    await loadEnvStats();
    return;
  }
  await Promise.all([loadOverview(), loadFailureList(), loadSimilarList()]);
}

async function switchView(next: AnalysisView): Promise<void> {
  if (!isAnalysisView(next)) return;
  await loadView(next);
}

async function onToolbarSwitch(next: AnalysisView): Promise<void> {
  if (!isAnalysisView(next)) return;
  const switchTab = window.testSuiteSwitchTab;
  if (typeof switchTab === 'function') {
    try {
      await switchTab(next);
    } catch (error) {
      window.showToast?.(`加载失败: ${errorMessage(error)}`, 'error');
    }
    return;
  }
  await loadView(next);
}

// ==================== 列表交互 ====================

function sortOrderOf(key: string): 'ascend' | 'descend' | false {
  if (failSortColumn.value !== key) return false;
  return failSortDirection.value === 'asc' ? 'ascend' : 'descend';
}

function onPageUpdate(page: number): void {
  failPage.value = page;
  void loadFailureList();
}

function onSorterChange(state: unknown): void {
  const next = parseServerSort(state, failSortColumn.value);
  failSortColumn.value = next.column;
  failSortDirection.value = next.direction;
  failPage.value = 1;
  void loadFailureList();
}

function onFiltersChange(next: unknown): void {
  failFilters.value = parseColumnFilters(next);
  failPage.value = 1;
  void loadFailureList();
}

function onSearchInput(value: string): void {
  searchInput.value = value;
  if (searchTimer !== null) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchTimer = null;
    searchQuery.value = searchInput.value;
    failPage.value = 1;
    void loadFailureList();
  }, 300);
}

function onGroupSimilarChange(event: Event): void {
  groupSimilar.value = (event.target as HTMLInputElement).checked;
  failPage.value = 1;
  void loadFailureList();
}

function onSceneFilterChange(event: Event): void {
  sceneFilterId.value = (event.target as HTMLSelectElement).value;
  failPage.value = 1;
  void loadFailureList();
}

function onDateRangeChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  dateRange.value = isFailDateRange(value) ? value : 'all';
  if (failView.value === 'similar') {
    void loadSimilarList();
    return;
  }
  failPage.value = 1;
  void loadFailureList();
}

async function switchFailView(mode: FailViewMode): Promise<void> {
  if (!isFailViewMode(mode)) return;
  failView.value = mode;
  if (mode === 'similar') await loadSimilarList();
}

// ==================== 批量分类 ====================

const batchSelectedText = computed<string>(() => batchSelectedCountText(batchSelected.value));

const batchCheckedKeys = computed<Array<string | number>>(() =>
  batchMode.value ? batchSelected.value.map(failRowKeyById).filter((key) => key !== '') : [],
);

function enterBatchMode(): void {
  batchMode.value = true;
  batchSelected.value = [];
}

function exitBatchMode(): void {
  batchMode.value = false;
  batchSelected.value = [];
}

function onCheckedRowKeys(keys: Array<string | number>): void {
  const keySet = new Set(keys.map((key) => String(key)));
  const currentPageIds = new Set(failRows.value.map(failRowKeyById).filter((key) => key !== ''));
  const kept = batchSelected.value.filter((row) => {
    const key = failRowKeyById(row);
    return key === '' || !currentPageIds.has(key);
  });
  const added = failRows.value.filter((row) => {
    const key = failRowKeyById(row);
    return key !== '' && keySet.has(key);
  });
  batchSelected.value = [...kept, ...added];
}

function failTableRowKey(row: FailureRow): string {
  const idKey = failRowKeyById(row);
  if (idKey !== '') return idKey;
  const index = failRows.value.indexOf(row);
  return `row-${index < 0 ? 0 : index}`;
}

async function openBatchClassifyModal(): Promise<void> {
  if (batchSelected.value.length === 0) {
    window.showToast?.('请先勾选要批量分类的失败用例', 'error');
    return;
  }
  batchShow.value = true;
}

function closeBatchClassifyModal(): void {
  batchShow.value = false;
}

function onBatchSubmitted(): void {
  batchMode.value = false;
  batchSelected.value = [];
  batchShow.value = false;
  void Promise.all([loadOverview(), loadFailureList()]);
}

// ==================== 行操作与单条分类 ====================

function showDetail(row: FailureRow): void {
  if (!row || row.id === undefined || row.id === null) {
    window.showToast?.('未找到对应的失败记录', 'error');
    return;
  }
  if (row.pipeline_id === undefined || row.pipeline_id === null || String(row.pipeline_id) === '') {
    window.showToast?.('该失败记录缺少流水线ID，无法跳转', 'error');
    return;
  }
  const caseName =
    (typeof row.real_case_name === 'string' && row.real_case_name) ||
    (typeof row.case_name === 'string' ? row.case_name : '');
  const reasonFilter =
    (typeof row.failure_reason === 'string' && row.failure_reason) ||
    (typeof row.group_signature === 'string' ? row.group_signature : '');
  window.switchPage?.('pipeline-detail', {
    pipeline_id: String(row.pipeline_id),
    case_filter: caseName,
    reason_filter: reasonFilter,
    date_range: dateRange.value !== 'all' ? dateRange.value : '',
    from_failure: '1',
  });
}

async function openClassifyModal(
  id: string | number,
  failureType = '待确认',
  processStatus = '待确认',
  rowData?: unknown,
): Promise<void> {
  const row =
    rowData && typeof rowData === 'object' && !Array.isArray(rowData)
      ? (rowData as FailureRow)
      : null;
  classifyId.value = id === undefined || id === null ? '' : String(id);
  classifyRow.value = row;
  classifyFailureType.value = failureType || '待确认';
  classifyProcessStatus.value = processStatus || '待确认';
  classifyShow.value = true;
}

function openClassifyForRow(row: FailureRow): void {
  void openClassifyModal(
    row.id === undefined || row.id === null ? '' : String(row.id),
    row.failure_type || '待确认',
    row.process_status || '待确认',
    row,
  );
}

function closeClassifyModal(): void {
  classifyShow.value = false;
}

function onClassifySaved(): void {
  void Promise.all([loadOverview(), loadFailureList()]);
}

function openIssueForRow(row: FailureRow): void {
  const caseName =
    (typeof row.real_case_name === 'string' && row.real_case_name) ||
    (typeof row.case_name === 'string' ? row.case_name : '');
  const reason = typeof row.failure_reason === 'string' ? row.failure_reason : '';
  const openIssue = window.openIssueModal;
  if (typeof openIssue === 'function') {
    openIssue(row.id ?? '', caseName, reason);
    return;
  }
  window.showToast?.('Issue 弹窗不可用', 'error');
}

// ==================== 失败列表列定义 ====================

const failColumns = computed<DataTableColumns<FailureRow>>(() => {
  const columns: DataTableColumns<FailureRow> = [];
  if (batchMode.value) columns.push({ type: 'selection' });
  columns.push(
    {
      key: 'pipeline_name',
      title: '测试套名称',
      width: 150,
      sorter: true,
      sortOrder: sortOrderOf('pipeline_name'),
      render: (row) => (typeof row.pipeline_name === 'string' && row.pipeline_name ? row.pipeline_name : '-'),
    },
    {
      key: 'case_name',
      title: '用例名称',
      width: 150,
      sorter: true,
      sortOrder: sortOrderOf('case_name'),
      render: (row) => {
        const name =
          (typeof row.real_case_name === 'string' && row.real_case_name) ||
          (typeof row.case_name === 'string' ? row.case_name : '');
        return name || '-';
      },
    },
    {
      key: 'failure_reason',
      title: '失败原因',
      width: 200,
      sorter: true,
      sortOrder: sortOrderOf('failure_reason'),
      render: (row) =>
        h(
          'span',
          {
            class: 'fail-reason-cell',
            title: typeof row.failure_reason === 'string' ? row.failure_reason : '',
          },
          truncateText(row.failure_reason, 50),
        ),
    },
    {
      key: 'failure_count',
      title: '失败次数',
      width: 80,
      sorter: true,
      sortOrder: sortOrderOf('failure_count'),
      render: (row) => String(row.failure_count || 1),
    },
    {
      key: 'last_occurrence',
      title: '构建创建时间',
      width: 150,
      sorter: true,
      sortOrder: sortOrderOf('last_occurrence'),
      render: (row) => h('span', { class: 'fail-time-cell' }, formatDateTime(row.last_occurrence)),
    },
    {
      key: 'test_result',
      title: '测试结果',
      width: 100,
      sorter: true,
      sortOrder: sortOrderOf('test_result'),
      filter: true,
      filterMultiple: true,
      filterOptions: TEST_RESULT_FILTER_OPTIONS.map((opt) => ({ label: opt.label, value: opt.value })),
      filterOptionValues: failFilters.value.test_result ?? [],
      render: (row) => {
        const badge = testResultBadge(row.test_result);
        return h('span', { class: `fail-status-badge ${badge.cls}` }, badge.label);
      },
    },
    {
      key: 'failure_type',
      title: '失败分类',
      width: 100,
      sorter: true,
      sortOrder: sortOrderOf('failure_type'),
      filter: true,
      filterMultiple: true,
      filterOptions: FAILURE_TYPE_FILTER_OPTIONS.map((opt) => ({ label: opt.label, value: opt.value })),
      filterOptionValues: failFilters.value.failure_type ?? [],
      render: (row) => {
        if (!isAutoFailed(row.test_result)) return h('span', { class: 'fail-muted-cell' }, '-');
        const tag = failureTypeTag(row.failure_type);
        return h('span', { class: `tag ${tag.cls}` }, tag.text);
      },
    },
    {
      key: 'handle_result',
      title: '处理结果',
      width: 120,
      sorter: true,
      sortOrder: sortOrderOf('handle_result'),
      filter: true,
      filterMultiple: true,
      filterOptions: HANDLE_RESULT_FILTER_OPTIONS.map((opt) => ({ label: opt.label, value: opt.value })),
      filterOptionValues: failFilters.value.handle_result ?? [],
      render: (row) => {
        if (!isAutoFailed(row.test_result)) return h('span', { class: 'fail-muted-cell' }, '-');
        const tag = handleResultTag(row.handle_result || row.process_status);
        return h('span', { class: `tag ${tag.cls}` }, tag.text);
      },
    },
    {
      key: 'result_desc',
      title: '备注',
      width: 150,
      render: (row) => {
        if (row.test_result !== 'auto_failed' && row.test_result !== 'unexecuted') {
          return h('span', { class: 'fail-muted-cell' }, '-');
        }
        const text = typeof row.result_desc === 'string' && row.result_desc ? row.result_desc : '-';
        return h(
          'span',
          { class: 'fail-desc-cell', title: typeof row.result_desc === 'string' ? row.result_desc : '' },
          text,
        );
      },
    },
    {
      key: 'actions',
      title: '操作',
      width: 120,
      render: (row) =>
        h('div', { class: 'fail-actions' }, [
          h(
            'button',
            { type: 'button', class: 'action-btn', onClick: () => showDetail(row) },
            '详情',
          ),
          h(
            'button',
            { type: 'button', class: 'action-btn', onClick: () => openClassifyForRow(row) },
            '分类',
          ),
          h(
            'button',
            { type: 'button', class: 'action-btn danger', onClick: () => openIssueForRow(row) },
            'Issue',
          ),
        ]),
    },
  );
  return columns;
});

const failPagination = computed(() => ({
  page: failPage.value,
  pageSize: FAIL_PAGE_SIZE,
  itemCount: failTotal.value,
  showSizePicker: false,
  prefix: (info: { itemCount?: number }) => `共 ${info.itemCount ?? 0} 条`,
  'onUpdate:page': onPageUpdate,
}));

// ==================== 执行统计列定义 ====================

function compareText(a: unknown, b: unknown): number {
  return String(a ?? '').localeCompare(String(b ?? ''));
}

function compareNumber(a: unknown, b: unknown): number {
  return (Number(a) || 0) - (Number(b) || 0);
}

const envColumns = computed<DataTableColumns<EnvStatRow>>(() => [
  {
    key: 'case_name',
    title: '用例名称',
    width: 150,
    sorter: (a, b) => compareText(a.case_name, b.case_name),
    render: (row) => h('span', { class: 'fail-env-case', title: row.case_name }, row.case_name || '-'),
  },
  {
    key: 'pipeline_name',
    title: '流水线名称',
    width: 150,
    sorter: (a, b) => compareText(a.pipeline_name, b.pipeline_name),
    render: (row) => h('span', { class: 'fail-env-pipeline', title: row.pipeline_name }, row.pipeline_name || '-'),
  },
  {
    key: 'env_list',
    title: '已跑过的环境',
    width: 200,
    render: (row) => h('span', { class: 'fail-env-list', title: row.env_list }, row.env_list || '-'),
  },
  {
    key: 'has_success',
    title: '是否有成功',
    width: 80,
    align: 'center',
    sorter: (a, b) => compareNumber(a.has_success, b.has_success),
    render: (row) =>
      row.has_success === 1
        ? h('span', { class: 'fail-env-yes' }, '✓ 有成功')
        : h('span', { class: 'fail-env-no' }, '✗ 无成功'),
  },
  {
    key: 'total_runs',
    title: '总执行次数',
    width: 80,
    align: 'center',
    sorter: (a, b) => compareNumber(a.total_runs, b.total_runs),
    render: (row) => String(row.total_runs || 0),
  },
  {
    key: 'pass_count',
    title: '成功次数',
    width: 80,
    align: 'center',
    sorter: (a, b) => compareNumber(a.pass_count, b.pass_count),
    render: (row) => h('span', { class: 'fail-env-pass' }, String(row.pass_count || 0)),
  },
]);

const envPagination = computed(() => ({
  page: envPage.value,
  pageSize: ENV_PAGE_SIZE,
  itemCount: envRows.value.length,
  showSizePicker: false,
  'onUpdate:page': (page: number) => {
    envPage.value = page;
  },
}));

defineExpose({
  loadView,
  refresh,
  switchView,
  openClassifyModal,
  closeClassifyModal,
  openBatchClassifyModal,
  closeBatchClassifyModal,
});

onBeforeUnmount(() => {
  overviewSeq += 1;
  listSeq += 1;
  similarSeq += 1;
  detailSeq += 1;
  envSeq += 1;
  sceneSeq += 1;
  for (const controller of controllers) controller.abort();
  controllers.clear();
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
});
</script>

<template>
  <div class="pipeline-analysis">
    <div class="pipeline-toolbar">
      <div class="pipeline-view-switch" role="group" aria-label="分析视角">
        <button
          type="button"
          class="tab-btn"
          data-pipeline-view="failure"
          :class="{ active: view === 'failure' }"
          :aria-pressed="view === 'failure' ? 'true' : 'false'"
          aria-controls="test-suite-tab-failure"
          @click="onToolbarSwitch('failure')"
        >
          失败分析
        </button>
        <button
          type="button"
          class="tab-btn"
          data-pipeline-view="env"
          :class="{ active: view === 'env' }"
          :aria-pressed="view === 'env' ? 'true' : 'false'"
          aria-controls="test-suite-tab-env"
          @click="onToolbarSwitch('env')"
        >
          执行统计
        </button>
      </div>
    </div>

    <div
      id="test-suite-tab-failure"
      class="tab-content"
      :class="{ active: view === 'failure' }"
      v-show="view === 'failure'"
    >
      <div id="fail-overview-cards" class="fail-overview-cards">
        <template v-if="overviewStatus === 'loading' || overviewStatus === 'idle'">
          <div v-for="n in 4" :key="n" class="fail-card loading">加载中...</div>
        </template>
        <template v-else-if="overviewStatus === 'error'">
          <div class="fail-card fail-card-error">总览加载失败</div>
        </template>
        <template v-else-if="overviewData">
          <div class="fail-card">
            <div class="fail-card-label">失败总数</div>
            <div class="fail-card-value">{{ formatNumber(overviewData.total) }}</div>
            <div class="fail-card-sub">已挂 Issue {{ formatNumber(overviewData.issue_linked_count) }} 条</div>
          </div>
          <div class="fail-card">
            <div class="fail-card-label">待分类</div>
            <div class="fail-card-value" :style="{ color: overviewColor }">
              {{ formatNumber(overviewData.unclassified_count) }}
            </div>
            <div class="fail-card-sub" :style="{ color: overviewColor }">
              占比 {{ overviewData.unclassified_pct }}%
            </div>
          </div>
          <div class="fail-card">
            <div class="fail-card-label">Top1 失败流水线</div>
            <div class="fail-card-value fail-card-value-sm" :title="overviewData.top_pipeline.name">
              {{ overviewData.top_pipeline.name }}
            </div>
            <div class="fail-card-sub">{{ formatNumber(overviewData.top_pipeline.count) }} 次失败</div>
          </div>
          <div class="fail-card">
            <div class="fail-card-label">Top1 失败类型</div>
            <div class="fail-card-value fail-card-value-sm" :title="overviewData.top_failure_type.name">
              {{ overviewData.top_failure_type.name }}
            </div>
            <div class="fail-card-sub">{{ formatNumber(overviewData.top_failure_type.count) }} 次失败</div>
          </div>
        </template>
      </div>

      <div id="fail-view-switch" class="fail-view-switch">
        <button
          id="fail-view-list-btn"
          type="button"
          class="tab-btn"
          :class="{ 'is-active': failView === 'list' }"
          :aria-pressed="failView === 'list' ? 'true' : 'false'"
          @click="switchFailView('list')"
        >
          按用例列表
        </button>
        <button
          id="fail-view-similar-btn"
          type="button"
          class="tab-btn"
          :class="{ 'is-active': failView === 'similar' }"
          :aria-pressed="failView === 'similar' ? 'true' : 'false'"
          @click="switchFailView('similar')"
        >
          按相似原因
        </button>
        <select
          id="fail-date-range"
          class="fail-date-select"
          :value="dateRange"
          title="按失败时间过滤"
          aria-label="按失败时间过滤"
          @change="onDateRangeChange"
        >
          <option v-for="opt in DATE_RANGE_OPTIONS" :key="opt.value" :value="opt.value">
            {{ opt.label }}
          </option>
        </select>
      </div>

      <div id="fail-view-list" v-show="failView === 'list'">
        <div class="fail-list-head">
          <span id="test-suite-count" class="fail-count-text">共 {{ failTotal }} 条</span>
        </div>
        <div id="test-suite-table-container" class="fail-list-container">
          <div class="fail-filter-bar">
            <select
              id="fail-scene-filter"
              class="fail-scene-select"
              :value="sceneFilterId"
              title="按测试场景过滤"
              aria-label="按测试场景过滤"
              @change="onSceneFilterChange"
            >
              <option value="">全部场景</option>
              <option v-for="scene in scenes" :key="String(scene.id)" :value="String(scene.id)">
                {{ scene.name || String(scene.id) }}
              </option>
            </select>
            <label
              class="fail-filter-check"
              title="把 IP/UUID/数字/时间戳替换为占位符后归并相同失败原因"
            >
              <input
                id="fail-group-similar"
                type="checkbox"
                :checked="groupSimilar"
                @change="onGroupSimilarChange"
              />
              相似原因分组
            </label>
            <NInput
              :value="searchInput"
              size="small"
              class="fail-search-input"
              placeholder="搜索失败原因"
              :input-props="{ id: 'fail-search-input', 'aria-label': '搜索失败原因' }"
              @update:value="onSearchInput"
            />
            <NButton v-if="!batchMode" size="small" secondary @click="enterBatchMode">
              批量分类
            </NButton>
            <template v-else>
              <NButton size="small" type="primary" @click="openBatchClassifyModal">
                批量分类
              </NButton>
              <NButton size="small" secondary @click="exitBatchMode">退出批量</NButton>
              <span id="fail-batch-selected-count" class="fail-batch-count">
                {{ batchSelectedText }}
              </span>
            </template>
            <span v-if="scenesError" class="fail-scene-error">{{ scenesError }}</span>
          </div>

          <div v-if="failLoading" class="fail-state-text">加载中...</div>
          <div v-else-if="failError" class="fail-state-text fail-state-error">{{ failError }}</div>
          <NDataTable
            v-else
            :columns="failColumns"
            :data="failRows"
            :row-key="failTableRowKey"
            :checked-row-keys="batchCheckedKeys"
            :pagination="failPagination"
            :bordered="false"
            :single-line="false"
            remote
            size="small"
            @update:checked-row-keys="onCheckedRowKeys"
            @update:filters="onFiltersChange"
            @update:sorter="onSorterChange"
          >
            <template #empty>
              <div class="fail-empty-text">暂无数据</div>
            </template>
          </NDataTable>
        </div>
      </div>

      <PipelineFailSimilar
        v-show="failView === 'similar'"
        :groups="similarGroups"
        :loading="similarLoading"
        :error="similarError"
        :selected-signature="selectedSignature"
        :detail-selected="detailSelected"
        :detail-signature="detailSignature"
        :detail-member-count="detailMemberCount"
        :detail-rows="detailRows"
        :detail-loading="detailLoading"
        :detail-error="detailError"
        @select="selectSimilar"
      />

      <PipelineClassifyModal
        :show="classifyShow"
        :failure-id="classifyId"
        :row="classifyRow"
        :failure-type="classifyFailureType"
        :process-status="classifyProcessStatus"
        @update:show="classifyShow = $event"
        @saved="onClassifySaved"
      />
      <BatchClassifyModal
        :show="batchShow"
        :rows="batchSelected"
        @update:show="batchShow = $event"
        @submitted="onBatchSubmitted"
      />
    </div>

    <div
      id="test-suite-tab-env"
      class="tab-content"
      :class="{ active: view === 'env' }"
      v-show="view === 'env'"
    >
      <div class="fail-list-head">
        <span id="test-suite-env-count" class="fail-count-text">共 {{ envRows.length }} 条</span>
      </div>
      <div id="env-fail-table-container" class="fail-env-container">
        <div v-if="envLoading" class="fail-state-text">加载中...</div>
        <div v-else-if="envError" class="fail-state-text fail-state-error">{{ envError }}</div>
        <NDataTable
          v-else
          :columns="envColumns"
          :data="envRows"
          :row-key="envRowKey"
          :pagination="envPagination"
          :bordered="false"
          :single-line="false"
          size="small"
        >
          <template #empty>
            <div class="fail-empty-text">暂无数据</div>
          </template>
        </NDataTable>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pipeline-analysis {
  --pa-fs-11: 11px;
  --pa-fs-12: 12px;
  --pa-fs-13: 13px;
  --pa-radius-6: 6px;
  --pa-radius-10: 10px;
  --pa-fw-600: 600;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.fail-view-switch {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
  padding: 4px;
  background: var(--surface-2);
  border-radius: var(--pa-radius-6);
  width: fit-content;
  align-items: center;
}

.fail-view-switch .tab-btn {
  padding: 4px 12px;
  font-size: var(--pa-fs-12);
  border-radius: var(--pa-radius-6);
}

.fail-view-switch .tab-btn.is-active {
  border-color: var(--c);
  color: var(--c);
  font-weight: var(--pa-fw-600);
}

.fail-date-select,
.fail-scene-select {
  padding: 4px 8px;
  font-size: var(--pa-fs-12);
  background: var(--surface);
  color: var(--t);
  border: 1px solid var(--bd);
  border-radius: var(--pa-radius-6);
}

.fail-list-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.fail-count-text {
  font-size: var(--pa-fs-12);
  color: var(--t2);
}

.fail-list-container {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.fail-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.fail-filter-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--pa-fs-12);
  color: var(--t2);
}

.fail-batch-count {
  font-size: var(--pa-fs-12);
  color: var(--t2);
}

.fail-scene-error {
  font-size: var(--pa-fs-12);
  color: var(--r);
}

.fail-state-text {
  padding: 40px 0;
  text-align: center;
  color: var(--t2);
  font-size: var(--pa-fs-13);
}

.fail-state-error {
  color: var(--r);
}

.fail-empty-text {
  padding: 16px 0;
  text-align: center;
  color: var(--t2);
  font-size: var(--pa-fs-12);
}

.fail-list-container :deep(.fail-reason-cell),
.fail-list-container :deep(.fail-desc-cell) {
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--pa-fs-12);
  color: var(--t2);
}

.fail-list-container :deep(.fail-time-cell) {
  font-size: var(--pa-fs-12);
  color: var(--t2);
}

.fail-list-container :deep(.fail-muted-cell) {
  color: var(--t2);
}

.fail-list-container :deep(.fail-actions) {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.fail-list-container :deep(.fail-status-badge) {
  display: inline-block;
  padding: 2px 8px;
  border-radius: var(--pa-radius-10);
  font-size: var(--pa-fs-12);
  font-weight: var(--pa-fw-600);
}

.fail-list-container :deep(.fail-status-success) {
  color: var(--g);
  background: color-mix(in srgb, var(--g) 15%, transparent);
}

.fail-list-container :deep(.fail-status-fail) {
  color: var(--r);
  background: color-mix(in srgb, var(--r) 15%, transparent);
}

.fail-list-container :deep(.fail-status-pending) {
  color: var(--t2);
  background: color-mix(in srgb, var(--t2) 12%, transparent);
}

.fail-list-container :deep(.fail-status-running) {
  color: var(--c);
  background: color-mix(in srgb, var(--c) 15%, transparent);
}

.fail-list-container :deep(.fail-status-warning) {
  color: var(--y);
  background: color-mix(in srgb, var(--y) 15%, transparent);
}

.fail-env-container {
  min-width: 0;
}

.fail-env-container :deep(.fail-env-case),
.fail-env-container :deep(.fail-env-pipeline) {
  display: inline-block;
  max-width: 250px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}

.fail-env-container :deep(.fail-env-list) {
  display: inline-block;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
  font-size: var(--pa-fs-12);
  color: var(--t2);
}

.fail-env-container :deep(.fail-env-yes),
.fail-env-container :deep(.fail-env-pass) {
  color: var(--g);
  font-weight: var(--pa-fw-600);
}

.fail-env-container :deep(.fail-env-no) {
  color: var(--r);
  font-weight: var(--pa-fw-600);
}
</style>
