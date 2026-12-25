/**
 * 执行分析工作区纯逻辑模型（迁移自旧 Web_UI/pages/test-suite.js 的失败分析/执行统计）。
 *
 * 职责：失败列表查询参数组装、总览归一化、相似原因分组与详情数据整形、
 * 分类/批量分类表单校验与提交载荷映射、标签与状态文案映射、执行统计行归一化。
 * 数据来源：/api/failures/*、/api/cases/environments、/api/test-scenes。
 * 口径：接口字段、错误文案、默认排序（failure_count 降序）、批量与分类提交字段
 * 与旧页面保持一致；不访问 DOM 与接口，组件只调用本模块导出的纯函数。
 */
import type { FailureRow, RecentPipelineBuild, RecentRange, TestSceneRow } from '../../api/pipeline';

export type { FailureRow, TestSceneRow };

export type AnalysisView = 'failure' | 'env';
export type FailViewMode = 'list' | 'similar';
export type FailDateRange = 'all' | 'today' | 'yesterday' | '7d' | '30d';
export type SortDirection = 'asc' | 'desc';

export const FAIL_PAGE_SIZE = 10;
export const ENV_PAGE_SIZE = 10;

/** 用例列表每页条数可选项（默认 10） */
export const CASE_PAGE_SIZE_OPTIONS: ReadonlyArray<number> = [10, 20, 50];

/** 用例列表默认每页条数 */
export const DEFAULT_CASE_PAGE_SIZE = 10;

/** 校验外部传入的每页条数，非法值回落到默认 10 */
export function normalizeCasePageSize(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return CASE_PAGE_SIZE_OPTIONS.indexOf(parsed) >= 0 ? parsed : DEFAULT_CASE_PAGE_SIZE;
}

export const DATE_RANGE_OPTIONS: ReadonlyArray<{ value: FailDateRange; label: string }> = [
  { value: 'all', label: '全部时间' },
  { value: 'today', label: '今天' },
  { value: 'yesterday', label: '昨天' },
  { value: '7d', label: '最近7天' },
  { value: '30d', label: '最近30天' },
];

/**
 * 最近执行列表的时间范围选项（默认「今天」）。
 * 用自然日区间而不是「最近 N 天」：今天 = 今天 00:00 到现在，
 * 否则昨天同一时刻之后的数据会混进来，和用户对「今天」的理解不一致。
 */
export const RECENT_RANGE_OPTIONS: ReadonlyArray<{ value: RecentRange; label: string }> = [
  { value: 'today', label: '今天' },
  { value: 'yesterday', label: '昨天' },
  { value: '7d', label: '最近7天' },
  { value: '30d', label: '最近30天' },
  { value: 'all', label: '全部时间' },
];

export const DEFAULT_RECENT_RANGE: RecentRange = 'today';

export function isRecentRange(value: unknown): value is RecentRange {
  return value === 'today' || value === 'yesterday' || value === '7d' || value === '30d' || value === 'all';
}

export function isAnalysisView(value: unknown): value is AnalysisView {
  return value === 'failure' || value === 'env';
}

export function isFailDateRange(value: unknown): value is FailDateRange {
  return value === 'all' || value === 'today' || value === 'yesterday' || value === '7d' || value === '30d';
}

export function isFailViewMode(value: unknown): value is FailViewMode {
  return value === 'list' || value === 'similar';
}

function numberOr(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function formatNumber(value: unknown): string {
  return numberOr(value).toLocaleString();
}

export function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return String(error);
}

/** 旧接口不按 HTTP 状态抛错，从响应体读取错误文案。 */
export function responseErrorText(result: unknown): string {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return '';
  const record = result as Record<string, unknown>;
  for (const field of ['error', 'message', 'msg'] as const) {
    const value = record[field];
    if (typeof value === 'string' && value) return value;
  }
  return '';
}

/** 写接口（旧式封装不抛 HTTP 状态）：error 字段或 success===false 视为失败。 */
export function apiErrorText(result: unknown): string {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return '';
  const record = result as Record<string, unknown>;
  if (typeof record.error === 'string' && record.error) return record.error;
  if (record.success === false) {
    for (const field of ['message', 'msg'] as const) {
      const value = record[field];
      if (typeof value === 'string' && value) return value;
    }
    return '操作失败';
  }
  return '';
}

// ==================== 标签与状态映射 ====================

export interface FailureTag {
  text: string;
  cls: string;
}

const FAILURE_TYPE_CLASS: Record<string, string> = {
  待确认: 'tag-pending',
  产品bug: 'tag-bug',
  产品变更: 'tag-bug',
  缺少环境: 'tag-env',
  基础设施: 'tag-env',
  测试设计: 'tag-auto',
  环境故障: 'tag-env',
  自动化问题: 'tag-auto',
};

export function failureTypeTag(type: unknown): FailureTag {
  const text = typeof type === 'string' && type ? type : '待确认';
  return { text, cls: FAILURE_TYPE_CLASS[text] ?? 'tag-other' };
}

const PROCESS_STATUS_CLASS: Record<string, string> = {
  待确认: 'tag-pending',
  处理中: 'tag-other',
  等待bug解决: 'tag-bug',
  等待资源: 'tag-env',
  等待他人解决: 'tag-env',
  本地重跑中: 'tag-auto',
  CI重跑中: 'tag-auto',
  '未修改&本地重跑通过': 'tag-auto',
  '未修改&CI重跑通过': 'tag-auto',
  '修改&本地重跑通过': 'tag-auto',
  '修改&CI重跑通过': 'tag-auto',
  人工执行通过: 'tag-auto',
  删除用例: 'tag-other',
};

export function processStatusTag(status: unknown): FailureTag {
  const text = typeof status === 'string' && status ? status : '待确认';
  return { text, cls: PROCESS_STATUS_CLASS[text] ?? 'tag-pending' };
}

const HANDLE_RESULT_MAP: Record<string, FailureTag> = {
  handling: { text: '处理中', cls: 'tag-other' },
  waiting_bug_to_fixed: { text: '等待bug解决', cls: 'tag-bug' },
  waiting_resource: { text: '等待资源', cls: 'tag-env' },
  waiting_others_to_fixed: { text: '等待他人解决', cls: 'tag-env' },
  rerun_for_local: { text: '本地重跑中', cls: 'tag-auto' },
  rerun_for_ci: { text: 'CI重跑中', cls: 'tag-auto' },
  unmodified_and_local_rerun_passed: { text: '未修改&本地重跑通过', cls: 'tag-auto' },
  unmodified_and_ci_rerun_passed: { text: '未修改&CI重跑通过', cls: 'tag-auto' },
  modified_and_local_rerun_passed: { text: '修改&本地重跑通过', cls: 'tag-auto' },
  modified_and_ci_rerun_passed: { text: '修改&CI重跑通过', cls: 'tag-auto' },
  manual_passed: { text: '人工执行通过', cls: 'tag-auto' },
  delete_case: { text: '删除用例', cls: 'tag-other' },
  waiting_modify: { text: '等待测试设计修改', cls: 'tag-env' },
  unhandle: { text: '未处理', cls: 'tag-pending' },
};

export function handleResultTag(handleResult: unknown): FailureTag {
  const key = typeof handleResult === 'string' ? handleResult : '';
  return HANDLE_RESULT_MAP[key] ?? processStatusTag(key);
}

export interface TestResultBadge {
  label: string;
  cls: string;
}

const TEST_RESULT_MAP: Record<string, TestResultBadge> = {
  auto_successed: { label: '自动化成功', cls: 'fail-status-success' },
  auto_failed: { label: '自动化失败', cls: 'fail-status-fail' },
  unexecuted: { label: '未执行', cls: 'fail-status-pending' },
  running: { label: '执行中', cls: 'fail-status-running' },
  block: { label: '阻塞', cls: 'fail-status-warning' },
  debug_successed: { label: '调试成功', cls: 'fail-status-success' },
};

export function testResultBadge(value: unknown): TestResultBadge {
  const key = typeof value === 'string' ? value : '';
  return TEST_RESULT_MAP[key] ?? { label: key || '-', cls: 'fail-status-pending' };
}

export const TEST_RESULT_FILTER_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
  { label: '自动化成功', value: 'auto_successed' },
  { label: '自动化失败', value: 'auto_failed' },
  { label: '未执行', value: 'unexecuted' },
  { label: '执行中', value: 'running' },
  { label: '阻塞', value: 'block' },
  { label: '调试成功', value: 'debug_successed' },
];

export const FAILURE_TYPE_FILTER_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
  { label: '待确认', value: '待确认' },
  { label: '产品bug', value: '产品bug' },
  { label: '产品变更', value: '产品变更' },
  { label: '缺少环境', value: '缺少环境' },
  { label: '基础设施', value: '基础设施' },
  { label: '测试设计', value: '测试设计' },
  { label: '环境故障', value: '环境故障' },
  { label: '自动化问题', value: '自动化问题' },
];

export const HANDLE_RESULT_FILTER_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
  { label: '未处理', value: 'unhandle' },
  { label: '处理中', value: 'handling' },
  { label: '等待bug解决', value: 'waiting_bug_to_fixed' },
  { label: '等待资源', value: 'waiting_resource' },
  { label: '等待他人解决', value: 'waiting_others_to_fixed' },
  { label: '本地重跑中', value: 'rerun_for_local' },
  { label: 'CI重跑中', value: 'rerun_for_ci' },
  { label: '未修改&本地重跑通过', value: 'unmodified_and_local_rerun_passed' },
  { label: '未修改&CI重跑通过', value: 'unmodified_and_ci_rerun_passed' },
  { label: '修改&本地重跑通过', value: 'modified_and_local_rerun_passed' },
  { label: '修改&CI重跑通过', value: 'modified_and_ci_rerun_passed' },
  { label: '人工执行通过', value: 'manual_passed' },
  { label: '删除用例', value: 'delete_case' },
  { label: '等待测试设计修改', value: 'waiting_modify' },
];

export function isAutoFailed(value: unknown): boolean {
  return value === 'auto_failed';
}

export function isBlock(value: unknown): boolean {
  return value === 'block';
}

// ==================== 失败总览 ====================

export interface OverviewTopItem {
  name: string;
  count: number;
}

export interface FailureOverviewData {
  total: number;
  issue_linked_count: number;
  unclassified_count: number;
  unclassified_pct: number;
  top_pipeline: OverviewTopItem;
  top_failure_type: OverviewTopItem;
}

function topItemOf(value: unknown): OverviewTopItem {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const name = typeof record.name === 'string' && record.name ? record.name : '-';
    return { name, count: numberOr(record.count) };
  }
  return { name: '-', count: 0 };
}

export function normalizeOverview(raw: unknown): FailureOverviewData {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    total: numberOr(record.total),
    issue_linked_count: numberOr(record.issue_linked_count),
    unclassified_count: numberOr(record.unclassified_count),
    unclassified_pct: numberOr(record.unclassified_pct),
    top_pipeline: topItemOf(record.top_pipeline),
    top_failure_type: topItemOf(record.top_failure_type),
  };
}

/** 待分类占比颜色：>30% 红、>10% 黄、其余绿。 */
export function unclassifiedColor(pct: number): string {
  if (pct > 30) return 'var(--r)';
  if (pct > 10) return 'var(--y)';
  return 'var(--g)';
}

// ==================== 失败列表查询 ====================

export interface FailListQueryInput {
  page: number;
  limit: number;
  dateRange: FailDateRange;
  groupSimilar: boolean;
  sceneId: string;
  search: string;
  sortColumn: string;
  sortDirection: SortDirection;
  filters: Record<string, string[]>;
  /** 选中的测试套（= 流水线）ID 列表。空数组表示不按测试套收窄。 */
  pipelineIds?: string[];
  /**
   * 上方「最近执行」当前列出的构建号。传了就表示下方失败用例只统计这些构建，
   * 这样「时间 + 测试套 → 哪些构建跑了 → 这些构建挂了什么」是一条链路，不再脱钩。
   */
  buildIds?: string[];
}

export type FailListQuery = Record<string, string | number>;

/** 组装 GET /api/failures/all 查询参数（字段与旧 onPageChange 一致）。 */
export function buildFailureListQuery(input: FailListQueryInput): FailListQuery {
  const query: FailListQuery = { page: input.page, limit: input.limit };
  const search = input.search.trim();
  if (search) query.failure_reason = search;
  if (input.sortColumn) query.sort = `${input.sortColumn}_${input.sortDirection || 'desc'}`;
  for (const [key, values] of Object.entries(input.filters)) {
    if (Array.isArray(values) && values.length > 0) query[key] = values.join(',');
  }
  if (input.sceneId) query.scene_id = input.sceneId;
  const pipelineIds = (input.pipelineIds ?? []).filter(Boolean);
  if (pipelineIds.length > 0) query.pipeline_ids = pipelineIds.join(',');
  query.group_similar = input.groupSimilar ? '1' : '0';
  const buildIds = (input.buildIds ?? []).filter(Boolean);
  if (buildIds.length > 0) {
    // 构建集合已经把时间窗口表达清楚了（上面列表就是按时间筛出来的构建），
    // 再叠加 date_range 会拿 cf.create_time（同步写入时间）二次截断跨天构建，所以交给构建集合判定。
    query.build_ids = buildIds.join(',');
    query.date_range = 'all';
    return query;
  }
  query.date_range = input.dateRange;
  return query;
}

export function parseColumnFilters(next: unknown): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  if (!next || typeof next !== 'object' || Array.isArray(next)) return result;
  for (const [key, raw] of Object.entries(next as Record<string, unknown>)) {
    if (Array.isArray(raw)) {
      const values = raw.map(String).filter(Boolean);
      if (values.length > 0) result[key] = values;
    } else if (typeof raw === 'string' && raw) {
      result[key] = [raw];
    }
  }
  return result;
}

export function parseServerSort(state: unknown, fallbackColumn: string): { column: string; direction: SortDirection } {
  const value = Array.isArray(state) ? state[0] : state;
  if (!value || typeof value !== 'object') return { column: fallbackColumn, direction: 'desc' };
  const record = value as { columnKey?: unknown; order?: unknown };
  const column = typeof record.columnKey === 'string' && record.columnKey ? record.columnKey : '';
  if (!column || !record.order) return { column: fallbackColumn, direction: 'desc' };
  return { column, direction: record.order === 'ascend' ? 'asc' : 'desc' };
}

export function truncateText(value: unknown, len: number): string {
  if (typeof value !== 'string' || !value) return '-';
  return value.length > len ? `${value.slice(0, len)}...` : value;
}

export function formatDateTime(value: unknown): string {
  if (value === null || value === undefined || value === '') return '-';
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return '-';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function failRowKey(row: FailureRow, index: number): string {
  return row.id !== undefined && row.id !== null && String(row.id) !== '' ? String(row.id) : `row-${index}`;
}

export function failRowKeyById(row: FailureRow): string {
  return row.id !== undefined && row.id !== null ? String(row.id) : '';
}

export function batchSelectedCountText(rows: FailureRow[]): string {
  const reasons = new Set(rows.map((row) => (typeof row.failure_reason === 'string' ? row.failure_reason : '')));
  return `已选 ${rows.length}（${reasons.size} 种失败原因）`;
}

// ==================== 最近构建列表 ====================

/** 测试套白名单项归一化：兼容后端返回 enabled 为 0/1 的情况，并带上缺行标记。 */
export interface AnalysisSuiteRowView {
  pipeline_id: string;
  sort_order: number;
  pipeline_name: string;
  product: string;
  version: string;
  suite_type: string;
  missing: boolean;
}

/**
 * 归一化「全部可选流水线」（后端 available）。
 * 字段名是 name 而不是 pipeline_name（后端 available 的映射就是这样），
 * 这里统一成 AnalysisSuiteRowView 形状，下拉框和已配置项共用一套渲染逻辑。
 */
export function normalizeAnalysisSuiteCandidates(raw: unknown): AnalysisSuiteRowView[] {
  const list = Array.isArray(raw) ? raw : [];
  return list
    .map((item) => {
      const row = (item || {}) as Record<string, unknown>;
      const pipelineId = String(row.pipeline_id == null ? '' : row.pipeline_id).trim();
      if (!pipelineId) return null;
      const name = String(row.pipeline_name ?? row.name ?? '');
      return {
        pipeline_id: pipelineId,
        sort_order: 0,
        pipeline_name: name,
        product: String(row.product == null ? '' : row.product),
        version: String(row.version == null ? '' : row.version),
        suite_type: String(row.suite_type == null ? '' : row.suite_type),
        missing: !name,
      } as AnalysisSuiteRowView;
    })
    .filter((row): row is AnalysisSuiteRowView => row !== null);
}

export function normalizeAnalysisSuites(raw: unknown): AnalysisSuiteRowView[] {
  const list = Array.isArray(raw) ? raw : [];
  return list
    .map((item) => {
      const row = (item || {}) as Record<string, unknown>;
      const pipelineId = String(row.pipeline_id == null ? '' : row.pipeline_id).trim();
      if (!pipelineId) return null;
      return {
        pipeline_id: pipelineId,
        sort_order: numberOr(row.sort_order),
        pipeline_name: String(row.pipeline_name == null ? '' : row.pipeline_name),
        product: String(row.product == null ? '' : row.product),
        version: String(row.version == null ? '' : row.version),
        suite_type: String(row.suite_type == null ? '' : row.suite_type),
        missing: Boolean(row.missing) || !row.pipeline_name,
      } as AnalysisSuiteRowView;
    })
    .filter((row): row is AnalysisSuiteRowView => row !== null)
    .sort((a, b) => a.sort_order - b.sort_order);
}

/** 测试套多选下拉的选项文案：名称 + 版本，缺行时明确标注。 */
export function analysisSuiteOptions(rows: AnalysisSuiteRowView[]): Array<{ label: string; value: string; disabled: boolean }> {
  return rows.map((row) => ({
    label: row.missing
      ? row.pipeline_id + '（流水线已不存在）'
      : row.pipeline_name + (row.version ? ' · ' + row.version : ''),
    value: row.pipeline_id,
    disabled: row.missing,
  }));
}

export interface RecentBuildRow extends RecentPipelineBuild {
  /** 表格行 key：同一条流水线会有多次构建，必须带 build_id 才唯一 */
  __key: string;
}

function textOf(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

/** 归一化 /api/pipelines/recent-builds 的返回；字段缺失一律降级为安全默认值，不抛错。 */
export function normalizeRecentBuilds(raw: unknown): RecentBuildRow[] {
  const list = Array.isArray(raw) ? raw : [];
  return list.map((entry, index) => {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const pipelineId = textOf(record.pipeline_id);
    const buildId = textOf(record.build_id);
    const total = numberOr(record.total);
    const passed = numberOr(record.passed);
    const failed = numberOr(record.failed);
    const rawRate = record.pass_rate;
    return {
      pipeline_id: pipelineId,
      pipeline_name: textOf(record.pipeline_name),
      product: textOf(record.product),
      version: textOf(record.version),
      build_id: buildId,
      build_number: textOf(record.build_number),
      build_url: textOf(record.build_url),
      build_status: textOf(record.build_status),
      start_time:
        record.start_time === null || record.start_time === undefined ? null : String(record.start_time),
      end_time: record.end_time === null || record.end_time === undefined ? null : String(record.end_time),
      total,
      passed,
      failed,
      pass_rate: rawRate === null || rawRate === undefined || rawRate === '' ? 0 : numberOr(rawRate),
      __key: pipelineId || buildId ? `${pipelineId}#${buildId}` : `build-${index}`,
    };
  });
}

/**
 * 构建状态展示文案与配色。
 * 接口里的 status 来自 pipeline_build，会滞留 ongoing（构建早就结束但状态没翻），
 * 所以「有 end_time 但状态还是 ongoing」时按已结束展示，避免误导成还在跑。
 */
export interface BuildStatusBadge {
  text: string;
  cls: string;
}

export function buildStatusBadge(status: unknown, endTime: unknown): BuildStatusBadge {
  const raw = textOf(status).toLowerCase();
  const finished = endTime !== null && endTime !== undefined && textOf(endTime) !== '';
  if (raw === 'success' || raw === 'passed' || raw === 'pass') {
    return { text: '成功', cls: 'fail-status-success' };
  }
  if (raw === 'fail' || raw === 'failed' || raw === 'failure') {
    return { text: '失败', cls: 'fail-status-fail' };
  }
  if (raw === 'aborted' || raw === 'canceled' || raw === 'cancelled') {
    return { text: '已取消', cls: 'fail-status-pending' };
  }
  if (raw === 'ongoing' || raw === 'running' || raw === 'building') {
    return finished ? { text: '已结束', cls: 'fail-status-warning' } : { text: '进行中', cls: 'fail-status-running' };
  }
  return { text: raw ? textOf(status) : '未知', cls: 'fail-status-pending' };
}

/** 一次构建的耗时文案；缺 start 或 end 时返回 '-'。 */
export function buildDurationText(startTime: unknown, endTime: unknown): string {
  const start = textOf(startTime);
  const end = textOf(endTime);
  if (!start || !end) return '-';
  const startMs = new Date(start).getTime();
  const endMs = new Date(end).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return '-';
  const totalMin = Math.floor((endMs - startMs) / 60000);
  if (totalMin < 60) return `${totalMin} 分钟`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins === 0 ? `${hours} 小时` : `${hours} 小时 ${mins} 分`;
}

/** 批量删除等操作后用于提示的摘要文案。 */
export function recentBuildSummaryText(rows: RecentBuildRow[]): string {
  if (rows.length === 0) return '所选时间范围内没有流水线执行记录';
  const pipelineCount = new Set(rows.map((row) => row.pipeline_id)).size;
  return `共 ${rows.length} 次构建 / ${pipelineCount} 条流水线`;
}

// ==================== 相似原因 ====================

export interface SimilarQueryInput {
  dateRange: FailDateRange;
  sceneId: string;
  /** 与失败列表一致：只聚合这些构建的失败原因。 */
  buildIds?: string[];
}

export interface SimilarQuery {
  group_similar: string;
  min_count: string;
  limit: string;
  date_range: string;
  pipeline_id?: string;
  build_ids?: string;
}

/** 组装 GET /api/failures/grouped-by-reason 查询参数（旧代码 scene 筛选时传 pipeline_id='' 做全局聚合）。 */
export function buildSimilarQuery(input: SimilarQueryInput): SimilarQuery {
  const buildIds = (input.buildIds ?? []).filter(Boolean);
  const query: SimilarQuery = {
    group_similar: '1',
    min_count: '1',
    limit: '200',
    // 有构建集合时时间由构建集合决定，同 buildFailureListQuery，避免 cf.create_time 二次截断。
    date_range: buildIds.length > 0 ? 'all' : input.dateRange,
  };
  if (buildIds.length > 0) query.build_ids = buildIds.join(',');
  if (input.sceneId) query.pipeline_id = '';
  return query;
}

export interface SimilarGroupRow {
  failure_reason: string;
  group_signature: string;
  fail_count: number;
  pipeline_count: number;
  unhandled_count: number;
  pipeline_names: string[];
  member_reasons: string[];
}

function stringArrayOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export function parseSimilarGroups(raw: unknown): SimilarGroupRow[] {
  if (!Array.isArray(raw)) return [];
  const groups: SimilarGroupRow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const signature = typeof record.group_signature === 'string' ? record.group_signature : '';
    if (!signature) continue;
    groups.push({
      failure_reason: typeof record.failure_reason === 'string' ? record.failure_reason : '',
      group_signature: signature,
      fail_count: numberOr(record.fail_count),
      pipeline_count: numberOr(record.pipeline_count),
      unhandled_count: numberOr(record.unhandled_count),
      pipeline_names: stringArrayOf(record.pipeline_names),
      member_reasons: stringArrayOf(record.member_reasons),
    });
  }
  return groups;
}

export function filterSimilarGroups(groups: SimilarGroupRow[], keyword: string): SimilarGroupRow[] {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return groups;
  return groups.filter((group) => group.failure_reason.toLowerCase().includes(kw));
}

export function similarReasonText(group: SimilarGroupRow): string {
  return group.failure_reason.slice(0, 200);
}

export function similarPipelinesText(group: SimilarGroupRow): string {
  const names = group.pipeline_names;
  const text = names.slice(0, 3).join('、');
  return names.length > 3 ? `${text} 等${names.length}条` : text;
}

export interface SimilarDetailGroup {
  pipelineName: string;
  items: FailureRow[];
}

/** 详情按流水线分组，按用例数降序（旧 renderFailSimilarDetail）。 */
export function groupSimilarDetail(rows: FailureRow[]): SimilarDetailGroup[] {
  const map = new Map<string, FailureRow[]>();
  for (const row of rows) {
    const name = typeof row.pipeline_name === 'string' && row.pipeline_name ? row.pipeline_name : '(无流水线)';
    const list = map.get(name);
    if (list) list.push(row);
    else map.set(name, [row]);
  }
  return Array.from(map.entries())
    .map(([pipelineName, items]) => ({ pipelineName, items }))
    .sort((a, b) => b.items.length - a.items.length);
}

export function similarCaseName(row: FailureRow): string {
  const name = (typeof row.real_case_name === 'string' && row.real_case_name)
    || (typeof row.case_name === 'string' ? row.case_name : '');
  return name.split(' (')[0];
}

export function similarDetailTime(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// ==================== 分类 / 批量分类 ====================

export interface CrhOption {
  value: string;
  label: string;
  subType?: string;
  subKey?: string;
  subOptions?: CrhOption[];
  subGroups?: CrhGroup[];
}

export interface CrhGroup {
  label: string;
  key?: string;
  subKey?: string;
  options: CrhOption[];
}

export interface CrhOptions {
  testResultOptions: CrhOption[];
  handleResultOptions: CrhOption[];
  failReasonOptions: CrhOption[];
  blockedReasonOptions: CrhOption[];
}

function parseCrhOptionList(raw: unknown): CrhOption[] {
  if (!Array.isArray(raw)) return [];
  const list: CrhOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const value = typeof record.value === 'string' ? record.value : '';
    if (!value) continue;
    const label = typeof record.label === 'string' && record.label ? record.label : value;
    const option: CrhOption = { value, label };
    if (typeof record.subType === 'string') option.subType = record.subType;
    if (typeof record.subKey === 'string') option.subKey = record.subKey;
    if (Array.isArray(record.subOptions)) option.subOptions = parseCrhOptionList(record.subOptions);
    if (Array.isArray(record.subGroups)) {
      const groups: CrhGroup[] = [];
      for (const groupRaw of record.subGroups) {
        if (!groupRaw || typeof groupRaw !== 'object') continue;
        const groupRecord = groupRaw as Record<string, unknown>;
        const options = parseCrhOptionList(groupRecord.options);
        if (options.length === 0) continue;
        const group: CrhGroup = {
          label: typeof groupRecord.label === 'string' ? groupRecord.label : '',
          options,
        };
        if (typeof groupRecord.key === 'string') group.key = groupRecord.key;
        if (typeof groupRecord.subKey === 'string') group.subKey = groupRecord.subKey;
        groups.push(group);
      }
      option.subGroups = groups;
    }
    list.push(option);
  }
  return list;
}

export function parseCrhOptions(raw: unknown): CrhOptions {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    testResultOptions: parseCrhOptionList(record.test_result_options),
    handleResultOptions: parseCrhOptionList(record.handle_result_options),
    failReasonOptions: parseCrhOptionList(record.fail_reason_options),
    blockedReasonOptions: parseCrhOptionList(record.blocked_reason_options),
  };
}

export function emptyCrhOptions(): CrhOptions {
  return {
    testResultOptions: [],
    handleResultOptions: [],
    failReasonOptions: [],
    blockedReasonOptions: [],
  };
}

/** 分组子选项的写入键：旧代码 group.key || group.subKey；lack_env 子组无 key，补父选项 subKey 避免写入 undefined。 */
export function groupDetailKey(group: CrhGroup, fallbackKey: string): string {
  return group.key || group.subKey || fallbackKey;
}

/** 顶层选项的明细键：旧代码直接取 subKey；blocked「其他」无 subKey，补 option.value。 */
export function optionDetailKey(option: CrhOption): string {
  return option.subKey || option.value;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

export interface TestResultDetail {
  failed_reason: string;
  failed_reason_detail: Record<string, unknown>;
  blocked_reason: string;
  blocked_reason_detail: Record<string, unknown> | '';
}

export function parseTestResultDetail(raw: unknown): TestResultDetail {
  let source: unknown = raw;
  if (typeof raw === 'string') {
    try {
      source = JSON.parse(raw) as unknown;
    } catch {
      source = null;
    }
  }
  const record = recordOf(source);
  const blockedDetail = record.blocked_reason_detail;
  return {
    failed_reason: typeof record.failed_reason === 'string' ? record.failed_reason : '',
    failed_reason_detail: recordOf(record.failed_reason_detail),
    blocked_reason: typeof record.blocked_reason === 'string' ? record.blocked_reason : '',
    blocked_reason_detail: blockedDetail && typeof blockedDetail === 'object' && !Array.isArray(blockedDetail)
      ? recordOf(blockedDetail)
      : '',
  };
}

export interface ClassifyFormData {
  id: string;
  test_result: string;
  failed_reason: string;
  failed_reason_detail: Record<string, unknown>;
  blocked_reason: string;
  blocked_reason_detail: Record<string, unknown> | '';
  handle_result: string;
  result_desc: string;
}

const REASON_BY_FAILURE_TYPE: Record<string, string> = {
  产品bug: 'product_bug',
  产品变更: 'product_changes',
  缺少环境: 'lack_env',
  基础设施: 'infrastructure',
  测试设计: 'test_design',
  环境故障: 'env_malfunction',
  自动化问题: 'automation_issues',
};

const FAILURE_TYPE_BY_REASON: Record<string, string> = {
  product_bug: '产品bug',
  product_changes: '产品变更',
  lack_env: '缺少环境',
  infrastructure: '基础设施',
  test_design: '测试设计',
  env_malfunction: '环境故障',
  automation_issues: '自动化问题',
};

const PROCESS_STATUS_BY_HANDLE: Record<string, string> = {
  handling: '处理中',
  waiting_bug_to_fixed: '等待bug解决',
  waiting_resource: '等待资源',
  waiting_others_to_fixed: '等待他人解决',
  rerun_for_local: '本地重跑中',
  rerun_for_ci: 'CI重跑中',
  unmodified_and_local_rerun_passed: '未修改&本地重跑通过',
  unmodified_and_ci_rerun_passed: '未修改&CI重跑通过',
  modified_and_local_rerun_passed: '修改&本地重跑通过',
  modified_and_ci_rerun_passed: '修改&CI重跑通过',
  manual_passed: '人工执行通过',
  delete_case: '删除用例',
  waiting_modify: '等待测试设计修改',
  unhandle: '待确认',
};

/** 旧 openClassifyModal 的表单初始化：优先 test_result_detail，否则按旧 failure_type 映射。 */
export function buildClassifyForm(id: string, row: FailureRow | null, failureType: string): ClassifyFormData {
  if (!row) {
    return {
      id,
      test_result: 'auto_failed',
      failed_reason: '',
      failed_reason_detail: {},
      blocked_reason: '',
      blocked_reason_detail: '',
      handle_result: 'unhandle',
      result_desc: '',
    };
  }
  const form: ClassifyFormData = {
    id,
    test_result: typeof row.test_result === 'string' && row.test_result ? row.test_result : 'auto_failed',
    failed_reason: '',
    failed_reason_detail: {},
    blocked_reason: '',
    blocked_reason_detail: '',
    handle_result: typeof row.handle_result === 'string' && row.handle_result ? row.handle_result : 'unhandle',
    result_desc: typeof row.result_desc === 'string' ? row.result_desc : '',
  };
  const rawDetail = row.test_result_detail;
  if (rawDetail) {
    const detail = parseTestResultDetail(rawDetail);
    form.failed_reason = detail.failed_reason;
    form.failed_reason_detail = detail.failed_reason_detail;
    form.blocked_reason = detail.blocked_reason;
    form.blocked_reason_detail = detail.blocked_reason_detail;
  } else {
    form.failed_reason = REASON_BY_FAILURE_TYPE[failureType] ?? '';
  }
  return form;
}

export function failedReasonDetailTemplate(): Record<string, unknown> {
  return {
    product_bug: [],
    lack_env: [],
    infrastructure: [],
    product_changes: [],
    automation_issues: [],
    case_errors: [],
    hardware_errors: [],
    other: [],
  };
}

export function detailValueList(detail: Record<string, unknown> | '', key: string): string[] {
  if (!detail || typeof detail !== 'object') return [];
  const value = detail[key];
  return Array.isArray(value) ? value.map(String) : [];
}

export function detailText(detail: Record<string, unknown> | '', key: string): string {
  if (!detail || typeof detail !== 'object') return '';
  const value = detail[key];
  return typeof value === 'string' ? value : '';
}

export function toggleDetailValue(
  detail: Record<string, unknown>,
  key: string,
  value: string,
  checked: boolean,
): Record<string, unknown> {
  const current = detailValueList(detail, key);
  const next = checked
    ? (current.includes(value) ? current : [...current, value])
    : current.filter((item) => item !== value);
  return { ...detail, [key]: next };
}

export function setDetailText(detail: Record<string, unknown>, key: string, value: string): Record<string, unknown> {
  return { ...detail, [key]: value };
}

export function addBugId(detail: Record<string, unknown>, bugId: string): Record<string, unknown> {
  const value = bugId.trim();
  if (!value) return detail;
  const current = detailValueList(detail, 'product_bug');
  if (current.includes(value)) return detail;
  return { ...detail, product_bug: [...current, value] };
}

export function removeBugId(detail: Record<string, unknown>, bugId: string): Record<string, unknown> {
  const current = detailValueList(detail, 'product_bug');
  if (!current.includes(bugId)) return detail;
  return { ...detail, product_bug: current.filter((item) => item !== bugId) };
}

export function validateClassifyForm(form: ClassifyFormData): string {
  if (!form.id) return '缺少记录ID';
  if (form.test_result === 'auto_failed' && !form.failed_reason) return '请选择失败原因';
  if (form.test_result === 'auto_failed' && (!form.handle_result || form.handle_result === 'unhandle')) {
    return '请选择处理结果';
  }
  if (form.test_result === 'block' && !form.blocked_reason) return '请选择阻塞原因';
  return '';
}

export function buildClassifyPayload(form: ClassifyFormData): Record<string, unknown> {
  return {
    failure_type: FAILURE_TYPE_BY_REASON[form.failed_reason] ?? '待确认',
    process_status: PROCESS_STATUS_BY_HANDLE[form.handle_result] ?? '待确认',
    test_result: form.test_result,
    test_result_detail: {
      failed_reason: form.failed_reason || '',
      failed_reason_detail: form.failed_reason_detail || {},
      blocked_reason: form.blocked_reason || '',
      blocked_reason_detail: form.blocked_reason_detail || '',
    },
    handle_result: form.handle_result,
    result_desc: form.result_desc,
  };
}

export interface BatchClassifyFormData {
  test_result: string;
  failed_reason: string;
  failed_reason_detail: Record<string, unknown>;
  blocked_reason: string;
  blocked_reason_detail: Record<string, unknown> | '';
  handle_result: string;
  result_desc: string;
}

export function createBatchClassifyForm(): BatchClassifyFormData {
  return {
    test_result: 'auto_failed',
    failed_reason: '',
    failed_reason_detail: {},
    blocked_reason: '',
    blocked_reason_detail: '',
    handle_result: 'unhandle',
    result_desc: '',
  };
}

export function batchCaseIds(rows: FailureRow[]): Array<string | number> {
  const ids: Array<string | number> = [];
  for (const row of rows) {
    if (row.id !== undefined && row.id !== null && String(row.id) !== '') ids.push(row.id);
  }
  return ids;
}

export function batchSummaryText(rows: FailureRow[]): { count: number; reasonCount: number } {
  const reasons = new Set(rows.map((row) => (typeof row.failure_reason === 'string' ? row.failure_reason : '')));
  return { count: rows.length, reasonCount: reasons.size };
}

export function validateBatchForm(form: BatchClassifyFormData, rows: FailureRow[]): string {
  if (rows.length === 0) return '请先勾选要批量分类的失败用例';
  if (!form.test_result) return '请选择测试结果';
  if (form.test_result === 'auto_failed' && !form.failed_reason) return '请选择失败分类';
  if (form.test_result === 'auto_failed' && (!form.handle_result || form.handle_result === 'unhandle')) {
    return '请选择处理结果';
  }
  if (form.test_result === 'block' && !form.blocked_reason) return '请选择阻塞原因';
  if (batchCaseIds(rows).length === 0) return '选中行无有效 case id';
  return '';
}

export function buildBatchPayload(form: BatchClassifyFormData, rows: FailureRow[]): Record<string, unknown> {
  return {
    case_ids: batchCaseIds(rows),
    test_result: form.test_result,
    test_result_detail: {
      failed_reason: form.failed_reason || '',
      failed_reason_detail: form.failed_reason_detail || {},
      blocked_reason: form.blocked_reason || '',
      blocked_reason_detail: form.blocked_reason_detail || '',
    },
    handle_result: form.handle_result,
    result_desc: form.result_desc,
  };
}

export function batchResultToast(updated: number, selectedCount: number): string {
  return `批量分类完成，更新 ${updated} 条（精确匹配勾选的 ${selectedCount} 条）`;
}

// ==================== 执行统计 ====================

export interface EnvStatRow {
  key: string;
  case_name: string;
  pipeline_name: string;
  env_list: string;
  has_success: number;
  total_runs: number;
  pass_count: number;
}

export function normalizeEnvRows(raw: unknown[]): EnvStatRow[] {
  const rows: EnvStatRow[] = [];
  raw.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return;
    const record = item as Record<string, unknown>;
    rows.push({
      key: `env-${index}`,
      case_name: typeof record.case_name === 'string' ? record.case_name : '',
      pipeline_name: typeof record.pipeline_name === 'string' ? record.pipeline_name : '',
      env_list: typeof record.env_list === 'string' ? record.env_list : '',
      has_success: numberOr(record.has_success),
      total_runs: numberOr(record.total_runs),
      pass_count: numberOr(record.pass_count),
    });
  });
  return rows;
}

export function envRowKey(row: EnvStatRow): string {
  return row.key;
}
