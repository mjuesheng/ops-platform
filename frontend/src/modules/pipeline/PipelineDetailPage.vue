<script setup lang="ts">
/**
 * 流水线（测试套）详情页。
 *
 * 职责：编排页面状态与交互（加载流水线信息/关联测试任务/环境统计/用例聚合列表），
 * 保留旧 `Web_UI/pages/pipeline-detail.js` 的 DOM 锚点、筛选/排序/日期过滤、Issue 与分类跳转行为。
 * 纯逻辑在 `pipelineDetailModel.ts`；接口统一走 `api/pipeline.ts`。
 */
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { HTMLAttributes, VNode } from 'vue';
import { NButton, NDataTable, NInput, NModal, NSelect, useDialog } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import {
  createFailureRecord,
  getGitlabConfig,
  getPipelineById,
  getPipelineCasesAggregated,
  getPipelineEnvStats,
  getPipelineFailureIssueTemplate,
  getPipelineLatestBuild,
  getPipelineSpecResults,
  getPipelineTpPlans,
  type SpecResultRow,
  legacyErrorText,
  syncPipelineBuildsById,
} from '../../api/pipeline';
import { openIssueDraft } from '../issues/issueDraft';
import {
  CASE_PAGE_SIZE_OPTIONS,
  DEFAULT_CASE_PAGE_SIZE,
  normalizeCasePageSize,
} from './pipelineAnalysisModel';
import {
  applyPipelineFilters,
  buildClassifyRowData,
  buildCrhUrl,
  buildDetailPopupModel,
  buildEmptyFilterReasons,
  buildFilterHintParts,
  buildIssueTitle,
  buildSyncSummaryText,
  caseDisplayName,
  caseFailCount,
  casePassRate,
  caseStatusDisplay,
  computeCaseStats,
  detailButtonText,
  failureTypeTagClass,
  failureTypeText,
  formatPipelineDetailDateTime,
  groupFailureReasons,
  handleResultTag,
  highlightKeywordParts,
  issueStatText,
  processStatusText,
  reasonOptionLabel,
  resolveIssueDescription,
  resolveReasonFilter,
  withCaseKeys,
} from './pipelineDetailModel';
import type {
  DetailPopupModel,
  IssueTemplateData,
  PipelineCase,
  PipelineCaseRow,
  PipelineFailureDetail,
  PipelineFilterState,
  PipelineReasonGroup,
  PipelineStats,
} from './pipelineDetailModel';

interface PipelineInfo {
  name: string;
  version: string;
  suiteType: string;
  tester: string;
  envVersion: string;
  crhUrl: string;
}

interface TpPlan {
  planId: string;
  planName: string;
}

interface EnvStat {
  envInfo: string;
  totalFailures: string;
}

interface LatestBuildFailure {
  caseName: string;
  failureReason: string;
  /** 失败环境列表（同一 case 跨多环境执行时会有多个） */
  envs: string[];
  /** 失败环境个数 */
  envCount: number;
  /** 该用例的失败记录行数（多环境=环境数，重跑会更多） */
  failureRows: number;
}

interface LatestBuildSummary {
  buildId: string;
  buildNumber: string;
  status: string;
  startTime: string;
  endTime: string;
  duration: number | null;
  buildUrl: string;
  total: number;
  passed: number;
  failed: number;
  passRate: number;
  /** 去重后的失败用例数 */
  failedCaseCount: number;
  failures: LatestBuildFailure[];
}

const EMPTY_INFO: PipelineInfo = {
  name: '加载中...',
  version: '-',
  suiteType: '-',
  tester: '-',
  envVersion: '-',
  crhUrl: '',
};

const dialog = useDialog();

const pipelineId = ref('');
/** 流水线信息主键（数值），关联测试任务接口以此为参数。 */
const numericPipelineInfoId = ref('');
const missingId = ref(false);
/**
 * 可选：只查看某一次构建。
 * 从失败分析页「最近执行」列表点进来时会带上 build_id，此时用例列表与构建概况都只统计那一次；
 * 直接从流水线管理进入则为空，维持「全部历史聚合 + 最近一次构建」的原口径。
 */
const buildId = ref('');
const titleText = ref('测试套详情');
const info = shallowRef<PipelineInfo>({ ...EMPTY_INFO });
const tpLoading = ref(true);
const tpError = ref('');
const tpPlans = ref<TpPlan[]>([]);
const envLoading = ref(true);
const envError = ref(false);
const envStats = ref<EnvStat[]>([]);
const latestLoading = ref(true);
const latestError = ref(false);
const latestBuild = shallowRef<LatestBuildSummary | null>(null);
const specRows = shallowRef<SpecResultRow[]>([]);
const casesLoading = ref(true);
const casesError = ref(false);
const allCases = shallowRef<PipelineCase[]>([]);
const reasonGroups = shallowRef<PipelineReasonGroup[]>([]);
const caseInput = ref('');
const caseFilter = ref('');
// 用例列表分页：每页 10/20/50（默认 10）
const casePage = ref(1);
const casePageSize = ref<number>(DEFAULT_CASE_PAGE_SIZE);
const reasonFilter = ref('');
const reasonSelected = ref('');
const dateRange = ref('all');
const filterFromFailure = ref(false);
const expandedKeys = ref<string[]>([]);
const detailModal = shallowRef<DetailPopupModel | null>(null);
const detailModalVisible = ref(false);
const syncing = ref(false);

let active = false;
let infoSeq = 0;
let tpSeq = 0;
let envSeq = 0;
let latestSeq = 0;
let casesSeq = 0;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let caseFilterComposing = false;
let scrollTimer: ReturnType<typeof setTimeout> | null = null;
let scrollFrame: ReturnType<typeof setTimeout> | null = null;

const dateRangeOptions = [
  { label: '全部时间', value: 'all' },
  { label: '今天', value: 'today' },
  { label: '昨天', value: 'yesterday' },
  { label: '最近7天', value: '7d' },
];

const filterState = computed<PipelineFilterState>(() => ({
  caseFilter: caseFilter.value,
  reasonFilter: reasonFilter.value,
  dateRange: dateRange.value,
}));

const rows = computed<PipelineCaseRow[]>(() =>
  withCaseKeys(applyPipelineFilters(allCases.value, filterState.value, filterFromFailure.value)),
);

/** 当前页实际渲染的行。过滤后的总行数变化时会把页码收敛回范围内。 */
const pagedRows = computed<PipelineCaseRow[]>(() => {
  const size = casePageSize.value;
  const total = rows.value.length;
  const maxPage = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, casePage.value), maxPage);
  const start = (page - 1) * size;
  return rows.value.slice(start, start + size);
});

const casePagination = computed(() => {
  const size = casePageSize.value;
  const total = rows.value.length;
  const maxPage = Math.max(1, Math.ceil(total / size));
  return {
    page: Math.min(Math.max(1, casePage.value), maxPage),
    pageSize: size,
    itemCount: total,
    showSizePicker: true,
    pageSizes: CASE_PAGE_SIZE_OPTIONS.map((item) => ({ label: `每页 ${item} 条`, value: item })),
    prefix: (info: { itemCount?: number }) => `共 ${info.itemCount ?? 0} 条`,
    'onUpdate:page': (page: number) => {
      casePage.value = page;
    },
    'onUpdate:pageSize': (size2: number) => {
      casePageSize.value = normalizeCasePageSize(size2);
      casePage.value = 1;
    },
  };
});

const stats = computed<PipelineStats>(() => computeCaseStats(allCases.value));

/** 规格按状态 + 模块分组：失败组永远排在最前，组内失败的排前面。 */
interface SpecViewRow {
  specName: string;
  result: string;
  failureReason: string;
  envInfo: string;
  duration: number | null;
  category: string;
}

interface SpecViewGroup {
  key: string;
  title: string;
  rows: SpecViewRow[];
}

const specSummary = computed(() => {
  if (!specRows.value.length) return null;
  const passed = specRows.value.filter((r) => r.result === 'passed').length;
  const failed = specRows.value.filter((r) => r.result === 'failed').length;
  return { passed, failed, total: specRows.value.length };
});

const latestDisplayMetrics = computed(() => {
  if (!latestBuild.value) return { total: 0, passed: 0, failed: 0, passRate: 0, unitLabel: '规格总数' };
  if (!specSummary.value) {
    return {
      total: latestBuild.value.total,
      passed: latestBuild.value.passed,
      failed: latestBuild.value.failed,
      passRate: latestBuild.value.passRate,
      unitLabel: '用例总数',
    };
  }
  const { total, passed, failed } = specSummary.value;
  return {
    total,
    passed,
    failed,
    passRate: total ? Math.round((passed / total) * 10000) / 100 : 0,
    unitLabel: '规格总数',
  };
});

const specGroups = computed<SpecViewGroup[]>(() => {
  const groups = new Map<string, SpecViewGroup>();
  for (const row of specRows.value) {
    const key = `${row.result === 'failed' ? 'failed' : 'passed'}::${row.category || '其它'}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        title: `${row.result === 'failed' ? '失败' : '通过'} · ${row.category || '其它'}`,
        rows: [],
      };
      groups.set(key, group);
    }
    group.rows.push({
      specName: row.spec_name || row.spec_code,
      result: row.result,
      failureReason: row.failure_reason || '',
      envInfo: row.env_info || '',
      duration: row.duration,
      category: row.category || '其它',
    });
  }
  return Array.from(groups.values()).sort((a, b) => {
    const af = a.key.startsWith('failed') ? 0 : 1;
    const bf = b.key.startsWith('failed') ? 0 : 1;
    if (af !== bf) return af - bf;
    return b.rows.length - a.rows.length;
  });
});


const hasAnyFilter = computed(
  () =>
    Boolean(caseFilter.value.trim()) ||
    Boolean(reasonFilter.value) ||
    dateRange.value !== 'all',
);

const hintParts = computed(() => buildFilterHintParts(filterState.value, reasonGroups.value));

const emptyReasons = computed(() => buildEmptyFilterReasons(filterState.value));

const reasonSelectOptions = computed(() => [
  { label: '所有失败原因', value: '' },
  ...reasonGroups.value.map((group, index) => ({
    label: reasonOptionLabel(group),
    value: String(index),
  })),
]);

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function showToast(message: string, type: string): void {
  window.showToast?.(message, type);
}

function clearDebounce(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

function clearScrollTimer(): void {
  if (scrollTimer !== null) {
    clearTimeout(scrollTimer);
    scrollTimer = null;
  }
  if (scrollFrame !== null) {
    clearTimeout(scrollFrame);
    scrollFrame = null;
  }
}

function resetState(): void {
  missingId.value = false;
  titleText.value = '测试套详情';
  numericPipelineInfoId.value = '';
  info.value = { ...EMPTY_INFO };
  tpLoading.value = true;
  tpError.value = '';
  tpPlans.value = [];
  envLoading.value = true;
  envError.value = false;
  envStats.value = [];
  latestLoading.value = true;
  latestError.value = false;
  latestBuild.value = null;
  casesLoading.value = true;
  casesError.value = false;
  allCases.value = [];
  reasonGroups.value = [];
  caseInput.value = '';
  caseFilter.value = '';
  reasonFilter.value = '';
  reasonSelected.value = '';
  dateRange.value = 'all';
  filterFromFailure.value = false;
  expandedKeys.value = [];
  detailModal.value = null;
  detailModalVisible.value = false;
  syncing.value = false;
}

function normalizeDateRangeKey(value: unknown): string {
  const text = value == null ? '' : String(value).toLowerCase();
  return text === 'today' || text === 'yesterday' || text === '7d' ? text : 'all';
}

function resolvePipelineId(params: Record<string, string>): string {
  const fromHash = params.pipeline_id || params.id;
  if (fromHash) return String(fromHash);
  const fromSearch = new URLSearchParams(window.location.search).get('pipeline_id');
  if (fromSearch) return fromSearch;
  const legacyUrlParams = window.urlParams;
  if (legacyUrlParams && legacyUrlParams.pipeline_id) return String(legacyUrlParams.pipeline_id);
  return '';
}

/** 可选构建号：优先取页面参数，其次 URL 查询串；都没有则返回空（= 看全部构建）。 */
function resolveBuildId(params: Record<string, string>): string {
  const fromParams = params.build_id;
  if (fromParams) return String(fromParams);
  const fromSearch = new URLSearchParams(window.location.search).get('build_id');
  return fromSearch ? String(fromSearch) : '';
}

function toTpPlans(raw: unknown): TpPlan[] {
  const list = Array.isArray(raw) ? raw : [];
  return list.map((entry) => {
    const record =
      entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    return {
      planId: record.plan_id == null ? '' : String(record.plan_id),
      planName: record.plan_name == null ? '' : String(record.plan_name),
    };
  });
}

function toEnvStats(data: unknown): EnvStat[] {
  if (!data || typeof data !== 'object') return [];
  const raw = (data as { envStats?: unknown }).envStats;
  const list = Array.isArray(raw) ? raw : [];
  return list.map((entry) => {
    const record =
      entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    return {
      envInfo: record.env_info == null ? '' : String(record.env_info),
      totalFailures: record.total_failures == null ? '' : String(record.total_failures),
    };
  });
}

function applyReasonOptions(raw: unknown): void {
  const groups = groupFailureReasons(raw);
  reasonGroups.value = groups;
  const resolved = resolveReasonFilter(reasonFilter.value, groups);
  reasonFilter.value = resolved.reasonFilter;
  reasonSelected.value = resolved.selectedValue;
}

async function loadInfo(): Promise<void> {
  if (!active || !pipelineId.value) return;
  const seq = ++infoSeq;
  const id = pipelineId.value;
  try {
    const p = await getPipelineById(id);
    if (seq !== infoSeq || !active) return;
    if (!p || !p.id) throw new Error(legacyErrorText(p) || '加载流水线信息失败');
    numericPipelineInfoId.value = String(p.id);
    const crhUrl = buildCrhUrl(p.pipeline_id, p.name, p.feature);
    const pipelineName = p.name || '';
    info.value = {
      name: pipelineName || '-',
      version: p.version || '-',
      suiteType: p.suite_type || '-',
      tester: p.tester || '-',
      envVersion: p.env_version || '-',
      crhUrl,
    };
    titleText.value = `${pipelineName || '流水线'} - 失败分析`;
    void loadTpPlans();
  } catch (error) {
    if (seq !== infoSeq || !active) return;
    numericPipelineInfoId.value = '';
    info.value = { ...EMPTY_INFO, name: '-' };
    void loadTpPlans();
    showToast(`加载流水线信息失败: ${errorMessage(error)}`, 'error');
  }
}

async function loadTpPlans(): Promise<void> {
  if (!active || !pipelineId.value) return;
  const infoId = numericPipelineInfoId.value;
  if (!infoId) {
    tpPlans.value = [];
    tpError.value = '';
    tpLoading.value = false;
    return;
  }
  const seq = ++tpSeq;
  try {
    const result = await getPipelineTpPlans(infoId);
    if (seq !== tpSeq || !active) return;
    if (result.code !== 0) throw new Error(result.msg || '加载关联测试任务失败');
    tpPlans.value = toTpPlans(result.data);
    tpError.value = '';
    tpLoading.value = false;
  } catch (error) {
    if (seq !== tpSeq || !active) return;
    tpPlans.value = [];
    tpError.value = errorMessage(error);
    tpLoading.value = false;
  }
}

async function loadEnvStats(): Promise<void> {
  if (!active || !pipelineId.value) return;
  const seq = ++envSeq;
  try {
    const result = await getPipelineEnvStats(pipelineId.value);
    if (seq !== envSeq || !active) return;
    if (!result.data || typeof result.data !== 'object') {
      envStats.value = [];
      envError.value = true;
      envLoading.value = false;
      return;
    }
    envStats.value = toEnvStats(result.data);
    envError.value = false;
    envLoading.value = false;
  } catch (error) {
    if (seq !== envSeq || !active) return;
    void error;
    envStats.value = [];
    envError.value = true;
    envLoading.value = false;
  }
}

function toLatestBuild(data: unknown): LatestBuildSummary | null {
  if (!data || typeof data !== 'object') return null;
  const payload = data as Record<string, unknown>;
  if (!payload.has_build) return null;
  const build =
    payload.build && typeof payload.build === 'object'
      ? (payload.build as Record<string, unknown>)
      : {};
  const summary =
    payload.summary && typeof payload.summary === 'object'
      ? (payload.summary as Record<string, unknown>)
      : {};
  const rawFailures = Array.isArray(payload.failures) ? payload.failures : [];
  const failures = rawFailures.map((entry) => {
    const record =
      entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const rawEnvs = Array.isArray(record.envs) ? record.envs : [];
    return {
      caseName: record.case_name == null ? '' : String(record.case_name),
      failureReason: record.failure_reason == null ? '' : String(record.failure_reason),
      envs: rawEnvs.map((env) => (env == null ? '' : String(env))).filter(Boolean),
      envCount: Number.parseInt(String(record.env_count ?? 0), 10) || 0,
      failureRows: Number.parseInt(String(record.failure_rows ?? 0), 10) || 0,
    };
  });
  const duration =
    build.duration == null || build.duration === ''
      ? null
      : Number.parseInt(String(build.duration), 10) || 0;
  return {
    buildId: build.build_id == null ? '' : String(build.build_id),
    buildNumber: build.build_number == null ? '' : String(build.build_number),
    status: build.status == null ? '' : String(build.status),
    startTime: build.start_time == null ? '' : String(build.start_time),
    endTime: build.end_time == null ? '' : String(build.end_time),
    duration,
    buildUrl: build.build_url == null ? '' : String(build.build_url),
    total: Number.parseInt(String(summary.total ?? 0), 10) || 0,
    passed: Number.parseInt(String(summary.passed ?? 0), 10) || 0,
    failed: Number.parseInt(String(summary.failed ?? 0), 10) || 0,
    passRate: Number.parseFloat(String(summary.pass_rate ?? 0)) || 0,
    failedCaseCount: Number.parseInt(String(summary.failed_case_count ?? 0), 10) || 0,
    failures,
  };
}

async function loadLatestBuild(): Promise<void> {
  if (!active || !pipelineId.value) return;
  const seq = ++latestSeq;
  try {
    const [result, specResult] = await Promise.all([
      getPipelineLatestBuild(pipelineId.value, buildId.value || undefined),
      // 规格明细单独取：这个接口返回该次构建每条用例的规格名与结果，
      // 用例表那边是聚合口径（按用例名合并多次执行），拿不出「哪些规格过了」。
      getPipelineSpecResults(pipelineId.value, buildId.value || undefined).catch(() => null),
    ]);
    if (seq !== latestSeq || !active) return;
    const resultError = legacyErrorText(result);
    if (resultError) throw new Error(resultError);
    latestBuild.value = toLatestBuild(result.data);
    const specPayload = specResult && specResult.data ? specResult.data : null;
    specRows.value = specPayload && Array.isArray(specPayload.specs) ? specPayload.specs : [];
    latestError.value = false;
    latestLoading.value = false;
  } catch (error) {
    if (seq !== latestSeq || !active) return;
    void error;
    latestBuild.value = null;
    specRows.value = [];
    latestError.value = true;
    latestLoading.value = false;
  }
}

async function loadAllCases(): Promise<void> {
  if (!active || !pipelineId.value) return;
  const seq = ++casesSeq;
  try {
    const result = await getPipelineCasesAggregated(pipelineId.value, buildId.value || undefined);
    if (seq !== casesSeq || !active) return;
    const resultError = legacyErrorText(result);
    if (resultError) throw new Error(resultError);
    allCases.value = Array.isArray(result.data) ? result.data : [];
    applyReasonOptions(result.failure_reason_options);
    casesError.value = false;
    casesLoading.value = false;
    afterCasesRendered();
  } catch (error) {
    if (seq !== casesSeq || !active) return;
    void error;
    casesError.value = true;
    casesLoading.value = false;
  }
}

function afterCasesRendered(): void {
  const keyword = caseFilter.value.trim();
  if (filterFromFailure.value && keyword && rows.value.length > 0) {
    expandedKeys.value = rows.value
      .filter((row) => caseFailCount(row) > 0)
      .map((row) => row.__key);
  }
  clearScrollTimer();
  scrollTimer = setTimeout(() => {
    scrollTimer = null;
    scrollFrame = setTimeout(() => {
      scrollFrame = null;
      if (!active) return;
      const first = document.getElementById('pipeline-case-0');
      if (first && typeof first.scrollIntoView === 'function') {
        first.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 0);
  }, 100);
}

function onCaseFilterInput(value: unknown): void {
  const text = value == null ? '' : String(value);
  caseInput.value = text;
  if (caseFilterComposing) return;
  clearDebounce();
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    if (!active) return;
    caseFilter.value = text;
  }, 500);
}

function onCaseFilterCompositionStart(): void {
  caseFilterComposing = true;
}

function onCaseFilterCompositionEnd(event: CompositionEvent): void {
  caseFilterComposing = false;
  const target = event.target as HTMLInputElement | null;
  if (target && typeof target.value === 'string') caseInput.value = target.value;
  clearDebounce();
  if (!active) return;
  caseFilter.value = caseInput.value;
}

function onReasonFilterChange(value: unknown): void {
  const index = Number.parseInt(value == null ? '' : String(value), 10);
  const group = Number.isNaN(index) ? undefined : reasonGroups.value[index];
  reasonFilter.value = group ? group.signature : '';
  reasonSelected.value = group ? String(index) : '';
}

function onDateRangeChange(value: unknown): void {
  dateRange.value = normalizeDateRangeKey(value);
}

function clearAllFilters(): void {
  clearDebounce();
  caseInput.value = '';
  caseFilter.value = '';
  reasonFilter.value = '';
  reasonSelected.value = '';
  dateRange.value = 'all';
  expandedKeys.value = [];
}

function goPage(page: string): void {
  const router = window.ConsoleRouter;
  if (router && typeof router.go === 'function') {
    router.go(page, {});
    return;
  }
  window.switchPage?.(page, {});
}

function goBack(): void {
  goPage('test-suite');
}

function requestSyncBuilds(): void {
  if (!pipelineId.value) {
    showToast('未找到流水线ID', 'error');
    return;
  }
  dialog.warning({
    title: '同步构建',
    content: '确定要同步该流水线的构建任务和失败用例吗？',
    positiveText: '确定',
    negativeText: '取消',
    onPositiveClick: () => {
      void doSyncBuilds();
    },
  });
}

async function doSyncBuilds(): Promise<void> {
  if (!active) return;
  if (!pipelineId.value) {
    showToast('未找到流水线ID', 'error');
    return;
  }
  syncing.value = true;
  try {
    const result = await syncPipelineBuildsById(pipelineId.value);
    if (!active) return;
    const failed =
      result.success === false || (Array.isArray(result.errors) && result.errors.length > 0);
    showToast(buildSyncSummaryText(result), failed ? 'error' : 'success');
    await Promise.all([loadEnvStats(), loadLatestBuild(), loadAllCases()]);
  } catch (error) {
    if (!active) return;
    showToast(`同步失败: ${errorMessage(error)}`, 'error');
  } finally {
    syncing.value = false;
  }
}

function toggleExpanded(key: string): void {
  const index = expandedKeys.value.indexOf(key);
  if (index >= 0) {
    expandedKeys.value = expandedKeys.value.filter((item) => item !== key);
  } else {
    expandedKeys.value = [...expandedKeys.value, key];
  }
}

function rowKeyOf(row: PipelineCaseRow): string {
  return row.__key;
}

function onExpandedKeysChange(keys: Array<string | number>): void {
  expandedKeys.value = keys.map((key) => String(key));
}

function rowProps(row: PipelineCaseRow): HTMLAttributes {
  const success = caseStatusDisplay(row, dateRange.value).success;
  return {
    id: `pipeline-case-${row.__index}`,
    class: success ? 'pd-row-success' : 'pd-row-failed',
    onClick: (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.n-data-table-expand-trigger')) return;
      toggleExpanded(row.__key);
    },
  };
}

function renderCaseName(row: PipelineCaseRow): VNode {
  const parts = highlightKeywordParts(caseDisplayName(row), caseFilter.value);
  return h(
    'span',
    { class: 'pd-case-name' },
    parts.map((part) =>
      part.mark ? h('mark', { class: 'pd-case-mark' }, part.text) : part.text,
    ),
  );
}

function renderCaseStatus(row: PipelineCaseRow): VNode {
  const status = caseStatusDisplay(row, dateRange.value);
  const totalRuns = row.total_runs == null || row.total_runs === '' ? 0 : row.total_runs;
  return h('div', { class: 'pd-case-status' }, [
    h('span', { class: status.cls }, status.text),
    h(
      'span',
      { class: 'pd-case-runs' },
      `执行${String(totalRuns)}次 | 通过率${casePassRate(row)}%`,
    ),
  ]);
}

function openIssueModalWithDom(payload: {
  baseUrl: string;
  project: string;
  title: string;
  assignee: string;
  labels: string;
  description: string;
  failureId: string;
}): void {
  openIssueDraft({
    sourceType: 'failure',
    failureId: payload.failureId,
    title: payload.title,
    description: payload.description,
    baseUrl: payload.baseUrl,
    project: payload.project,
    assignee: payload.assignee,
    labels: payload.labels,
    loadConfig: false,
  });
}

async function submitFailureIssue(
  caseName: string,
  failureReason: string,
  failureId: string,
): Promise<void> {
  try {
    const gitlabConfig = await getGitlabConfig();
    let actualFailureId = failureId;
    if (!failureId || failureId === 'null' || failureId === 'undefined') {
      const createResult = await createFailureRecord({
        pipeline_id: pipelineId.value,
        case_name: caseName,
        real_case_name: caseName,
        failure_reason: failureReason.substring(0, 500),
      });
      if (!(createResult.success && createResult.id)) {
        throw new Error('创建失败记录失败');
      }
      actualFailureId = String(createResult.id);
    }
    const templateData = await getPipelineFailureIssueTemplate(actualFailureId);
    const description = resolveIssueDescription(templateData as IssueTemplateData);
    const title = buildIssueTitle(templateData.pipeline_name, caseName, failureReason);
    openIssueModalWithDom({
      baseUrl: gitlabConfig.base_url || 'http://code.sangfor.org',
      project: gitlabConfig.project || '',
      title,
      assignee: gitlabConfig.assignee || '',
      labels: (gitlabConfig.labels || []).join(', '),
      description,
      failureId: actualFailureId,
    });
  } catch (error) {
    showToast(`获取数据失败: ${errorMessage(error)}`, 'error');
  }
}

async function classifyFailure(
  detail: PipelineFailureDetail,
  caseName: string,
  failureId: string,
): Promise<void> {
  const openModal = window.openClassifyModal;
  if (typeof openModal !== 'function') {
    showToast('分类弹窗不可用', 'error');
    return;
  }
  window._classifyContext = {
    pipelineId: pipelineId.value,
    caseName,
    failureReason: detail.failure_reason || '',
  };
  try {
    await openModal(
      failureId || 'new',
      failureTypeText(detail.failure_type),
      processStatusText(detail.process_status),
      buildClassifyRowData(detail),
    );
  } catch (error) {
    showToast(`打开分类弹窗失败: ${errorMessage(error)}`, 'error');
  }
}

function openDetailPopup(detail: PipelineFailureDetail, caseName: string): void {
  detailModal.value = buildDetailPopupModel(detail, caseName);
  detailModalVisible.value = true;
}

function onDetailModalShow(value: boolean): void {
  detailModalVisible.value = value;
}

function renderFailureCard(
  detail: PipelineFailureDetail,
  detailIndex: number,
  caseName: string,
): VNode {
  const failureReason = detail.failure_reason || '未知错误';
  const failureId = detail.failure_id == null ? '' : String(detail.failure_id);
  const buildDetails = detail.build_details ?? [];
  const cfCount = Number.parseInt(String(detail.cf_count ?? 0), 10) || 0;
  const showBuildRecordCount = buildDetails.length > 0 && cfCount !== detail.count;
  const reasonCountText = `该原因失败 ${String(detail.count ?? '')} 次${
    showBuildRecordCount ? `（构建记录 ${buildDetails.length} 条）` : ''
  }`;

  const metaChildren: Array<VNode | string> = [
    h('span', { class: 'pd-meta-count' }, reasonCountText),
    h('span', { class: 'pd-meta-env' }, `环境: ${detail.env_infos || ''}`),
    h(
      'span',
      { class: `tag ${failureTypeTagClass(detail.failure_type)}` },
      failureTypeText(detail.failure_type),
    ),
  ];
  const handleTag = handleResultTag(detail.handle_result);
  if (handleTag) {
    metaChildren.push(h('span', { class: `tag ${handleTag.cls}` }, handleTag.text));
  } else {
    metaChildren.push(
      h('span', { class: 'pd-meta-muted' }, processStatusText(detail.process_status)),
    );
  }
  if (detail.cf_last_time) {
    metaChildren.push(
      h(
        'span',
        { class: 'pd-meta-muted' },
        `最近失败: ${formatPipelineDetailDateTime(detail.cf_last_time)}`,
      ),
    );
  }

  const classifyBtn = h(
    NButton,
    {
      class: 'pd-action-btn',
      size: 'small',
      onClick: () => {
        void classifyFailure(detail, caseName, failureId);
      },
    },
    () => '分类',
  );
  const detailBtn = h(
    NButton,
    {
      class: 'pd-action-btn',
      size: 'small',
      onClick: () => openDetailPopup(detail, caseName),
    },
    () => detailButtonText(detail),
  );
  const issueBtn = detail.issue_url
    ? h(
        NButton,
        {
          class: 'pd-action-btn',
          size: 'small',
          onClick: () => {
            window.open(String(detail.issue_url), '_blank', 'noopener,noreferrer');
          },
        },
        () => '查看Issue',
      )
    : h(
        NButton,
        {
          class: 'pd-action-btn',
          size: 'small',
          type: 'primary',
          onClick: () => {
            void submitFailureIssue(caseName, failureReason, failureId);
          },
        },
        () => '提交Issue',
      );

  return h(
    'div',
    { class: 'pd-failure-card', key: `${failureId}-${detailIndex}` },
    [
      h('div', { class: 'pd-failure-head' }, [
        h('div', { class: 'pd-failure-reason' }, failureReason),
        h('div', { class: 'pd-failure-actions' }, [classifyBtn, detailBtn, issueBtn]),
      ]),
      h('div', { class: 'pd-failure-meta' }, metaChildren),
    ],
  );
}

function renderExpanded(row: PipelineCaseRow): VNode {
  const status = caseStatusDisplay(row, dateRange.value);
  if (status.success) {
    return h(
      'div',
      { class: 'pd-expand pd-expand-success' },
      '✓ 所有执行均通过，无失败记录',
    );
  }
  const caseName = caseDisplayName(row);
  const details = row.failure_details ?? [];
  return h(
    'div',
    { class: 'pd-expand' },
    details.map((detail, detailIndex) => renderFailureCard(detail, detailIndex, caseName)),
  );
}

const columns = computed<DataTableColumns<PipelineCaseRow>>(() => [
  {
    type: 'expand',
    width: 48,
    renderExpand: (row) => renderExpanded(row),
  },
  {
    title: '用例名称',
    key: 'case_name',
    minWidth: 420,
    render: (row) => renderCaseName(row),
  },
  {
    title: '执行情况',
    key: 'status',
    minWidth: 420,
    render: (row) => renderCaseStatus(row),
  },
]);

function refresh(): void {
  if (!active || !pipelineId.value) return;
  void loadInfo();
  void loadEnvStats();
  void loadLatestBuild();
  void loadAllCases();
}

/** 退出「只看某次构建」，回到该流水线的全部历史聚合口径。 */
function clearBuildScope(): void {
  if (!buildId.value) return;
  buildId.value = '';
  latestLoading.value = true;
  casesLoading.value = true;
  void loadLatestBuild();
  void loadAllCases();
}

function deactivate(): void {
  active = false;
  infoSeq += 1;
  tpSeq += 1;
  envSeq += 1;
  latestSeq += 1;
  casesSeq += 1;
  clearDebounce();
  clearScrollTimer();
  pipelineId.value = '';
  buildId.value = '';
  resetState();
}

function activate(): void {
  active = true;
  infoSeq += 1;
  tpSeq += 1;
  envSeq += 1;
  latestSeq += 1;
  casesSeq += 1;
  clearDebounce();
  clearScrollTimer();
  resetState();

  const params = window.getPageParams?.('pipeline-detail') ?? {};
  const id = resolvePipelineId(params);
  if (!id) {
    missingId.value = true;
    tpLoading.value = false;
    envLoading.value = false;
    latestLoading.value = false;
    casesLoading.value = false;
    return;
  }
  pipelineId.value = id;
  buildId.value = resolveBuildId(params);

  if (params.case_filter) {
    const keyword = String(params.case_filter);
    caseInput.value = keyword;
    caseFilter.value = keyword;
    filterFromFailure.value =
      String(params.from_failure || '') === '1' || String(params.from_failure || '') === 'true';
  }
  if (params.reason_filter) {
    reasonFilter.value = String(params.reason_filter);
  }
  if (params.date_range) {
    dateRange.value = normalizeDateRangeKey(params.date_range);
  }

  void loadInfo();
  void loadEnvStats();
  void loadLatestBuild();
  void loadAllCases();
}

watch([caseFilter, reasonFilter, dateRange], () => {
  if (!active || missingId.value) return;
  afterCasesRendered();
});

function onClassifySaved(): void {
  if (!active || !pipelineId.value) return;
  void loadAllCases();
}

onMounted(() => {
  window.addEventListener('pipeline-detail-activate', activate);
  window.addEventListener('pipeline-detail-deactivate', deactivate);
  window.addEventListener('pipeline-classify-saved', onClassifySaved);
  const pageEl = document.getElementById('page-pipeline-detail');
  if (pageEl && !pageEl.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('pipeline-detail-activate', activate);
  window.removeEventListener('pipeline-detail-deactivate', deactivate);
  window.removeEventListener('pipeline-classify-saved', onClassifySaved);
  deactivate();
});

defineExpose({ activate, deactivate, refresh });
</script>

<template>
  <div class="pipeline-detail-page">
    <div class="header">
      <h1 id="pipeline-detail-title">
        <a
          v-if="info.crhUrl"
          :href="info.crhUrl"
          target="_blank"
          rel="noopener"
          class="pd-title-link"
          title="点击查看 CRH 构建列表"
          >{{ titleText }}</a
        >
        <template v-else>{{ titleText }}</template>
      </h1>
      <div class="pd-header-actions">
        <NButton class="pd-back-btn" @click="goBack">返回测试套</NButton>
        <NButton
          class="pd-sync-btn"
          type="primary"
          :loading="syncing"
          :disabled="syncing"
          @click="requestSyncBuilds"
          >同步构建</NButton
        >
      </div>
    </div>

    <div v-if="buildId" id="pd-build-scope-hint" class="pd-build-scope-hint">
      <span class="pd-build-scope-text">
        当前仅展示构建
        <strong>{{ latestBuild?.buildNumber || buildId }}</strong>
        的用例与失败统计
      </span>
      <a href="javascript:void(0)" class="pd-filter-clear" @click.prevent="clearBuildScope"
        >查看全部构建</a
      >
    </div>

    <div class="control-panel pd-info-card">
      <div class="pd-info-item pd-info-item-name">
        <div class="pd-info-label">流水线名称</div>
        <div id="pipeline-detail-info-name" class="pd-info-value">
          <a
            v-if="info.crhUrl"
            :href="info.crhUrl"
            target="_blank"
            rel="noopener"
            class="pd-info-link"
            title="点击查看 CRH 构建列表"
            >{{ info.name }}</a
          >
          <template v-else>{{ info.name }}</template>
        </div>
      </div>
      <div class="pd-info-item pd-info-item-version">
        <div class="pd-info-label">版本</div>
        <div id="pipeline-detail-info-version" class="pd-info-value">{{ info.version }}</div>
      </div>
      <div class="pd-info-item pd-info-item-type">
        <div class="pd-info-label">类型</div>
        <div id="pipeline-detail-info-type" class="pd-info-value">{{ info.suiteType }}</div>
      </div>
      <div class="pd-info-item pd-info-item-env">
        <div class="pd-info-label">环境版本</div>
        <div id="pipeline-detail-info-env" class="pd-info-value">{{ info.envVersion }}</div>
      </div>
      <div class="pd-info-item pd-info-item-tester">
        <div class="pd-info-label">责任人</div>
        <div id="pipeline-detail-info-tester" class="pd-info-value">{{ info.tester }}</div>
      </div>
    </div>

    <div class="stats-grid">
      <div class="stat-card">
        <div id="pipeline-detail-stat-total" class="stat-value pd-stat-total">
          {{ stats.total }}
        </div>
        <div class="stat-label">用例总数</div>
      </div>
      <div class="stat-card">
        <div id="pipeline-detail-stat-pending" class="stat-value pd-stat-failed">
          {{ stats.failed }}
        </div>
        <div class="stat-label">失败用例数</div>
      </div>
      <div class="stat-card">
        <div id="pipeline-detail-stat-issues" class="stat-value pd-stat-issues">
          {{ issueStatText(stats) }}
        </div>
        <div class="stat-label">问题数</div>
      </div>
      <div class="stat-card">
        <div id="pipeline-detail-stat-classified" class="stat-value pd-stat-passed">
          {{ stats.passed }}
        </div>
        <div class="stat-label">成功用例数</div>
      </div>
    </div>

    <div class="pd-section-title pd-latest-title">
      最新一次执行
      <span v-if="latestBuild" class="pd-latest-sub">{{ latestBuild.buildId }}</span>
      <span v-if="specSummary" class="pd-latest-sub">
        {{ specSummary.passed }} 项通过 / {{ specSummary.failed }} 项失败
      </span>
    </div>
    <div id="pipeline-detail-latest-build" class="pd-latest-card">
      <div v-if="latestLoading" class="empty pd-block-empty">加载中...</div>
      <div v-else-if="latestError" class="empty pd-block-empty">加载最近一次构建失败</div>
      <div v-else-if="!latestBuild" class="empty pd-block-empty">暂无执行记录，流水线跑完后自动展示</div>
      <template v-else>
        <div class="pd-latest-head">
          <div class="pd-latest-metrics">
            <div class="pd-latest-metric">
              <span class="pd-latest-value pd-stat-total">{{ latestDisplayMetrics.total }}</span>
              <span class="pd-latest-label">{{ latestDisplayMetrics.unitLabel }}</span>
            </div>
            <div class="pd-latest-metric">
              <span class="pd-latest-value pd-stat-passed">{{ latestDisplayMetrics.passed }}</span>
              <span class="pd-latest-label">通过</span>
            </div>
            <div class="pd-latest-metric">
              <span class="pd-latest-value pd-stat-failed">{{ latestDisplayMetrics.failed }}</span>
              <span class="pd-latest-label">失败</span>
            </div>
            <div class="pd-latest-metric">
              <span class="pd-latest-value">{{ latestDisplayMetrics.passRate }}%</span>
              <span class="pd-latest-label">通过率</span>
            </div>
          </div>
          <div class="pd-latest-meta">
            <span>开始 {{ formatPipelineDetailDateTime(latestBuild.startTime) }}</span>
            <span>结束 {{ formatPipelineDetailDateTime(latestBuild.endTime) }}</span>
            <a
              v-if="latestBuild.buildUrl"
              :href="latestBuild.buildUrl"
              target="_blank"
              rel="noopener"
              class="pd-link"
              >查看构建</a
            >
          </div>
        </div>

        <div v-if="specGroups.length" class="pd-spec-groups">
          <section v-for="group in specGroups" :key="group.key" class="pd-spec-group">
            <div class="pd-spec-group-head">
              <span class="pd-spec-group-title">{{ group.title }}</span>
              <span class="pd-spec-group-count">{{ group.rows.length }}</span>
            </div>
            <div class="pd-spec-list">
              <div
                v-for="row in group.rows"
                :key="row.specName"
                class="pd-spec-item"
                :class="row.result === 'failed' ? 'pd-spec-item-failed' : 'pd-spec-item-passed'"
              >
                <span class="pd-spec-dot" :class="row.result === 'failed' ? 'pd-dot-failed' : 'pd-dot-passed'"></span>
                <div class="pd-spec-body">
                  <div class="pd-spec-name">{{ row.specName }}</div>
                  <div v-if="row.failureReason" class="pd-spec-reason">{{ row.failureReason }}</div>
                  <div class="pd-spec-meta">
                    <span v-if="row.envInfo">{{ row.envInfo }}</span>
                    <span v-if="row.duration != null">耗时 {{ row.duration }}s</span>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>

        <div v-if="latestBuild.failures.length" class="pd-latest-failures">
          <div class="pd-latest-failures-title">失败用例（{{ latestBuild.failedCaseCount }}）</div>
          <div
            v-for="(item, index) in latestBuild.failures"
            :key="`${item.caseName}-${index}`"
            class="pd-latest-failure"
          >
            <div class="pd-latest-failure-name">
              {{ item.caseName }}
              <span v-if="item.envCount > 1" class="pd-latest-failure-env-multi">
                {{ item.envCount }} 个环境失败
              </span>
            </div>
            <div v-if="item.envs.length" class="pd-latest-failure-envs">
              <span v-for="env in item.envs" :key="env" class="pd-latest-failure-env">{{ env }}</span>
            </div>
            <div class="pd-latest-failure-reason">{{ item.failureReason || '未知错误' }}</div>
          </div>
        </div>
      </template>
    </div>

    <div class="pd-section-title">关联测试任务</div>
    <div id="pipeline-detail-tp-plans" class="pd-tp-plans">
      <div v-if="tpLoading" class="empty pd-block-empty">加载中...</div>
      <div v-else-if="tpError" class="empty pd-block-empty">
        加载关联测试任务失败: {{ tpError }}
      </div>
      <div v-else-if="tpPlans.length === 0" class="pd-tp-empty">
        该流水线尚未关联测试任务。前往「
        <a href="#test-cases" class="pd-link" @click.prevent="goPage('test-cases')">测试用例</a>
        」页绑定 →
      </div>
      <div v-else class="pd-tp-chips">
        <div
          v-for="(plan, index) in tpPlans"
          :key="plan.planId || `plan-${index}`"
          class="pd-tp-chip"
        >
          <span>{{ plan.planName || `Plan #${plan.planId}` }}</span>
        </div>
      </div>
    </div>

    <div class="pd-section-title">已执行环境</div>
    <div id="pipeline-detail-env-grid" class="pd-env-grid">
      <div v-if="envLoading" class="stat-card pd-env-card">
        <div class="empty pd-block-empty">加载中...</div>
      </div>
      <div v-else-if="envError" class="stat-card pd-env-card">
        <div class="empty pd-block-empty">加载失败</div>
      </div>
      <div v-else-if="envStats.length === 0" class="stat-card pd-env-card">
        <div class="empty pd-block-empty">暂无环境数据</div>
      </div>
      <template v-else>
        <div
          v-for="(env, index) in envStats"
          :key="`${env.envInfo}-${index}`"
          class="stat-card pd-env-card"
        >
          <div class="pd-env-name">{{ env.envInfo }}</div>
          <div class="pd-env-failures">
            失败次数: <span class="pd-env-failure-count">{{ env.totalFailures }}</span>
          </div>
        </div>
      </template>
    </div>

    <div class="pd-case-toolbar">
      <div class="pd-section-title pd-case-title">用例列表</div>
      <div class="pd-case-controls">
        <div
          class="pd-case-filter-wrap"
          @compositionstart="onCaseFilterCompositionStart"
          @compositionend="onCaseFilterCompositionEnd"
        >
          <NInput
            class="pd-case-filter-input"
            :value="caseInput"
            :input-props="{ id: 'pipeline-detail-case-filter' }"
            placeholder="按用例名过滤..."
            @update:value="onCaseFilterInput"
          />
        </div>
        <NSelect
          id="pipeline-detail-reason-filter"
          class="pd-reason-select"
          :value="reasonSelected"
          :options="reasonSelectOptions"
          aria-label="失败原因"
          @update:value="onReasonFilterChange"
        />
        <NSelect
          id="pipeline-detail-date-range"
          class="pd-date-select"
          :value="dateRange"
          :options="dateRangeOptions"
          aria-label="日期范围"
          @update:value="onDateRangeChange"
        />
        <NButton class="pd-clear-btn" @click="clearAllFilters">清除</NButton>
      </div>
    </div>

    <div id="pipeline-detail-case-list" class="table-container pd-case-list">
      <div v-if="missingId" class="empty">缺少流水线ID参数</div>
      <div v-else-if="casesLoading" class="empty">加载中...</div>
      <div v-else-if="casesError" class="empty">加载失败</div>
      <template v-else>
        <div v-if="hasAnyFilter" class="pd-filter-hint">
          <span>已过滤：</span>
          <template v-for="(part, index) in hintParts" :key="part.label">
            <span v-if="index > 0"> + </span>
            <span>{{ part.label }}「<strong>{{ part.value }}</strong>」</span>
          </template>
          <span> 显示 {{ rows.length }} / {{ allCases.length }} 条</span>
          <a
            href="javascript:void(0)"
            class="pd-filter-clear"
            @click.prevent="clearAllFilters"
            >清除所有过滤</a
          >
        </div>
        <div v-if="rows.length === 0" class="empty">
          <template v-if="emptyReasons.length > 0"
            >没有匹配的用例（{{ emptyReasons.join(' + ') }}）</template
          >
          <template v-else>暂无用例记录</template>
        </div>
        <NDataTable
          v-else
          :columns="columns"
          :data="pagedRows"
          :row-key="rowKeyOf"
          :expanded-row-keys="expandedKeys"
          :row-props="rowProps"
          :max-height="600"
          :pagination="casePagination"
          @update:expanded-row-keys="onExpandedKeysChange"
        />
      </template>
    </div>

    <NModal
      :show="detailModalVisible"
      preset="card"
      :title="detailModal?.title ?? ''"
      :style="{ width: '780px' }"
      @update:show="onDetailModalShow"
    >
      <div v-if="detailModal" class="pd-detail-modal-body">
        <div class="pd-modal-section">
          <strong>失败原因:</strong>
          <pre class="pd-modal-reason">{{ detailModal.failureReason }}</pre>
        </div>
        <div class="pd-modal-section">
          <strong>涉及环境:</strong> {{ detailModal.envInfos || '-' }}
        </div>
        <template v-if="detailModal.emptyText">
          <div class="pd-modal-empty">{{ detailModal.emptyText }}</div>
        </template>
        <template v-else>
          <div class="pd-modal-total">{{ detailModal.totalText }}</div>
          <div class="pd-modal-groups">
            <div
              v-for="(group, groupIndex) in detailModal.groups"
              :key="group.key"
              class="pd-modal-group"
            >
              <div class="pd-modal-group-head">
                <span class="pd-modal-group-seq">#{{ groupIndex + 1 }}</span>
                <span class="pd-modal-group-label">{{ group.label }}</span>
                <span
                  v-if="group.caseName"
                  class="pd-modal-case"
                  :title="group.caseName"
                  >{{ group.caseName }}</span
                >
                <span v-if="group.envInfo" class="pd-modal-meta"
                  >环境: {{ group.envInfo }}</span
                >
                <span v-if="group.timeText" class="pd-modal-meta">{{ group.timeText }}</span>
                <span class="pd-modal-fail-count">失败 {{ group.failCount }} 次</span>
                <a
                  v-for="(url, linkIndex) in group.buildLinks"
                  :key="`${url}-${linkIndex}`"
                  class="pd-build-link"
                  :href="url"
                  target="_blank"
                  rel="noopener"
                  >查看构建</a
                >
              </div>
              <div v-if="group.failures.length > 0" class="pd-modal-failures">
                <div
                  v-for="(failure, failureIndex) in group.failures"
                  :key="`${failure.cidShort}-${failureIndex}`"
                  class="pd-modal-failure"
                >
                  <span>└─ 失败 {{ failureIndex + 1 }}:</span>
                  <span v-if="failure.envInfo">环境: {{ failure.envInfo }}</span>
                  <span v-if="failure.time">时间: {{ failure.time }}</span>
                  <span v-if="failure.cidShort" class="pd-modal-cid"
                    >#{{ failure.cidShort }}</span
                  >
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
    </NModal>
  </div>
</template>

<style scoped>
.pipeline-detail-page,
.pd-detail-modal-body {
  --pd-fs-11: 11px;
  --pd-fs-12: 12px;
  --pd-fs-13: 13px;
  --pd-fs-14: 14px;
  --pd-fs-15: 15px;
  --pd-fs-18: 18px;
  --pd-fw-500: 500;
  --pd-fw-600: 600;
  --pd-radius-3: 3px;
  --pd-radius-4: 4px;
  --pd-radius-6: 6px;
  --pd-radius-8: 8px;
  --pd-radius-16: 16px;
  --pd-color-c-soft: color-mix(in srgb, var(--c) 8%, transparent);
  --pd-color-c-border: color-mix(in srgb, var(--c) 25%, transparent);
  --pd-color-g-soft: color-mix(in srgb, var(--g) 5%, transparent);
  --pd-color-r-soft: color-mix(in srgb, var(--r) 5%, transparent);
  --pd-color-y-soft: color-mix(in srgb, var(--y) 40%, transparent);
  --pd-color-focus-ring: color-mix(in srgb, var(--c) 15%, transparent);
}

.pipeline-detail-page {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
}

.pipeline-detail-page > .header {
  flex-wrap: wrap;
  gap: 12px;
}

.pd-header-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.pd-title-link {
  color: inherit;
  text-decoration: none;
}

.pd-info-card {
  display: flex;
  gap: 24px;
  flex-wrap: wrap;
  padding: 20px;
}

.pd-info-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pd-info-item-name {
  min-width: 150px;
}

.pd-info-item-version,
.pd-info-item-type {
  min-width: 100px;
}

.pd-info-item-env {
  min-width: 120px;
}

.pd-info-item-tester {
  min-width: 150px;
}

.pd-info-label {
  font-size: var(--pd-fs-12);
  color: var(--t2);
}

.pd-info-value {
  font-size: var(--pd-fs-15);
  font-weight: var(--pd-fw-500);
  word-break: break-all;
}

.pd-info-link {
  color: inherit;
  text-decoration: none;
  cursor: pointer;
}

.pd-stat-total {
  color: var(--c);
}

.pd-stat-failed {
  color: var(--r);
}

.pd-stat-issues {
  color: var(--y);
}

.pd-stat-passed {
  color: var(--g);
}

.pd-section-title {
  font-size: var(--pd-fs-18);
  font-weight: var(--pd-fw-600);
  margin-bottom: 16px;
}

.pd-latest-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 20px;
  border: 1px solid var(--pd-color-c-border, rgba(0, 0, 0, 0.08));
  border-radius: var(--pd-radius-8, 8px);
  background: var(--pd-bg-card, rgba(255, 255, 255, 0.6));
}

.pd-latest-sub {
  margin-left: 8px;
  font-size: var(--pd-fs-12, 12px);
  font-weight: var(--pd-fw-500, 500);
  opacity: 0.65;
}

.pd-latest-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.pd-latest-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 24px;
}

.pd-latest-metric {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.pd-latest-value {
  font-size: var(--pd-fs-18, 18px);
  font-weight: var(--pd-fw-600, 600);
}

.pd-latest-label {
  font-size: var(--pd-fs-12, 12px);
  opacity: 0.7;
}

.pd-latest-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  font-size: var(--pd-fs-12, 12px);
  opacity: 0.75;
}

.pd-latest-failures {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 260px;
  overflow-y: auto;
}

.pd-latest-empty {
  font-size: var(--pd-fs-13, 13px);
  opacity: 0.65;
}

.pd-latest-failure {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border-radius: var(--pd-radius-6, 6px);
  background: var(--pd-color-r-soft, rgba(255, 0, 0, 0.05));
}

.pd-latest-failure-name {
  font-size: var(--pd-fs-13, 13px);
  font-weight: var(--pd-fw-500, 500);
}

.pd-latest-failure-env {
  margin-left: 8px;
  font-size: var(--pd-fs-11, 11px);
  opacity: 0.65;
}

.pd-latest-failure-envs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 4px;
}

.pd-latest-failure-env-multi {
  margin-left: 6px;
  padding: 0 6px;
  font-size: var(--pd-fs-12);
  line-height: 18px;
  color: var(--pd-color-r);
  background: var(--pd-color-r-soft);
  border-radius: var(--pd-radius-6);
  font-weight: var(--pd-fw-600);
}

.pd-latest-failure-reason {
  font-size: var(--pd-fs-12, 12px);
  opacity: 0.8;
  word-break: break-word;
}


/* 规格结果分组：失败组在前，组内按模块归类 */
.pd-spec-groups {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: 420px;
  overflow-y: auto;
  padding-right: 4px;
}

.pd-spec-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pd-spec-group-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--pd-color-c-border, rgba(0, 0, 0, 0.06));
}

.pd-spec-group-title {
  font-size: var(--pd-fs-13, 13px);
  font-weight: var(--pd-fw-600, 600);
}

.pd-spec-group-count {
  font-size: var(--pd-fs-11, 11px);
  opacity: 0.6;
}

.pd-spec-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pd-spec-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--pd-radius-6, 6px);
  background: var(--pd-color-g-soft, rgba(0, 160, 0, 0.04));
}

.pd-spec-item-failed {
  background: var(--pd-color-r-soft, rgba(255, 0, 0, 0.05));
}

.pd-spec-dot {
  flex: none;
  width: 8px;
  height: 8px;
  margin-top: 5px;
  border-radius: var(--pd-radius-4);
}

.pd-dot-passed {
  background: var(--pd-color-g, #18a058);
}

.pd-dot-failed {
  background: var(--pd-color-r, #d03050);
}

.pd-spec-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.pd-spec-name {
  font-size: var(--pd-fs-13, 13px);
  line-height: 1.4;
  word-break: break-word;
}

.pd-spec-reason {
  font-size: var(--pd-fs-12, 12px);
  line-height: 1.4;
  opacity: 0.8;
  word-break: break-word;
}

.pd-spec-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: var(--pd-fs-11, 11px);
  opacity: 0.6;
}

.pd-spec-duration {
  font-size: var(--pd-fs-11, 11px);
  opacity: 0.6;
}

.pd-latest-failures-title {
  font-size: var(--pd-fs-12, 12px);
  font-weight: var(--pd-fw-600, 600);
  opacity: 0.8;
  margin-bottom: 2px;
}

.pd-tp-plans {
  margin-bottom: 24px;
  min-height: 40px;
}

.pd-block-empty {
  padding: 10px;
}

.pd-tp-empty {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  color: var(--t2);
  font-size: var(--pd-fs-13);
  flex-wrap: wrap;
}

.pd-link {
  color: var(--c);
}

.pd-tp-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.pd-tp-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  background: var(--pd-color-c-soft);
  border: 1px solid var(--pd-color-c-border);
  border-radius: var(--pd-radius-16);
  font-size: var(--pd-fs-13);
}

.pd-env-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 12px;
  margin-bottom: 24px;
}

.pd-env-card {
  padding: 16px;
}

.pd-env-name {
  font-size: var(--pd-fs-15);
  font-weight: var(--pd-fw-600);
  color: var(--c);
  margin-bottom: 8px;
  word-break: break-all;
}

.pd-env-failures {
  font-size: var(--pd-fs-13);
  color: var(--t2);
}

.pd-env-failure-count {
  color: var(--r);
}

.pd-case-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
  flex-wrap: wrap;
  gap: 8px;
}

.pd-case-title {
  margin-bottom: 0;
}

.pd-case-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pd-case-filter-input {
  width: 220px;
  height: 34px;
  font-size: var(--pd-fs-13);
  border-radius: var(--pd-radius-6);
}

.pd-case-filter-input:deep(.n-input__state-border) {
  border-radius: var(--pd-radius-6);
}

.pd-case-filter-input:deep(.n-input--focus .n-input__state-border) {
  border: 1px solid var(--c);
  box-shadow: 0 0 0 3px var(--pd-color-focus-ring);
}

.pd-case-filter-input:deep(.n-input input) {
  font-size: var(--pd-fs-13);
}

.pd-case-filter-input:deep(.n-input input:focus-visible) {
  outline: none !important;
}

.pd-reason-select {
  width: 260px;
}

.pd-date-select {
  width: 140px;
}

.pd-filter-hint {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 8px 12px;
  background: var(--pd-color-c-soft);
  border: 1px solid var(--pd-color-c-border);
  border-radius: var(--pd-radius-6);
  margin-bottom: 12px;
  font-size: var(--pd-fs-13);
  color: var(--c);
}

/* 只看某次构建时的范围提示：与「已过滤」提示同形但配色偏中性，避免和筛选条件混淆 */
.pd-build-scope-hint {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 8px 12px;
  margin-bottom: 12px;
  background: var(--surface-2, rgba(0, 0, 0, 0.03));
  border: 1px solid var(--bd, rgba(0, 0, 0, 0.1));
  border-radius: var(--pd-radius-6);
  font-size: var(--pd-fs-13);
  color: var(--t2, #666);
}

.pd-build-scope-text strong {
  color: var(--t, #222);
  font-family: var(--mono, monospace);
}

.pd-filter-clear {
  color: var(--c);
  margin-left: 8px;
  text-decoration: underline;
  cursor: pointer;
}

.pd-case-list :deep(tr.pd-row-success td) {
  background: var(--pd-color-g-soft);
}

.pd-case-list :deep(tr.pd-row-failed td) {
  background: var(--pd-color-r-soft);
}

/*
 * 用例列表尽量吃满页面宽度：表格用 min-width 撑开，列不会再被压成两三个字宽换行；
 * 窗口再窄也不会把列挤扁，而是由 naive-ui 的横向滚动接管。
 */
.pd-case-list :deep(.n-data-table) {
  width: 100%;
}

.pd-case-list :deep(.n-data-table-base-table) {
  min-width: 960px;
}

.pd-case-name {
  font-size: var(--pd-fs-15);
  font-weight: var(--pd-fw-500);
  color: var(--c);
  word-break: break-all;
}

.pd-case-mark {
  background: var(--pd-color-y-soft);
  border-radius: var(--pd-radius-4);
  padding: 0 2px;
  color: inherit;
}

.pd-case-status {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pd-case-runs {
  color: var(--t2);
  font-size: var(--pd-fs-13);
}

.pd-expand {
  padding: 4px 0 8px;
}

.pd-expand-success {
  padding: 16px;
  color: var(--g);
}

.pd-failure-card {
  background: var(--surface);
  border: 1px solid var(--bd);
  border-radius: var(--pd-radius-8);
  padding: 16px;
  margin-bottom: 12px;
}

.pd-failure-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.pd-failure-reason {
  flex: 1;
  font-size: var(--pd-fs-14);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
}

.pd-failure-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.pd-failure-meta {
  display: flex;
  gap: 16px;
  align-items: center;
  font-size: var(--pd-fs-13);
  flex-wrap: wrap;
}

.pd-meta-count {
  color: var(--y);
  font-weight: var(--pd-fw-600);
}

.pd-meta-env {
  color: var(--t2);
}

.pd-meta-muted {
  color: var(--t2);
  font-size: var(--pd-fs-12);
}

.pd-detail-modal-body {
  display: flex;
  flex-direction: column;
}

.pd-modal-section {
  margin-bottom: 16px;
  font-size: var(--pd-fs-13);
}

.pd-modal-reason {
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--r);
  margin-top: 8px;
  font-size: var(--pd-fs-13);
  font-family: monospace;
}

.pd-modal-empty {
  color: var(--t2);
  padding: 16px 0;
}

.pd-modal-total {
  margin-bottom: 8px;
  color: var(--t2);
  font-size: var(--pd-fs-13);
}

.pd-modal-groups {
  max-height: 500px;
  overflow-y: auto;
  border: 1px solid var(--bd);
  border-radius: var(--pd-radius-4);
}

.pd-modal-group {
  border-bottom: 1px solid var(--bd);
}

.pd-modal-group:last-child {
  border-bottom: none;
}

.pd-modal-group-head {
  padding: 10px 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pd-modal-group-seq {
  color: var(--t2);
  min-width: 30px;
  font-weight: var(--pd-fw-500);
}

.pd-modal-group-label {
  color: var(--c);
  font-family: monospace;
  font-size: var(--pd-fs-12);
  font-weight: var(--pd-fw-500);
}

.pd-modal-case {
  color: var(--c);
  font-size: var(--pd-fs-12);
  font-weight: var(--pd-fw-500);
  background: var(--th-bg, var(--bg2));
  padding: 2px 8px;
  border-radius: var(--pd-radius-4);
  max-width: 480px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pd-modal-meta {
  color: var(--t2);
  font-size: var(--pd-fs-11);
}

.pd-modal-fail-count {
  color: var(--bug, var(--r));
  font-weight: var(--pd-fw-500);
  font-size: var(--pd-fs-12);
}

.pd-build-link {
  color: var(--c);
  text-decoration: none;
  background: var(--pd-color-c-soft);
  padding: 4px 8px;
  border-radius: var(--pd-radius-4);
  font-size: var(--pd-fs-12);
}

.pd-modal-failures {
  margin-top: 6px;
  padding-left: 32px;
  padding-bottom: 8px;
}

.pd-modal-failure {
  padding: 4px 0;
  color: var(--t2);
  font-size: var(--pd-fs-11);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pd-modal-cid {
  font-family: monospace;
  color: var(--y);
  background: var(--pd-color-y-soft);
  padding: 1px 6px;
  border-radius: var(--pd-radius-3);
}
</style>
