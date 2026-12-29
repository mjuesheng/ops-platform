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
import { NButton, NDataTable, NInput, NSelect, type DataTableColumns } from 'naive-ui';
import {
  getAnalysisSuites,
  getCasesEnvironments,
  getFailures,
  getFailuresByReasons,
  getFailuresGroupedByReason,
  getFailuresOverview,
  getBatchBuildSyncProgress,
  getRecentPipelineBuilds,
  startBatchBuildSync,
  getTestScenes,
} from '../../api/pipeline';
import type { FailureRow, TestSceneRow } from '../../api/pipeline';
import { openIssueModal } from '../issues/issueDraft';
import {
  CASE_PAGE_SIZE_OPTIONS,
  DATE_RANGE_OPTIONS,
  DEFAULT_CASE_PAGE_SIZE,
  FAILURE_TYPE_FILTER_OPTIONS,
  HANDLE_RESULT_FILTER_OPTIONS,
  TEST_RESULT_FILTER_OPTIONS,
  batchSelectedCountText,
  buildDurationText,
  buildFailureListQuery,
  buildSimilarQuery,
  buildStatusBadge,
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
  normalizeAnalysisSuiteCandidates,
  normalizeAnalysisSuites,
  normalizeCasePageSize,
  normalizeEnvRows,
  normalizeOverview,
  normalizeRecentBuilds,
  parseColumnFilters,
  parseServerSort,
  parseSimilarGroups,
  recentBuildSummaryText,
  responseErrorText,
  testResultBadge,
  truncateText,
  unclassifiedColor,
  type AnalysisView,
  type EnvStatRow,
  type FailDateRange,
  type FailViewMode,
  type FailureOverviewData,
  type AnalysisSuiteRowView,
  type RecentBuildRow,
  type SimilarGroupRow,
  type SortDirection,
} from './pipelineAnalysisModel';
import PipelineFailSimilar from './PipelineFailSimilar.vue';
import AnalysisSuiteConfigModal from './AnalysisSuiteConfigModal.vue';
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
const dateRange = ref<FailDateRange>('today');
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

// 最近执行（失败分析页顶部：先看最近跑过哪些流水线，再点进去看某一次的详情）
const recentRows = ref<RecentBuildRow[]>([]);
const recentLoading = ref(false);
const recentError = ref('');
/**
 * 上方列表手动勾选的构建（row.__key）。
 * 空数组 = 不额外收窄，下方失败用例跟随「时间 + 测试套 → 列出来的全部构建」。
 */
const recentCheckedKeys = ref<string[]>([]);
const recentKeyword = ref('');
const recentKeywordInput = ref('');
// 需要分析的测试套（后端 analysis_suite 白名单）。只读展示 + 页内多选筛选，
// 增删在「测试套配置」弹窗里做。
const recentSuites = ref<AnalysisSuiteRowView[]>([]);
/**
 * 该产品下「全部可选」的流水线（后端 available，来自 pipeline_info）。
 * 下拉框用它做候选，所以除了已配置的测试套，还能勾选其它流水线；
 * 已配置的那几条默认勾上，用户不动就是「分析配置的测试套」。
 */
const recentSuiteCandidates = ref<AnalysisSuiteRowView[]>([]);
const recentSuiteIds = ref<string[]>([]);
// 用例列表每页条数：10/20/50，默认 10
const casePageSize = ref<number>(DEFAULT_CASE_PAGE_SIZE);
// 测试套配置弹窗
const suiteConfigShow = ref(false);

// 手动同步（按当前勾选的测试套同步构建）。
// 后端是后台跑 + 轮询进度：单条流水线要 40~60 秒，同步 3 条就两三分钟，
// 直接等响应会被网关超时切断。
const syncRunning = ref(false);
const syncJobId = ref('');
const syncTotal = ref(0);
const syncDone = ref(0);
const syncCurrent = ref('');
const syncMessage = ref('');
const syncMessageTone = ref<'info' | 'warn' | 'error'>('info');
let syncTimer: number | null = null;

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
let recentSeq = 0;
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
  // 筛选范围里没有任何执行记录 → 总览必须归零，不能显示全量历史
  if (failureScopeEmpty.value) {
    overviewData.value = normalizeOverview({});
    overviewStatus.value = 'loaded';
    return;
  }
  const controller = trackController();
  try {
    /*
     * 总览必须和列表同口径：带上当前时间范围 + 勾选的测试套 + 勾选的构建。
     * 依赖 recentRows/failureScopeBuildIds，所以调用方必须先 await loadRecentBuilds()。
     */
    const raw = await getFailuresOverview(
      {
        dateRange: failureScopeBuildIds.value.length > 0 ? 'all' : dateRange.value,
        pipelineIds: recentSuiteIds.value,
        buildIds: failureScopeBuildIds.value,
      },
      controller.signal,
    );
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
    // 用用户选的每页条数，否则切了 20/50 仍按 10 条请求，翻页会错位
    limit: casePageSize.value,
    dateRange: dateRange.value,
    groupSimilar: groupSimilar.value,
    sceneId: sceneFilterId.value,
    search: searchQuery.value,
    sortColumn: failSortColumn.value,
    sortDirection: failSortDirection.value,
    filters: failFilters.value,
    pipelineIds: recentSuiteIds.value,
    buildIds: failureScopeBuildIds.value,
  });
}

async function loadFailureList(): Promise<void> {
  const seq = ++listSeq;
  failLoading.value = true;
  failError.value = '';
  // 同上：范围内没跑过流水线，失败用例就是 0 条
  if (failureScopeEmpty.value) {
    failRows.value = [];
    failTotal.value = 0;
    failLoading.value = false;
    return;
  }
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
    const result = await getTestScenes(controller.signal);
    if (seq !== sceneSeq) return;
    if (responseErrorText(result)) {
      scenes.value = [];
      scenesError.value = '场景加载失败';
      scenesLoaded.value = false;
      return;
    }
    scenes.value = Array.isArray(result.data) ? result.data : [];
  } catch (error) {
    void error;
    if (seq !== sceneSeq) return;
    scenes.value = [];
    scenesError.value = '场景加载失败';
    scenesLoaded.value = false;
  } finally {
    controllers.delete(controller);
  }
}

async function loadSimilarList(): Promise<void> {
  const seq = ++similarSeq;
  detailSeq += 1;
  selectedSignature.value = '';
  detailSignature.value = '';
  detailMemberCount.value = 0;
  detailSelected.value = false;
  detailRows.value = [];
  detailError.value = '';
  detailLoading.value = false;
  similarLoading.value = true;
  similarError.value = '';
  if (failureScopeEmpty.value) {
    similarGroups.value = [];
    similarLoading.value = false;
    return;
  }
  const controller = trackController();
  try {
    const result = await getFailuresGroupedByReason(
      buildSimilarQuery({
        dateRange: dateRange.value,
        sceneId: sceneFilterId.value,
        buildIds: failureScopeBuildIds.value,
      }),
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
    const scopeBuildIds = failureScopeBuildIds.value;
    const result = await getFailuresByReasons(
      rawReasons,
      {
        limit: '500',
        // 有构建集合时时间已经由构建集合表达，不要再拿 cf.create_time 二次截断
        date_range: scopeBuildIds.length > 0 ? 'all' : dateRange.value,
        build_ids: scopeBuildIds.length > 0 ? scopeBuildIds.join(',') : undefined,
      },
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

async function loadRecentBuilds(): Promise<void> {
  const seq = ++recentSeq;
  recentLoading.value = true;
  recentError.value = '';
  const controller = trackController();
  try {
    const result = await getRecentPipelineBuilds(
      {
        range: dateRange.value,
        pipeline_id: recentKeyword.value,
        suiteIds: recentSuiteIds.value,
        onlySuites: !recentSuiteIds.value.length,
        limit: 200,
      },
      controller.signal,
    );
    if (seq !== recentSeq) return;
    const errorText = responseErrorText(result);
    if (errorText) {
      recentRows.value = [];
      recentError.value = errorText;
      return;
    }
    recentRows.value = normalizeRecentBuilds(result.data);
  } catch (error) {
    void error;
    if (seq !== recentSeq) return;
    recentRows.value = [];
    recentError.value = '加载失败';
  } finally {
    controllers.delete(controller);
    if (seq === recentSeq) recentLoading.value = false;
  }
}

/**
 * 拉取「需要分析的测试套」白名单。
 * 首次加载默认全选：用户打开页面就看到配置的三个测试套今天跑了什么，
 * 不需要先去筛选框里勾一遍。
 */
async function loadRecentSuites(): Promise<void> {
  try {
    const result = await getAnalysisSuites();
    const list = normalizeAnalysisSuites(result.data);
    recentSuites.value = list;
    // available 是该产品下全部流水线，拿来做下拉候选（含没进白名单的）
    const candidates = normalizeAnalysisSuiteCandidates(result.available);
    recentSuiteCandidates.value = candidates.length ? candidates : list;
    const configured = list.filter((row) => !row.missing).map((row) => row.pipeline_id);
    // 默认勾选「已配置的测试套」；用户之前勾过的若仍可选就保留
    const selectable = new Set(recentSuiteCandidates.value.filter((r) => !r.missing).map((r) => r.pipeline_id));
    const keep = recentSuiteIds.value.filter((id) => selectable.has(id));
    recentSuiteIds.value = keep.length ? keep : configured.filter((id) => selectable.has(id));
  } catch (error) {
    void error;
    recentSuites.value = [];
    recentSuiteCandidates.value = [];
  }
}

/**
 * 测试套多选变化：这是「要分析哪些测试套」的唯一入口。
 * 上面「最近执行」列表和下面失败用例列表都按它过滤，两边保持一致。
 */
function onRecentSuitesChange(value: unknown): void {
  recentSuiteIds.value = Array.isArray(value)
    ? value.map((item) => String(item)).filter(Boolean)
    : [];
  failPage.value = 1;
  // 构建集合变了 → 失败用例的统计范围跟着变，必须先拉完「最近执行」再查下面。
  void reloadRecentAndFailures(failView.value === 'similar');
}

/** 先刷新「最近执行」（决定统计范围），再刷新下方依赖它的列表。 */
async function reloadRecentAndFailures(alsoSimilar: boolean): Promise<void> {
  await loadRecentBuilds();
  // 总览卡片和列表同口径，构建集合一变就必须一起刷，否则卡片数字和列表对不上
  if (alsoSimilar) {
    await Promise.all([loadOverview(), loadSimilarList()]);
    return;
  }
  await Promise.all([loadOverview(), loadFailureList()]);
}

/** 配置弹窗里增删完成 → 重新拉白名单，勾选状态跟着收敛，再刷一次列表。 */
/**
 * 停止轮询（组件卸载、同步结束后都要清，否则定时器泄漏）。
 */
function stopSyncPolling(): void {
  if (syncTimer !== null) {
    window.clearInterval(syncTimer);
    syncTimer = null;
  }
}

/**
 * 点「立即同步」：同步当前勾选的测试套。
 *
 * 请求只负责启动（后台跑），真正的进度靠 syncPollOnce 轮询。
 * 同步结束后自动 refresh 一次，用户不需要再手动刷。
 */
async function onSyncSelected(): Promise<void> {
  if (syncRunning.value) return;
  const ids = recentSuiteIds.value.filter(Boolean);
  if (!ids.length) {
    syncMessage.value = '请先在上方勾选要同步的测试套';
    syncMessageTone.value = 'warn';
    return;
  }

  syncMessage.value = '';
  syncMessageTone.value = 'info';

  try {
    const result = await startBatchBuildSync(ids);
    if (!result?.started) {
      syncMessage.value = String(result?.error || result?.message || '') || (result?.reason === 'manual_sync_busy'
        ? '已有同步在进行中，请等当前这轮跑完'
        : '同步启动失败');
      syncMessageTone.value = 'warn';
      return;
    }
    syncRunning.value = true;
    syncJobId.value = String(result.job_id || '');
    if (!syncJobId.value) {
      syncRunning.value = false;
      syncMessage.value = '同步任务未返回任务编号，请重试';
      syncMessageTone.value = 'error';
      return;
    }
    syncTotal.value = Number(result.total || ids.length);
    syncDone.value = 0;
    syncCurrent.value = '';
    syncMessage.value = `已开始同步 ${syncTotal.value} 个测试套，预计需要几分钟`;
    syncMessageTone.value = 'info';
    stopSyncPolling();
    syncTimer = window.setInterval(() => { void syncPollOnce(); }, 3000);
  } catch (error) {
    void error;
    syncMessage.value = '同步启动失败，请检查网络或后端日志';
    syncMessageTone.value = 'error';
    syncRunning.value = false;
  }
}

/**
 * 轮询一次同步进度；跑完就停轮询 + 刷新页面数据（同步的目的就是看到新数据）。
 */
async function syncPollOnce(): Promise<void> {
  if (!syncJobId.value) return;
  try {
    const result = await getBatchBuildSyncProgress(syncJobId.value);
    if (result?.success === false) {
      stopSyncPolling();
      syncRunning.value = false;
      syncMessage.value = String(result.error || result.message || '同步任务读取失败');
      syncMessageTone.value = 'error';
      return;
    }
    const data = result?.data || {};
    syncTotal.value = Number(data.total || syncTotal.value || 0);
    syncDone.value = Number(data.done || 0);
    syncCurrent.value = String(data.current || '');

    if (data.running) {
      syncRunning.value = true;
      return;
    }

    // 跑完了
    stopSyncPolling();
    syncRunning.value = false;
    const errors = Array.isArray(data.errors) ? data.errors : [];
    const synced = data.synced || {};
    if (errors.length) {
      syncMessage.value = `同步完成，${errors.length} 个测试套失败；新增构建 ${synced.builds || 0} 个`;
      syncMessageTone.value = 'warn';
    } else {
      syncMessage.value = `同步完成：新增/更新构建 ${synced.builds || 0} 个，用例 ${synced.cases || 0} 条`;
      syncMessageTone.value = 'info';
    }
    // 同步的意义就是把新数据拉进库，跑完必须重查，否则列表还是旧的
    failPage.value = 1;
    await reloadRecentAndFailures(failView.value === 'similar');
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('不存在') || message.includes('无权访问')) {
      stopSyncPolling();
      syncRunning.value = false;
      syncMessage.value = '同步任务已失效，请重新发起同步';
      syncMessageTone.value = 'error';
    }
    // 临时网络失败不打断，下一轮再试。
  }
}

async function onSuiteConfigChanged(): Promise<void> {
  await loadRecentSuites();
  failPage.value = 1;
  await reloadRecentAndFailures(failView.value === 'similar');
}

/** 候选里所有可选项（= 全部可选流水线，不含已删除的）。 */
const selectableSuiteIds = computed<string[]>(() => {
  const rows = recentSuiteCandidates.value.length ? recentSuiteCandidates.value : recentSuites.value;
  return rows.filter((row) => !row.missing).map((row) => row.pipeline_id);
});

/** 已配置的测试套（默认勾选的那几个）。 */
const configuredSuiteIds = computed<string[]>(() =>
  recentSuites.value.filter((row) => !row.missing).map((row) => row.pipeline_id),
);

/** 当前勾选是否等于「默认那三个」。 */
const isDefaultSuiteSelection = computed<boolean>(() => {
  const d = configuredSuiteIds.value;
  const cur = recentSuiteIds.value;
  if (d.length !== cur.length) return false;
  const set = new Set(d);
  return cur.every((id) => set.has(id));
});

/** 勾选全部可选流水线。 */
function selectAllRecentSuites(): void {
  recentSuiteIds.value = [...selectableSuiteIds.value];
  failPage.value = 1;
  void reloadRecentAndFailures(failView.value === 'similar');
}

/** 回到「默认只分析已配置的测试套」。 */
function resetRecentSuites(): void {
  recentSuiteIds.value = [...configuredSuiteIds.value];
  failPage.value = 1;
  void reloadRecentAndFailures(failView.value === 'similar');
}

/** 用例列表每页条数变化：两个分页都回到第一页，避免停在已不存在的页码。 */
function onCasePageSizeChange(value: unknown): void {
  const size = normalizeCasePageSize(value);
  if (size === casePageSize.value) return;
  casePageSize.value = size;
  failPage.value = 1;
  envPage.value = 1;
}

function onRecentKeywordInput(value: unknown): void {
  recentKeywordInput.value = value == null ? '' : String(value);
}

function applyRecentKeyword(): void {
  recentKeyword.value = recentKeywordInput.value.trim();
  failPage.value = 1;
  void reloadRecentAndFailures(failView.value === 'similar');
}

function clearRecentKeyword(): void {
  recentKeywordInput.value = '';
  recentKeyword.value = '';
  failPage.value = 1;
  void reloadRecentAndFailures(failView.value === 'similar');
}

async function loadFailureTab(force: boolean): Promise<void> {
  // 顺序不能变：白名单 → 「最近执行」构建集合 → 总览/失败列表。
  // 总览和失败列表都按同一组 build_ids 过滤，构建集合没出来之前查它们没有意义。
  const tasks: Array<Promise<void>> = [loadRecentSuites()];
  if (!scenesLoaded.value) tasks.push(loadScenes());
  await Promise.all(tasks);
  await loadRecentBuilds();
  // 相似原因列表同样按构建集合统计，必须等「最近执行」定好范围再查
  const followUps: Array<Promise<void>> = [loadOverview(), loadFailureList()];
  if (force) followUps.push(loadSimilarList());
  await Promise.all(followUps);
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
  await loadRecentSuites();
  await loadRecentBuilds();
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

/**
 * 时间范围变化：上面的「最近执行」和下面的失败列表共用同一个 dateRange，
 * 所以这里要同时刷新两边，保证用户看到的是同一时间窗口下的结果。
 */
function onDateRangeChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  dateRange.value = isFailDateRange(value) ? value : 'today';
  failPage.value = 1;
  void reloadRecentAndFailures(failView.value === 'similar');
}

async function switchFailView(mode: FailViewMode): Promise<void> {
  if (!isFailViewMode(mode)) return;
  failView.value = mode;
  if (mode === 'similar') {
    await loadSimilarList();
    return;
  }
  await loadFailureList();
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
  openIssueModal(row.id ?? '', caseName, reason);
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
  pageSize: casePageSize.value,
  itemCount: failTotal.value,
  showSizePicker: true,
  pageSizes: CASE_PAGE_SIZE_OPTIONS.map((size) => ({ label: `每页 ${size} 条`, value: size })),
  prefix: (info: { itemCount?: number }) => `共 ${info.itemCount ?? 0} 条`,
  'onUpdate:page': onPageUpdate,
  'onUpdate:pageSize': onCasePageSizeChange,
}));

// 下拉候选：全部可选流水线；已配置的那几条排前面并带标记，方便一眼认出「默认这三个」
const recentSuiteSelectOptions = computed(() => {
  const configured = new Set(recentSuites.value.filter((r) => !r.missing).map((r) => r.pipeline_id));
  const rows = recentSuiteCandidates.value.length ? recentSuiteCandidates.value : recentSuites.value;
  const ordered = [...rows].sort((a, b) => {
    const ac = configured.has(a.pipeline_id) ? 0 : 1;
    const bc = configured.has(b.pipeline_id) ? 0 : 1;
    if (ac !== bc) return ac - bc;
    return a.pipeline_name.localeCompare(b.pipeline_name);
  });
  return ordered.map((row) => ({
    label: row.missing
      ? row.pipeline_id + '（流水线已不存在）'
      : (configured.has(row.pipeline_id) ? '★ ' : '') +
        (row.pipeline_name || row.pipeline_id) +
        (row.version ? ' · ' + row.version : ''),
    value: row.pipeline_id,
    disabled: row.missing,
  }));
});

// ==================== 最近执行列定义 ====================
// 一行 = 某流水线的一次构建。列设计目标：一眼看出「哪条流水线、什么时候、跑完多少、挂了多少」，
// 点行进入详情页看这一次构建的用例与失败原因。
const recentColumns = computed<DataTableColumns<RecentBuildRow>>(() => [
  { type: 'selection' },
  {
    key: 'pipeline_name',
    title: '流水线',
    minWidth: 220,
    render: (row) =>
      h('div', { class: 'recent-pipeline-cell' }, [
        h(
          'span',
          { class: 'recent-pipeline-name', title: row.pipeline_name || row.pipeline_id },
          row.pipeline_name || row.pipeline_id || '-',
        ),
        h('span', { class: 'recent-pipeline-id' }, row.pipeline_id),
      ]),
  },
  {
    key: 'build_number',
    title: '构建',
    width: 150,
    render: (row) => {
      const label = row.build_number || row.build_id || '-';
      if (!row.build_url) return h('span', { class: 'recent-build-no' }, label);
      return h(
        'a',
        {
          class: 'recent-build-no recent-build-link',
          href: row.build_url,
          target: '_blank',
          rel: 'noopener noreferrer',
          title: '在 CRH 打开该构建',
        },
        label,
      );
    },
  },
  {
    key: 'build_status',
    title: '状态',
    width: 96,
    render: (row) => {
      const badge = buildStatusBadge(row.build_status, row.end_time);
      return h('span', { class: `fail-status-badge ${badge.cls}` }, badge.text);
    },
  },
  {
    key: 'start_time',
    title: '开始时间',
    width: 150,
    render: (row) => h('span', { class: 'fail-time-cell' }, formatDateTime(row.start_time)),
  },
  {
    key: 'end_time',
    title: '结束时间',
    width: 150,
    render: (row) => h('span', { class: 'fail-time-cell' }, formatDateTime(row.end_time)),
  },
  {
    key: 'duration',
    title: '耗时',
    width: 110,
    render: (row) => h('span', { class: 'fail-muted-cell' }, buildDurationText(row.start_time, row.end_time)),
  },
  {
    key: 'total',
    title: '用例数',
    width: 90,
    align: 'right',
    render: (row) => h('span', null, formatNumber(row.total)),
  },
  {
    key: 'failed',
    title: '失败',
    width: 90,
    align: 'right',
    render: (row) =>
      h(
        'span',
        { class: row.failed > 0 ? 'recent-failed-count' : 'fail-muted-cell' },
        formatNumber(row.failed),
      ),
  },
  {
    key: 'pass_rate',
    title: '通过率',
    width: 100,
    align: 'right',
    render: (row) => {
      const rate = Number(row.pass_rate) || 0;
      const cls = rate >= 95 ? 'fail-env-yes' : rate >= 80 ? 'fail-status-warning' : 'fail-env-no';
      return h('span', { class: cls }, `${rate}%`);
    },
  },
]);

const recentSummaryText = computed<string>(() => recentBuildSummaryText(recentRows.value));

// ==================== 上下联动：失败用例落在哪几次构建上 ====================

/** 上方列表里勾选的构建；勾选了但行已不在列表里就忽略（换时间范围后常见）。 */
const recentCheckedRows = computed<RecentBuildRow[]>(() => {
  const keys = new Set(recentCheckedKeys.value);
  if (keys.size === 0) return [];
  return recentRows.value.filter((row) => keys.has(row.__key));
});

/**
 * 下方失败列表 / 相似原因 / 相似原因详情共用的构建集合。
 * - 勾选了具体构建：只看这几次执行；
 * - 没勾选：跟随上面按「时间 + 测试套 + 流水线关键词」筛出来的全部构建。
 * 这样「时间/测试套筛出哪些流水线跑了 → 这些执行挂的用例」是一条链路，不再脱钩。
 */
const failureScopeBuildIds = computed<string[]>(() => {
  const source = recentCheckedRows.value.length > 0 ? recentCheckedRows.value : recentRows.value;
  const ids = source.map((row) => row.build_id).filter(Boolean);
  return Array.from(new Set(ids));
});

// failScopeText 在下方定义（依赖 recentLoading / recentRows / recentCheckedRows）
const failScopeText = computed<string>(() => {
  if (recentLoading.value) return '正在确定本次统计范围...';
  if (recentRows.value.length === 0) return '当前筛选没有执行记录，失败用例不统计';
  const picked = recentCheckedRows.value.length;
  if (picked > 0) return `统计范围：勾选的 ${picked} 次构建`;
  return `统计范围：上方 ${recentRows.value.length} 次构建`;
});

/**
 * 「统计范围是否已经确定」：加载中或加载失败时都不算确定，
 * 此时不能拿空集合当结论（否则会闪一下空列表再跳回真实数据）。
 */
const failureScopeReady = computed<boolean>(() => !recentLoading.value && !recentError.value);

/**
 * 范围已确定、但筛选出来的构建集合是空的 —— 说明「这个时间 + 这些测试套」
 * 根本没有执行记录。这时候失败用例必须是 0 条，
 * 绝对不能退化成「只按时间 + 测试套查 case_failure」，
 * 否则页面上会冒出与本次筛选无关的历史失败（用户会认为两边脱钩）。
 */
const failureScopeEmpty = computed<boolean>(() => failureScopeReady.value && failureScopeBuildIds.value.length === 0);

function onRecentCheckedKeysChange(keys: Array<string | number>): void {
  recentCheckedKeys.value = keys.map((key) => String(key));
  failPage.value = 1;
  if (failView.value === 'similar') {
    void Promise.all([loadOverview(), loadSimilarList()]);
    return;
  }
  void Promise.all([loadOverview(), loadFailureList()]);
}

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
  pageSize: casePageSize.value,
  itemCount: envRows.value.length,
  showSizePicker: true,
  pageSizes: CASE_PAGE_SIZE_OPTIONS.map((size) => ({ label: `每页 ${size} 条`, value: size })),
  'onUpdate:page': (page: number) => {
    envPage.value = page;
  },
  'onUpdate:pageSize': onCasePageSizeChange,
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
  stopSyncPolling();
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
      <!-- 最近执行：先看最近跑过哪些流水线，点一行进入该次构建的详情 -->
      <AnalysisSuiteConfigModal
        v-model:show="suiteConfigShow"
        @changed="onSuiteConfigChanged"
      />

      <section id="recent-builds-section" class="recent-builds-section" aria-label="最近执行的流水线">
        <div class="recent-builds-head">
          <div class="recent-builds-title">
            <span class="recent-builds-heading">最近执行</span>
            <span id="recent-builds-summary" class="recent-builds-summary">{{ recentSummaryText }}</span>
          </div>
          <div class="recent-builds-controls">
            <div class="recent-control">
              <span class="recent-control-label">时间</span>
              <select
                id="fail-date-range"
                class="recent-builds-days"
                :value="dateRange"
                title="时间范围"
                aria-label="时间范围"
                @change="onDateRangeChange"
              >
                <option v-for="opt in DATE_RANGE_OPTIONS" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
            </div>
            <div class="recent-control">
              <span class="recent-control-label">流水线</span>
              <NSelect
                id="recent-builds-suites"
                class="recent-builds-suites"
                multiple
                :value="recentSuiteIds"
                :options="recentSuiteSelectOptions"
                :max-tag-count="1"
                :placeholder="selectableSuiteIds.length ? '选择测试套 / 流水线' : '暂无可选流水线'"
                aria-label="按测试套筛选"
                @update:value="onRecentSuitesChange"
              />
              <NButton
                v-if="selectableSuiteIds.length && recentSuiteIds.length !== selectableSuiteIds.length"
                size="tiny"
                secondary
                @click="selectAllRecentSuites"
              >全选</NButton>
              <NButton
                v-if="configuredSuiteIds.length && !isDefaultSuiteSelection"
                size="tiny"
                secondary
                @click="resetRecentSuites"
              >恢复默认</NButton>
            </div>
            <div class="recent-control">
              <NInput
                :value="recentKeywordInput"
                size="small"
                class="recent-builds-search"
                placeholder="流水线ID / 名称"
                :input-props="{ id: 'recent-builds-keyword', 'aria-label': '按流水线ID或名称筛选' }"
                @update:value="onRecentKeywordInput"
                @keyup.enter="applyRecentKeyword"
              />
              <NButton size="small" secondary @click="applyRecentKeyword">筛选</NButton>
              <NButton v-if="recentKeyword" size="small" secondary @click="clearRecentKeyword">重置</NButton>
            </div>
            <NButton
              id="recent-builds-sync"
              class="recent-sync-btn"
              size="small"
              type="primary"
              :loading="syncRunning"
              :disabled="!recentSuiteIds.length"
              :title="recentSuiteIds.length ? `同步勾选的 ${recentSuiteIds.length} 个测试套` : '先勾选测试套'"
              @click="onSyncSelected"
            >{{ syncRunning ? `同步中 ${syncDone}/${syncTotal}` : '立即同步' }}</NButton>
            <NButton
              id="recent-builds-suite-config"
              class="recent-config-btn"
              size="small"
              secondary
              @click="suiteConfigShow = true"
            >测试套配置</NButton>
          </div>
        </div>

        <div v-if="syncMessage" class="recent-sync-hint" :class="`recent-sync-hint-${syncMessageTone}`">
          <span class="recent-sync-hint-text">{{ syncMessage }}</span>
          <span v-if="syncRunning && syncTotal" class="recent-sync-hint-progress">
            {{ syncDone }}/{{ syncTotal }}{{ syncCurrent ? ` · 当前 ${syncCurrent}` : '' }}
          </span>
        </div>

        <div class="recent-builds-body">
        <div v-if="recentLoading" class="recent-builds-state">加载中...</div>
        <div v-else-if="recentError" class="recent-builds-state recent-builds-state-error">{{ recentError }}</div>
        <div v-else-if="recentRows.length === 0" class="recent-builds-empty">
          <template v-if="!selectableSuiteIds.length">
            该产品下还没有可分析的流水线
          </template>
          <template v-else>
            所选流水线在该时间范围内没有执行记录
          </template>
        </div>
        <div v-else id="recent-builds-table">
          <div class="recent-builds-hint">
            时间/测试套筛选出上方构建；勾选具体构建后，下方失败分析按勾选的构建统计
          </div>
          <NDataTable
            :columns="recentColumns"
            :data="recentRows"
            :row-key="(row: RecentBuildRow) => row.__key"
            :max-height="356"
            :bordered="false"
            :single-line="false"
            size="small"
            :checked-row-keys="recentCheckedKeys"

            @update:checked-row-keys="onRecentCheckedKeysChange"
          />
        </div>
        </div>
      </section>

      <div id="fail-overview-cards" class="fail-overview-cards">
        <template v-if="overviewStatus === 'loading' || overviewStatus === 'idle'">
          <div v-for="n in 4" :key="n" class="fail-card loading">加载中...</div>
        </template>
        <template v-else-if="overviewStatus === 'error'">
          <div class="fail-card fail-card-error">总览加载失败</div>
        </template>
        <template v-else-if="overviewData">
          <div class="fail-card">
            <div class="fail-card-label">失败总次数</div>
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
      </div>

      <div id="fail-view-list" v-show="failView === 'list'">
        <div class="fail-list-head">
          <span
            id="test-suite-count"
            class="fail-count-text"
            title="同一流水线、同一用例、同一失败原因归并为一条"
          >共 {{ failTotal }} 条</span>
          <span id="fail-scope-hint" class="fail-scope-hint">{{ failScopeText }}</span>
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

/* ==================== 最近执行 ==================== */

.recent-builds-section {
  margin-bottom: 16px;
  padding: 0;
  overflow: hidden;
  background: var(--surface);
  border: 1px solid var(--bd);
  border-radius: var(--pa-radius-10);
}

/* 头部：标题 + 筛选，和表体之间用一条分隔线断开，避免控件和表头糊在一起 */
.recent-builds-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 12px 16px;
  background: var(--surface-2, #f7f8fa);
  border-bottom: 1px solid var(--bd);
}

.recent-builds-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.recent-builds-heading {
  position: relative;
  padding-left: 9px;
  font-size: var(--pa-fs-13);
  font-weight: var(--pa-fw-600);
  color: var(--t);
  white-space: nowrap;
}

/* 标题左侧竖条：一眼定位区块起点 */
.recent-builds-heading::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  width: 3px;
  height: 13px;
  background: var(--c);
  border-radius: 2px;
  transform: translateY(-50%);
}

.recent-builds-summary {
  font-size: var(--pa-fs-12);
  color: var(--t2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.recent-builds-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

/* 每个筛选项加一个小标签，控件再多也读得懂谁管谁 */
.recent-control {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.recent-control-label {
  font-size: var(--pa-fs-12);
  color: var(--t2);
  white-space: nowrap;
}

.recent-builds-days {
  width: 104px;
  height: 28px;
  padding: 0 6px;
  font-size: var(--pa-fs-12);
  color: var(--t);
  background: var(--surface);
  border: 1px solid var(--bd);
  border-radius: var(--pa-radius-6);
  cursor: pointer;
}

.recent-builds-suites {
  width: 320px;
}
.recent-builds-suites :deep(.n-base-selection-tags) {
  flex-wrap: nowrap;
  overflow: hidden;
}
.recent-builds-suites :deep(.n-base-selection-tag-wrapper) {
  max-width: 210px;
  overflow: hidden;
}

.recent-builds-search {
  width: 180px;
}

.recent-config-btn {
  margin-left: 0;
}

/* 「立即同步」是这一屏唯一的动作按钮，用主色区分；紧贴测试套配置，先选再同步 */
.recent-sync-btn {
  flex: none;
}

/* 同步进度提示条：和表体分开，避免和「加载中」混在一起读 */
.recent-sync-hint {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  font-size: 12px;
  line-height: 1.5;
  border-top: 1px solid var(--bd);
  background: var(--surface-2, #f7f8fa);
}

.recent-sync-hint-info {
  color: var(--tx-2, #4e5969);
}

.recent-sync-hint-warn {
  color: #ad6800;
  background: #fffbe6;
}

.recent-sync-hint-error {
  color: #a8071a;
  background: #fff1f0;
}

.recent-sync-hint-progress {
  font-variant-numeric: tabular-nums;
  color: var(--tx-3, #86909c);
}

.recent-builds-body {
  padding: 12px 16px 14px;
}

.recent-builds-state {
  padding: 28px 0;
  text-align: center;
  font-size: var(--pa-fs-12);
  color: var(--t2);
}

.recent-builds-state-error {
  color: var(--r);
}

.recent-builds-hint {
  font-size: var(--pa-fs-12);
  color: var(--t2);
  padding: 0 0 8px;
}

.recent-builds-empty {
  padding: 28px 0;
  text-align: center;
  color: var(--t2);
  font-size: var(--pa-fs-12);
}

/* 表头浅底、首行不贴边，和下方总览卡片拉开层次 */
.recent-builds-section :deep(.n-data-table-th) {
  background: var(--surface-2, #f7f8fa);
  font-weight: var(--pa-fw-600);
  font-size: var(--pa-fs-12);
  color: var(--t2);
  white-space: nowrap;
}

.recent-builds-section :deep(.n-data-table-td) {
  font-size: var(--pa-fs-12);
  font-variant-numeric: tabular-nums;
}

.recent-builds-section :deep(.n-data-table-tr:hover .n-data-table-td) {
  background: color-mix(in srgb, var(--c) 6%, transparent);
}

.recent-builds-section :deep(.recent-pipeline-cell) {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.recent-builds-section :deep(.recent-pipeline-name) {
  font-size: var(--pa-fs-12);
  color: var(--t);
  font-weight: var(--pa-fw-600);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-builds-section :deep(.recent-pipeline-id) {
  font-size: var(--pa-fs-11);
  color: var(--t2);
  font-family: var(--mono, monospace);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-builds-section :deep(.recent-build-no) {
  font-size: var(--pa-fs-12);
  color: var(--t2);
  font-family: var(--mono, monospace);
}

.recent-builds-section :deep(.recent-build-link) {
  color: var(--c);
  text-decoration: none;
}

.recent-builds-section :deep(.recent-build-link:hover) {
  text-decoration: underline;
}

.recent-builds-section :deep(.recent-failed-count) {
  color: var(--r);
  font-weight: var(--pa-fw-600);
}

.recent-builds-section :deep(.fail-time-cell),
.recent-builds-section :deep(.fail-muted-cell) {
  font-size: var(--pa-fs-12);
  color: var(--t2);
  white-space: nowrap;
}

/* 徽标样式原来只挂在 .fail-list-container 下，最近执行表里会裸奔，这里补齐 */
.recent-builds-section :deep(.fail-status-badge) {
  display: inline-block;
  padding: 1px 8px;
  border-radius: var(--pa-radius-10);
  font-size: var(--pa-fs-11);
  font-weight: var(--pa-fw-600);
  line-height: 18px;
  white-space: nowrap;
}

.recent-builds-section :deep(.fail-status-success) {
  color: var(--g);
  background: color-mix(in srgb, var(--g) 14%, transparent);
}

.recent-builds-section :deep(.fail-status-fail) {
  color: var(--r);
  background: color-mix(in srgb, var(--r) 14%, transparent);
}

.recent-builds-section :deep(.fail-status-running) {
  color: var(--c);
  background: color-mix(in srgb, var(--c) 14%, transparent);
}

.recent-builds-section :deep(.fail-status-warning) {
  color: var(--y);
  background: color-mix(in srgb, var(--y) 14%, transparent);
}

.recent-builds-section :deep(.fail-status-pending) {
  color: var(--t2);
  background: color-mix(in srgb, var(--t2) 12%, transparent);
}

.recent-builds-section :deep(.fail-env-yes) {
  color: var(--g);
  font-weight: var(--pa-fw-600);
}

.recent-builds-section :deep(.fail-env-no) {
  color: var(--r);
  font-weight: var(--pa-fw-600);
}

.recent-builds-section :deep(.action-btn) {
  padding: 3px 8px;
  font-size: var(--pa-fs-12);
  line-height: 18px;
  white-space: nowrap;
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

.fail-scope-hint {
  font-size: var(--pa-fs-12);
  color: var(--t2);
  margin-left: 12px;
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
