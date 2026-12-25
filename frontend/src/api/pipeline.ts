/**
 * 流水线及关联详情页接口层。
 *
 * 职责：封装原 Web_UI/pages/test-suite.js、pipeline-detail.js、pipeline-inspection.js
 * 使用的全部 REST 接口（流水线/失败记录/场景/环境流水线/同步配置/CRH/Issue/巡检 AI 分析）。
 * 约定：
 *  - 旧代码通过 Web_UI/common/api.js 发请求，不按 HTTP 状态抛错，而是读取响应体中的
 *    success/error/code/msg 字段；本文件用 `validate: () => null` 保留该口径，
 *    避免改变既有错误文案与分支行为。
 *  - 个别旧代码显式检查 `response.ok` 的接口，提供对应严格校验包装（如巡检接口）。
 *  - 请求路径、查询参数与请求体字段与原页面保持一致，不做重命名。
 */

import { apiJson, fieldText, type ApiBody, type ApiQuery, type ApiRequestOptions } from './client';

/** 旧 api.get / post / put / patch / delete 兼容封装：不按 HTTP 状态抛错，仅 JSON 解析出错时抛出。 */
function legacyJson<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  return apiJson<T>(path, { parse: 'json-safe', validate: () => null, ...options });
}

/** 通用旧式 GET（等价 Web_UI/common/api.js 的 api.get）。 */
export function pipelineGet<T = unknown>(path: string, query?: ApiQuery, signal?: AbortSignal): Promise<T> {
  return legacyJson<T>(path, { method: 'GET', query, signal });
}

/** 通用旧式 POST（等价 api.post，headers 为额外请求头）。 */
export function pipelinePost<T = unknown>(
  path: string,
  body: ApiBody = {},
  headers?: Record<string, string>,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<T> {
  return legacyJson<T>(path, { method: 'POST', body, headers, signal, timeoutMs });
}

/** 通用旧式 PUT（等价 api.put）。 */
export function pipelinePut<T = unknown>(path: string, body: ApiBody = {}, signal?: AbortSignal): Promise<T> {
  return legacyJson<T>(path, { method: 'PUT', body, signal });
}

/** 通用旧式 PATCH（等价 api.patch）。 */
export function pipelinePatch<T = unknown>(path: string, body: ApiBody = {}, signal?: AbortSignal): Promise<T> {
  return legacyJson<T>(path, { method: 'PATCH', body, signal });
}

/** 通用旧式 DELETE（等价 api.delete，参数拼在查询串上）。 */
export function pipelineDelete<T = unknown>(path: string, query?: ApiQuery, headers?: Record<string, string>): Promise<T> {
  return legacyJson<T>(path, { method: 'DELETE', query, headers });
}

/** 严格校验 HTTP 状态的 GET（等价旧 fetch + response.ok 判断）。 */
export function pipelineStrictGet<T = unknown>(path: string, query?: ApiQuery, signal?: AbortSignal): Promise<T> {
  return apiJson<T>(path, { method: 'GET', query, signal });
}

/** 严格校验 HTTP 状态的 POST（等价旧 fetch + response.ok 判断）。 */
export function pipelineStrictPost<T = unknown>(
  path: string,
  body: ApiBody = {},
  headers?: Record<string, string>,
  signal?: AbortSignal,
): Promise<T> {
  return apiJson<T>(path, { method: 'POST', body, headers, signal });
}

// ==================== 响应数据类型（宽松字段，兼容旧代码读取） ====================

export interface LegacyResponse {
  success?: boolean;
  error?: string;
  message?: string;
  msg?: string;
  code?: number;
  total?: number;
  data?: unknown;
  [key: string]: unknown;
}

export interface PipelineRow {
  id?: number | string;
  pipeline_id?: number | string;
  pipeline_name?: string;
  name?: string;
  version?: string;
  suite_type?: string;
  tester?: string;
  env_version?: string;
  env_ips?: string[];
  active?: boolean | number | string;
  is_active?: boolean | number | string;
  catalog?: string;
  timed_tasks?: unknown[];
  [key: string]: unknown;
}

export interface FailureRow {
  id?: number | string;
  pipeline_id?: number | string;
  pipeline_name?: string;
  case_name?: string;
  real_case_name?: string;
  failure_reason?: string;
  failure_count?: number;
  last_occurrence?: string;
  failure_type?: string;
  process_status?: string;
  handle_result?: string;
  test_result?: string;
  result_desc?: string;
  issue_url?: string;
  [key: string]: unknown;
}

export interface TestSceneRow {
  id: number | string;
  name?: string;
  icon?: string;
  description?: string;
  sort?: number;
  env_ips?: string[] | string;
  pipelines?: PipelineRow[];
  [key: string]: unknown;
}

/** 最近执行页的时间范围（自然日边界，today=今天 00:00 至现在） */
export type RecentRange = 'today' | 'yesterday' | '7d' | '30d' | 'all';

/**
 * 最近跑过的流水线构建（失败分析页顶部列表）
 * 一条 = 某个流水线的某一次 build，用例数按整次构建统计（不按时间窗口截断）。
 */
export interface RecentPipelineBuild {
  pipeline_id: string;
  pipeline_name: string;
  product: string;
  version: string;
  build_id: string;
  build_number: string;
  build_url: string;
  build_status: string;
  start_time: string | null;
  end_time: string | null;
  total: number;
  passed: number;
  failed: number;
  pass_rate: number;
}

export interface EnvPipelineRow {
  env_ip?: string;
  cluster_ip?: string;
  env_name?: string;
  product?: string;
  purpose?: string;
  remark?: string;
  status?: string;
  [key: string]: unknown;
}

export interface CrhProductNode {
  name?: string;
  versions?: string[];
  [key: string]: unknown;
}

export interface GitlabConfig {
  base_url?: string;
  project?: string;
  assignee?: string;
  labels?: string[];
  [key: string]: unknown;
}

export interface FailureOverview {
  total?: number;
  issue_linked_count?: number;
  unclassified_pct?: number;
  [key: string]: unknown;
}

export interface FailureFilterOptions {
  versions?: string[];
  catalogs?: string[];
  [key: string]: unknown;
}

export interface TestSuiteFailureRow extends FailureRow {
  [key: string]: unknown;
}

export interface PipelineConfigOptions {
  versions?: string[];
  catalogs?: string[];
  [key: string]: unknown;
}

export interface PipelineConfigRow {
  id?: number | string;
  pipeline_name?: string;
  env_ips?: string[];
  catalog?: string;
  version?: string;
  ecloud_branch?: string;
  is_active?: boolean | number;
  description?: string;
  [key: string]: unknown;
}

export interface BatchEditValues {
  [key: string]: unknown;
}

export interface BatchEditResult {
  error?: string;
  success?: unknown[];
  failed?: unknown[];
  [key: string]: unknown;
}

export interface BatchMoveResult {
  success?: boolean;
  error?: string;
  moved?: number;
  failed?: unknown[];
  [key: string]: unknown;
}

export interface ResolveCredentialResult {
  secret?: string;
  [key: string]: unknown;
}

export interface IssueCreateResult {
  web_url?: string;
  message?: string;
  [key: string]: unknown;
}

export interface InspectionDetail {
  id?: number | string;
  env_ip?: string;
  type?: string;
  created_at?: string;
  [key: string]: unknown;
}

export interface InspectionPipelineFailuresResult {
  data?: unknown[];
  inspection?: InspectionDetail | null;
  [key: string]: unknown;
}

export interface AiAnalysisRow {
  [key: string]: unknown;
}

export interface AnalyzeStatus {
  running?: boolean;
  [key: string]: unknown;
}

export interface FailureIssueTemplate {
  td_template?: string;
  pipeline_name?: string;
  [key: string]: unknown;
}

// ==================== 流水线与失败分析 ====================

/** 查询流水线列表 GET /api/pipelines */
export function getPipelines(params: ApiQuery = {}, signal?: AbortSignal): Promise<LegacyResponse & { data?: PipelineRow[] }> {
  return pipelineGet('/api/pipelines', params, signal);
}

/** 流水线列表详情（test-suite 套件列表合并字段用） GET /api/pipelines-detail/:id */
export function getPipelineDetail(id: number | string, signal?: AbortSignal): Promise<LegacyResponse & { data?: PipelineRow }> {
  return pipelineGet(`/api/pipelines-detail/${encodeURIComponent(String(id))}`, undefined, signal);
}

/** 流水线详情页基础信息 GET /api/pipelines/:id */
export function getPipelineById(id: number | string, signal?: AbortSignal): Promise<PipelineRow & LegacyResponse> {
  return pipelineGet(`/api/pipelines/${encodeURIComponent(String(id))}`, undefined, signal);
}

/** 失败记录列表 GET /api/failures/all */
export function getFailures(params: ApiQuery = {}, signal?: AbortSignal): Promise<LegacyResponse & { data?: FailureRow[] }> {
  return pipelineGet('/api/failures/all', params, signal);
}

/** 失败筛选选项 GET /api/failures/filter-options */
export function getFailureFilterOptions(signal?: AbortSignal): Promise<LegacyResponse & { data?: FailureFilterOptions }> {
  return pipelineGet('/api/failures/filter-options', undefined, signal);
}

/**
 * 失败总览 GET /api/failures/overview
 *
 * 必须带上和失败列表完全相同的筛选项，否则卡片统计的是全库、列表只显示筛选结果。
 * 传 pipeline_ids/build_ids 时后端按同一套 WHERE 聚合。
 */
export function getFailuresOverview(
  params?: {
    dateRange?: 'all' | 'today' | 'yesterday' | '7d' | '30d';
    pipelineIds?: string[];
    buildIds?: string[];
  },
  signal?: AbortSignal,
): Promise<FailureOverview> {
  const query: ApiQuery = {};
  if (params?.dateRange && params.dateRange !== 'all') query.date_range = params.dateRange;
  if (params?.pipelineIds?.length) query.pipeline_ids = params.pipelineIds.join(',');
  if (params?.buildIds?.length) query.build_ids = params.buildIds.join(',');
  return pipelineGet('/api/failures/overview', query, signal);
}

/** 相似原因分组 GET /api/failures/grouped-by-reason */
export function getFailuresGroupedByReason(
  params: {
    group_similar?: string;
    min_count?: string;
    limit?: string;
    date_range?: string;
    pipeline_id?: string;
    build_ids?: string;
  },
  signal?: AbortSignal,
): Promise<LegacyResponse & { data?: Array<Record<string, unknown>> }> {
  return pipelineGet('/api/failures/grouped-by-reason', params, signal);
}

/** 按原因列表取失败记录 GET /api/failures/by-reasons */
export function getFailuresByReasons(
  reasonsEncoded: string,
  params: { limit?: string; date_range?: string; build_ids?: string } = {},
  signal?: AbortSignal,
): Promise<LegacyResponse & { data?: FailureRow[] }> {
  const query: ApiQuery = {
    reasons: reasonsEncoded,
    limit: params.limit || '500',
    date_range: params.date_range,
  };
  if (params.build_ids) query.build_ids = params.build_ids;
  return pipelineGet('/api/failures/by-reasons', query, signal);
}

/** 失败 CRH 选项 GET /api/failures/crh-options */
export function getFailureCrhOptions(signal?: AbortSignal): Promise<Record<string, unknown>> {
  return pipelineGet('/api/failures/crh-options', undefined, signal);
}

/** 更新失败分类 PUT /api/failures/:id */
export function updateFailure(id: number | string, data: Record<string, unknown>): Promise<LegacyResponse> {
  return pipelinePut(`/api/failures/${encodeURIComponent(String(id))}`, data);
}

/** 批量分类 POST /api/failures/batch-mark */
export function batchMarkFailures(data: Record<string, unknown>): Promise<LegacyResponse & { updated?: number }> {
  return pipelinePost('/api/failures/batch-mark', data);
}

/** 新建失败记录 POST /api/failures/new */
export function createFailureRecord(data: Record<string, unknown>): Promise<LegacyResponse & { id?: number | string }> {
  return pipelinePost('/api/failures/new', data);
}

/** GitLab 配置 GET /api/gitlab/config */
export function getGitlabConfig(signal?: AbortSignal): Promise<GitlabConfig> {
  return pipelineGet('/api/gitlab/config', undefined, signal);
}

/** 失败 Issue 模板 GET /api/pipelines/failures/:id/issue-template */
export function getPipelineFailureIssueTemplate(failureId: number | string, signal?: AbortSignal): Promise<FailureIssueTemplate> {
  return pipelineGet(`/api/pipelines/failures/${encodeURIComponent(String(failureId))}/issue-template`, undefined, signal);
}

/** 创建 GitLab Issue（按当前产品是否启用走服务端代理或直连） POST /api/issues/create 或直连 GitLab */
export async function createGitlabIssue(options: {
  baseUrl: string;
  project: string;
  token: string;
  title: string;
  description: string;
  labels?: string;
  assignee?: string;
}): Promise<{ ok: boolean; status: number; data: IssueCreateResult }> {
  const { baseUrl, project, token, title, description, labels, assignee } = options;
  const scoped = Boolean(window.PlatformProduct?.current());
  const path = scoped
    ? '/api/issues/create'
    : `${baseUrl}/api/v4/projects/${encodeURIComponent(project)}/issues`;
  const body: Record<string, unknown> = scoped
    ? { title, description, baseUrl, project, token, labels, assignee }
    : { title, description, ...(labels ? { labels } : {}) };
  if (!scoped && assignee) body.assignee_username = assignee;
  const headers = scoped ? undefined : { 'PRIVATE-TOKEN': token };
  let status = 0;
  try {
    const data = await apiJson<IssueCreateResult>(path, { method: 'POST', body, headers });
    status = 200;
    const payload = scoped && data && typeof data === 'object' && 'issue' in (data as Record<string, unknown>)
      ? ((data as Record<string, unknown>).issue as IssueCreateResult)
      : data;
    return { ok: true, status, data: payload };
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'status' in error) {
      const err = error as { status?: number; payload?: unknown };
      status = err.status || 0;
      const payload = err.payload && typeof err.payload === 'object' ? (err.payload as IssueCreateResult) : {};
      return { ok: false, status, data: payload };
    }
    throw error;
  }
}

/** 更新日志 Issue 链接 PUT /api/ops/logs/:id */
export function updateLogIssueUrl(recordId: number | string, issueUrl: string): Promise<LegacyResponse> {
  return pipelinePut(`/api/ops/logs/${encodeURIComponent(String(recordId))}`, { issue_url: issueUrl });
}

// ==================== 凭据解析/保存（GitLab Token） ====================

/**
 * 凭据地址：保留协议/端口/路径，后端 normHost 会统一归一化；
 * 纯域名保存时由后端返回 NO_SCHEME 提示，不能在前端截成 hostname。
 */
function credentialHost(baseUrl: string): string {
  return baseUrl.trim();
}

/** 解析服务端保存的凭据 GET /api/credentials/resolve?host=... */
export async function resolveCredentialFromServer(baseUrl: string): Promise<string | null> {
  const host = credentialHost(baseUrl);
  try {
    const result = await apiJson<ResolveCredentialResult>(
      '/api/credentials/resolve',
      { method: 'GET', query: { host }, parse: 'json-safe', validate: () => null },
    );
    return result && result.secret ? String(result.secret) : null;
  } catch {
    return null;
  }
}

/** 保存凭据到服务端 POST /api/credentials */
export async function saveCredentialToServer(baseUrl: string, secret: string): Promise<void> {
  await apiJson<LegacyResponse>('/api/credentials', {
    method: 'POST',
    body: { provider: 'gitlab', host: credentialHost(baseUrl), secret, label: 'default', scope: 'read', is_default: true },
    parse: 'json-safe',
    validate: (body, ok, status) => {
      const data = body as LegacyResponse | null;
      if (ok && data && data.success === true) return null;
      return fieldText(body, ['message', 'error', 'msg', 'detail']) || `保存失败（HTTP ${status}）`;
    },
  });
}

// ==================== 流水线同步 / CRH ====================

/** 流水线同步配置 GET /api/pipeline-sync/config */
export function getPipelineSyncConfig(signal?: AbortSignal): Promise<Record<string, unknown>> {
  return pipelineGet('/api/pipeline-sync/config', undefined, signal);
}

/** 保存流水线同步配置 PUT /api/pipeline-sync/config */
export function savePipelineSyncConfig(data: Record<string, unknown>): Promise<LegacyResponse> {
  return pipelinePut('/api/pipeline-sync/config', data);
}

/** 同步路径选项 GET /api/pipeline-sync/path-options */
export function getPipelineSyncPathOptions(
  product: string,
  version: string,
  signal?: AbortSignal,
): Promise<LegacyResponse & { paths?: unknown[]; tree_paths?: unknown[] }> {
  return pipelineGet('/api/pipeline-sync/path-options', { product, version }, signal);
}

/** CRH 产品目录树 GET /api/crh/product-tree */
export function getCrhProductTree(signal?: AbortSignal): Promise<LegacyResponse & { data?: CrhProductNode[] }> {
  return pipelineGet('/api/crh/product-tree', undefined, signal);
}

/** CRH 流水线目录树 GET /api/crh/pipeline-tree */
export function getCrhPipelineTree(
  product: string,
  version: string,
  signal?: AbortSignal,
): Promise<LegacyResponse & { data?: unknown[] }> {
  return pipelineGet('/api/crh/pipeline-tree', { product, version }, signal);
}

/** 触发流水线同步 POST /api/pipelines/sync */
export function syncPipelines(): Promise<LegacyResponse & { summary?: Record<string, Record<string, number>> }> {
  return pipelinePost('/api/pipelines/sync', {}, undefined);
}

/** 同步流水线构建 POST /api/pipelines/sync-builds */
export function syncPipelineBuilds(): Promise<LegacyResponse & { builds?: number; cases?: number; failures?: number; duration?: number }> {
  return pipelinePost('/api/pipelines/sync-builds', {}, undefined);
}

/** 同步单条流水线构建 POST /api/pipelines/:id/sync-builds */
export function syncPipelineBuildsById(id: number | string): Promise<LegacyResponse & { builds?: number; cases?: number; failures?: number; errors?: unknown[] }> {
  return pipelinePost(`/api/pipelines/${encodeURIComponent(String(id))}/sync-builds`, undefined, undefined);
}

/** 执行机列表（带 CRH 请求头） GET /api/pipelines/executors?label=... */
export function getPipelineExecutors(
  label: string,
  headers: Record<string, string>,
): Promise<LegacyResponse & { data?: unknown[] }> {
  return legacyJson('/api/pipelines/executors', { method: 'GET', query: { label }, headers });
}

/** 单条流水线的 CRH 定时任务 GET /api/pipelines/:id/crh-timed-tasks */
export function getPipelineCrhTimedTasks(
  pipelineId: number | string,
  headers: Record<string, string>,
): Promise<Record<string, unknown>> {
  return legacyJson(`/api/pipelines/${encodeURIComponent(String(pipelineId))}/crh-timed-tasks`, { method: 'GET', headers });
}

/** 批量编辑流水线 POST /api/pipelines/batch-edit */
export function batchEditPipelines(
  data: { pipeline_ids: Array<number | string>; action: string; values?: unknown; timed_tasks?: unknown[] },
  headers?: Record<string, string>,
): Promise<BatchEditResult> {
  return pipelinePost('/api/pipelines/batch-edit', data, headers);
}

/** 批量移动流水线 POST /api/pipelines/batch-move */
export function batchMovePipelines(
  pipelineIds: Array<number | string>,
  target: { product: string; version: string; path: string; node_id: unknown },
): Promise<BatchMoveResult> {
  return pipelinePost('/api/pipelines/batch-move', { pipeline_ids: pipelineIds, target });
}

/** 可加入环境的流水线 GET /api/pipelines/available?env_ip=...&catalog=...&version=... */
export function getAvailablePipelines(
  params: { env_ip: string; catalog?: string; version?: string },
  signal?: AbortSignal,
): Promise<LegacyResponse & { data?: PipelineRow[] }> {
  return pipelineGet('/api/pipelines/available', params, signal);
}

// ==================== 流水线配置（pipeline-configs） ====================

/** 流水线配置选项 GET /api/pipeline-configs/options */
export function getPipelineConfigOptions(signal?: AbortSignal): Promise<PipelineConfigOptions> {
  return pipelineGet('/api/pipeline-configs/options', undefined, signal);
}

/** 流水线配置列表 GET /api/pipeline-configs?... */
export function getPipelineConfigs(params: Record<string, string> = {}): Promise<LegacyResponse & { data?: PipelineConfigRow[] }> {
  return pipelineGet('/api/pipeline-configs', params);
}

/** 流水线配置详情 GET /api/pipeline-configs/:id */
export function getPipelineConfig(id: number | string): Promise<PipelineConfigRow> {
  return pipelineGet(`/api/pipeline-configs/${encodeURIComponent(String(id))}`);
}

/** 更新流水线配置 PUT /api/pipeline-configs/:id */
export function updatePipelineConfig(id: number | string, data: Record<string, unknown>): Promise<LegacyResponse> {
  return pipelinePut(`/api/pipeline-configs/${encodeURIComponent(String(id))}`, data);
}

/** 批量导入流水线配置 POST /api/pipeline-configs/batch */
export function batchImportPipelineConfigs(
  configs: unknown[],
  mode: string,
): Promise<LegacyResponse & { successCount?: number; failedCount?: number; errors?: unknown[] }> {
  return pipelinePost('/api/pipeline-configs/batch', { configs, mode });
}

// ==================== 环境流水线（env-pipelines） ====================

/** 环境流水线列表 GET /api/env-pipelines?limit=10000 */
export function getEnvPipelines(limit = 10000): Promise<LegacyResponse & { data?: EnvPipelineRow[] }> {
  return pipelineGet('/api/env-pipelines', { limit });
}

/** 环境流水线详情 GET /api/env-pipelines/:envIp */
export function getEnvPipeline(envIp: string): Promise<EnvPipelineRow & LegacyResponse> {
  return pipelineGet(`/api/env-pipelines/${encodeURIComponent(envIp)}`);
}

/** 更新环境流水线说明 PUT /api/env-pipelines/:envIp */
export function updateEnvPipeline(envIp: string, data: { purpose?: string; remark?: string }): Promise<LegacyResponse> {
  return pipelinePut(`/api/env-pipelines/${encodeURIComponent(envIp)}`, data);
}

/** 向环境添加流水线 POST /api/env-pipelines/:envIp/pipelines */
export function addPipelinesToEnv(
  envIp: string,
  pipelineIds: Array<number | string>,
  mode = 'add',
): Promise<LegacyResponse & { successCount?: number }> {
  return pipelinePost(`/api/env-pipelines/${encodeURIComponent(envIp)}/pipelines`, { pipeline_ids: pipelineIds, mode });
}

// ==================== 测试场景（test-scenes） ====================

/** 场景列表 GET /api/test-scenes */
export function getTestScenes(): Promise<LegacyResponse & { data?: TestSceneRow[] }> {
  return pipelineGet('/api/test-scenes');
}

/** 场景详情 GET /api/test-scenes/:id */
export function getTestScene(sceneId: number | string): Promise<LegacyResponse & { data?: TestSceneRow }> {
  return pipelineGet(`/api/test-scenes/${encodeURIComponent(String(sceneId))}`);
}

/** 创建场景 POST /api/test-scenes */
export function createTestScene(data: Record<string, unknown>): Promise<LegacyResponse> {
  return pipelinePost('/api/test-scenes', data);
}

/** 更新场景 PUT /api/test-scenes/:id */
export function updateTestScene(sceneId: number | string, data: Record<string, unknown>): Promise<LegacyResponse> {
  return pipelinePut(`/api/test-scenes/${encodeURIComponent(String(sceneId))}`, data);
}

/** 删除场景 DELETE /api/test-scenes/:id */
export function deleteTestScene(sceneId: number | string): Promise<LegacyResponse> {
  return pipelineDelete(`/api/test-scenes/${encodeURIComponent(String(sceneId))}`);
}

/** 保存场景环境 IP PATCH /api/test-scenes/:id/env-ips */
export function updateTestSceneEnvIps(sceneId: number | string, envIps: string): Promise<LegacyResponse> {
  return pipelinePatch(`/api/test-scenes/${encodeURIComponent(String(sceneId))}/env-ips`, { env_ips: envIps });
}

/** 向场景添加流水线 POST /api/test-scenes/:id/pipelines */
export function addScenePipelines(sceneId: number | string, pipelineIds: Array<number | string>): Promise<LegacyResponse> {
  return pipelinePost(`/api/test-scenes/${encodeURIComponent(String(sceneId))}/pipelines`, { pipeline_ids: pipelineIds });
}

/** 移除场景流水线 DELETE /api/test-scenes/:id/pipelines/:pipelineId */
export function removeScenePipeline(sceneId: number | string, pipelineId: number | string): Promise<LegacyResponse> {
  return pipelineDelete(
    `/api/test-scenes/${encodeURIComponent(String(sceneId))}/pipelines/${encodeURIComponent(String(pipelineId))}`,
  );
}

/** 保存场景流水线 PUT /api/test-scenes/:id/pipelines */
export function saveScenePipelines(sceneId: number | string, pipelineIds: Array<number | string>): Promise<LegacyResponse> {
  return pipelinePut(`/api/test-scenes/${encodeURIComponent(String(sceneId))}/pipelines`, { pipeline_ids: pipelineIds });
}

/** 场景执行统计 GET /api/test-scenes/execution-stats?days=30 */
export function getSceneExecutionStats(days = 30): Promise<LegacyResponse> {
  return pipelineGet('/api/test-scenes/execution-stats', { days });
}

/** 场景定时任务摘要 GET /api/test-scenes/timed-tasks-summary */
export function getSceneTimedTasksSummary(): Promise<LegacyResponse> {
  return pipelineGet('/api/test-scenes/timed-tasks-summary');
}

/** 场景定时任务批量保存 POST /api/test-scenes/timed-tasks/batch */
export function batchSceneTimedTasks(data: Record<string, unknown>): Promise<LegacyResponse> {
  return pipelinePost('/api/test-scenes/timed-tasks/batch', data);
}

// ==================== 用例环境 / 巡检 ====================

/** 用例环境列表 GET /api/cases/environments?limit=10000 */
export function getCasesEnvironments(limit = 10000): Promise<LegacyResponse & { data?: unknown[] }> {
  return pipelineGet('/api/cases/environments', { limit });
}

/** 巡检详情 GET /api/ops/inspections/:id（旧代码按 response.json() 读取，不判 HTTP 状态） */
export function getInspection(id: number | string): Promise<InspectionDetail> {
  return pipelineGet(`/api/ops/inspections/${encodeURIComponent(String(id))}`);
}

/** 巡检的流水线失败记录 GET /api/ops/inspections/:id/pipeline-failures */
export function getInspectionPipelineFailures(id: number | string): Promise<InspectionPipelineFailuresResult> {
  return pipelineGet(`/api/ops/inspections/${encodeURIComponent(String(id))}/pipeline-failures`);
}

/** 巡检 AI 分析状态 GET /api/ops/inspections/:id/analyze-status */
export function getInspectionAnalyzeStatus(id: number | string): Promise<AnalyzeStatus> {
  return pipelineGet(`/api/ops/inspections/${encodeURIComponent(String(id))}/analyze-status`);
}

/** 巡检 AI 分析结果 GET /api/ops/inspections/:id/ai-analysis */
export function getInspectionAiAnalysis(id: number | string): Promise<LegacyResponse & { data?: AiAnalysisRow[] }> {
  return pipelineGet(`/api/ops/inspections/${encodeURIComponent(String(id))}/ai-analysis`);
}

/** 触发巡检失败 AI 分析 POST /api/ops/inspections/:id/analyze-failures */
export function analyzeInspectionFailures(id: number | string, force = false): Promise<LegacyResponse> {
  return pipelineStrictPost(`/api/ops/inspections/${encodeURIComponent(String(id))}/analyze-failures`, { force });
}

// ==================== 流水线详情关联接口 ====================

/** 流水线测试计划 GET /api/pipeline/:id/tp-plans */
export function getPipelineTpPlans(id: number | string): Promise<LegacyResponse & { data?: unknown[] }> {
  return pipelineGet(`/api/pipeline/${encodeURIComponent(String(id))}/tp-plans`);
}

/** 流水线环境统计 GET /api/pipelines/:id/env-stats */
export function getPipelineEnvStats(id: number | string): Promise<LegacyResponse & { data?: unknown }> {
  return pipelineGet(`/api/pipelines/${encodeURIComponent(String(id))}/env-stats`);
}

/** 最近一次构建概况 GET /api/pipelines/:id/latest-build（传 build_id 则看指定那次构建） */
export function getPipelineLatestBuild(
  id: number | string,
  buildId?: string,
): Promise<LegacyResponse & { data?: unknown }> {
  const query: ApiQuery = {};
  if (buildId) query.build_id = buildId;
  return pipelineGet(`/api/pipelines/${encodeURIComponent(String(id))}/latest-build`, query);
}

/** 需要分析的测试套（白名单项，对应 analysis_suite 表 + pipeline_info 描述） */
export interface AnalysisSuiteRow {
  pipeline_id: string;
  sort_order: number;
  enabled: boolean | number;
  pipeline_name?: string;
  product?: string;
  version?: string;
  suite_type?: string;
  /** 白名单里的 pipeline_id 在 pipeline_info 中已不存在 */
  missing?: boolean;
}

/** 可选加入白名单的流水线（下拉候选） */
export interface AnalysisSuiteCandidate {
  pipeline_id: string;
  name: string;
  product: string;
  version: string;
  suite_type: string;
}

export function getAnalysisSuites(
  signal?: AbortSignal,
): Promise<
  LegacyResponse & {
    data?: AnalysisSuiteRow[];
    available?: AnalysisSuiteCandidate[];
    max?: number;
  }
> {
  return pipelineGet('/api/analysis-suites', {}, signal);
}

export function addAnalysisSuite(
  pipelineId: string,
): Promise<LegacyResponse & { message?: string }> {
  return pipelinePost('/api/analysis-suites', { pipeline_id: pipelineId });
}

export function removeAnalysisSuite(
  pipelineId: string,
): Promise<LegacyResponse & { message?: string }> {
  return pipelineDelete('/api/analysis-suites/' + encodeURIComponent(pipelineId));
}

/** 最近跑过的流水线构建 GET /api/pipelines/recent-builds */
export function getRecentPipelineBuilds(
  params: {
    range?: RecentRange;
    days?: number;
    pipeline_id?: string;
    suiteIds?: string[];
    onlySuites?: boolean;
    limit?: number;
  } = {},
  signal?: AbortSignal,
): Promise<
  LegacyResponse & {
    data?: RecentPipelineBuild[];
    range?: string;
    total?: number;
    suite_ids?: string[];
    scope?: string;
    message?: string;
  }
> {
  const query: ApiQuery = {};
  // range 优先；仅在没给 range 时才带 days（兼容旧调用）
  if (params.range) query.range = params.range;
  else if (params.days) query.days = params.days;
  if (params.pipeline_id) query.pipeline_id = params.pipeline_id;
  if (params.suiteIds && params.suiteIds.length) query.suite_ids = params.suiteIds.join(',');
  else if (params.onlySuites) query.only_suites = '1';
  if (params.limit) query.limit = params.limit;
  return pipelineGet('/api/pipelines/recent-builds', query, signal);
}

/** 流水线聚合用例 GET /api/pipelines/:id/cases/aggregated（传 build_id 只统计那次构建） */
export function getPipelineCasesAggregated(
  id: number | string,
  buildId?: string,
): Promise<LegacyResponse & { data?: FailureRow[]; failure_reason_options?: unknown[] }> {
  const query: ApiQuery = {};
  if (buildId) query.build_id = buildId;
  return pipelineGet(`/api/pipelines/${encodeURIComponent(String(id))}/cases/aggregated`, query);
}

/** 供测试或错误提示使用的错误消息提取。 */
export function legacyErrorText(body: unknown): string {
  return fieldText(body, ['error', 'message', 'msg']) || '';
}
