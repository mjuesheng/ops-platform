/**
 * 运维域接口层：日志详情/巡检详情与运维页（总览/AI 运维/运维配置/采集/导入/提示词/定时）。
 *
 * 职责：封装原 Web_UI/pages/log-detail.js、inspection-detail.js、ops.js 使用的 REST 接口。
 * 口径沿用旧页面的裸 fetch + response.json()：不按 HTTP 状态抛错，由调用方读取响应体字段；
 * 少数需要读取 HTTP 状态码的流程用 legacyResponse 返回 { ok, status, data }。
 * 巡检基本信息与流水线失败数复用 api/pipeline.ts 的 getInspection / getInspectionPipelineFailures。
 */
import { apiFetch, apiJson, type ApiBody, type ApiRequestOptions } from './client';

function legacyJson<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  return apiJson<T>(path, { parse: 'json-safe', validate: () => null, ...options });
}

export interface InspectionItemType {
  code?: string;
  name?: string;
  icon?: string;
  description?: string;
  type?: string;
  script_path?: string;
  script_params?: string;
  [key: string]: unknown;
}

export interface InspectionItemRow {
  item_code?: string;
  status?: string;
  result_count?: number;
  result_summary?: string;
  error_msg?: string;
  start_time?: string;
  [key: string]: unknown;
}

export interface InspectionLogRow {
  id: number | string;
  log_type?: string;
  type?: string;
  action?: string;
  alarm_name?: string;
  hostname?: string;
  target?: string;
  description?: string;
  pipeline_id?: number | string;
  log_id?: number | string;
  issue_url?: string;
  time_period?: string;
  create_time?: string;
  [key: string]: unknown;
}

export interface InspectionLogsResponse {
  data?: InspectionLogRow[];
  total?: number;
  [key: string]: unknown;
}

export interface ConfirmInspectionResponse {
  success?: boolean;
  message?: string;
  error?: string;
  [key: string]: unknown;
}

export interface CollectLogItem {
  status?: string;
  process?: number;
  error_msg?: string;
  download_link?: string;
  collect_log_date_range?: string;
  collect_date?: string;
  [key: string]: unknown;
}

export interface InspectionConfirmInfo {
  id?: number | string;
  env_ip?: string;
  port?: number | string;
  env_type?: string;
  status?: string;
  create_time?: string;
  start_time?: string;
  report?: string;
  error_message?: string;
  confirmed?: number;
  collect_logs?: CollectLogItem[];
  fail_ulog?: number;
  total_alert?: number;
  timeout_ulog?: number;
  issue_count?: number;
  login_failed?: unknown;
  [key: string]: unknown;
}

export interface SimilarLogItem {
  log_type?: string;
  hostname?: string;
  create_time?: string;
  issue_url?: string;
  [key: string]: unknown;
}

export interface OpsLogDetail {
  id?: number | string;
  log_type?: string;
  occurrence_count?: number;
  time_period?: string;
  td_template?: string;
  issue_url?: string;
  similar_logs?: SimilarLogItem[];
  collect_links?: { date?: string; link?: string }[];
  [key: string]: unknown;
}

export interface ExperienceMatch {
  id: number | string;
  name?: string;
  script_description?: string;
  script_command?: string;
  [key: string]: unknown;
}

export interface ExperienceMatchResponse {
  data?: ExperienceMatch[];
  [key: string]: unknown;
}

export interface ExperienceExecuteBody {
  experience_id: number | string;
  env_ip: string;
  node_ip?: string;
  inspection_id: string;
  log_id: number | string;
}

export interface ExperienceExecuteResponse {
  success?: boolean;
  output?: string;
  error?: string;
  [key: string]: unknown;
}

/** 巡检项类型 GET /api/ops/item-types */
export function getInspectionItemTypes(signal?: AbortSignal): Promise<{ data?: InspectionItemType[] }> {
  return legacyJson('/api/ops/item-types', { method: 'GET', signal });
}

/** 巡检项执行记录 GET /api/ops/inspections/:id/items */
export function getInspectionItems(
  id: number | string,
  signal?: AbortSignal,
): Promise<{ data?: InspectionItemRow[] }> {
  return legacyJson(`/api/ops/inspections/${encodeURIComponent(String(id))}/items`, { method: 'GET', signal });
}

/** 巡检日志列表 GET /api/ops/inspections/:id/logs */
export function getInspectionLogs(
  id: number | string,
  params: { log_type: string; status?: string; page?: number; limit?: number },
  signal?: AbortSignal,
): Promise<InspectionLogsResponse> {
  return legacyJson(`/api/ops/inspections/${encodeURIComponent(String(id))}/logs`, {
    method: 'GET',
    query: {
      page: params.page ?? 1,
      limit: params.limit ?? 5000,
      log_type: params.log_type,
      status: params.status || undefined,
    },
    signal,
  });
}

/** 确认巡检 POST /api/ops/inspections/:id/confirm */
export function confirmInspection(
  id: number | string,
  username: string,
): Promise<ConfirmInspectionResponse> {
  return legacyJson(`/api/ops/inspections/${encodeURIComponent(String(id))}/confirm`, {
    method: 'POST',
    body: { username },
  });
}

/** 日志详情 GET /api/ops/logs/:logId */
export function getOpsLog(logId: number | string, signal?: AbortSignal): Promise<OpsLogDetail> {
  return legacyJson(`/api/ops/logs/${encodeURIComponent(String(logId))}`, { method: 'GET', signal });
}

/** 匹配诊断脚本 POST /api/experience/match */
export function matchExperience(
  body: { log_type?: string; description?: string; type?: string },
  signal?: AbortSignal,
): Promise<ExperienceMatchResponse> {
  return legacyJson('/api/experience/match', { method: 'POST', body, signal });
}

/** 执行诊断脚本 POST /api/experience/execute */
export function executeExperience(body: ExperienceExecuteBody): Promise<ExperienceExecuteResponse> {
  return legacyJson('/api/experience/execute', { method: 'POST', body: body as unknown as ApiBody });
}

// ==================== 运维页通用 ====================

export interface LegacyResponse<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  data: T;
}

async function legacyResponse<T = Record<string, unknown>>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<LegacyResponse<T>> {
  const res = await apiFetch(path, options);
  const raw: unknown = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data: (raw ?? {}) as T };
}

/** 环境记录（/api/environments、/api/ops/environments、/api/collect/env-config 字段合集） */
export interface OpsEnvRow {
  env_id?: number;
  id?: number | string;
  env_key?: string;
  env_ip?: string;
  env_type?: string;
  env_name?: string;
  cluster_ip?: string | null;
  manage_ip?: string | null;
  display_name?: string | null;
  product?: string;
  product_type?: string;
  platform_product_code?: string;
  version?: string;
  product_version?: string;
  arch?: string;
  group_info?: string;
  user_info?: string;
  maintainer?: string;
  status?: string;
  cluster_status?: string;
  collect_enabled?: number;
  inspect_enabled?: number;
  notify_enabled?: number;
  testclaw_stability_enabled?: number;
  testclaw_reliability_enabled?: number;
  csc_stability_enabled?: number;
  csc_reliability_enabled?: number;
  csc_codex_stability_enabled?: number;
  csc_codex_reliability_enabled?: number;
  ssh_user?: string;
  ssh_port?: number | string | null;
  front_password?: string;
  acg_password?: string;
  acg_username?: string;
  node_password?: string;
  collect_password?: string;
  password?: string | null;
  collect_error?: string | null;
  last_collect_status?: string | null;
  last_collect_error?: string | null;
  exists?: boolean;
  node_count?: number;
  purpose?: string;
  sourceProduct?: string;
  [key: string]: unknown;
}

/** 环境列表 GET /api/environments（旧口径：数组本身） */
export function getOpsEnvList(): Promise<OpsEnvRow[]> {
  return legacyJson<OpsEnvRow[]>('/api/environments', { method: 'GET' });
}

/** 运维总览环境 GET /api/ops/environments */
export function getOpsPageEnvironments(): Promise<{ data?: OpsEnvRow[] }> {
  return legacyJson('/api/ops/environments', { method: 'GET' });
}

/** 当前登录用户 GET /api/auth/userinfo（旧口径 { success, data }） */
export function getOpsCurrentUser(): Promise<{
  success?: boolean;
  data?: { userid?: string; username?: string; name?: string; [key: string]: unknown };
  [key: string]: unknown;
}> {
  return legacyJson('/api/auth/userinfo', { method: 'GET' });
}

// ==================== 定时配置 ====================

export interface TestclawEnvCronRow {
  env_key?: string;
  env_ip?: string;
  stability_cron?: string | null;
  reliability_cron?: string | null;
  csc_stability_cron?: string | null;
  csc_reliability_cron?: string | null;
  csc_codex_stability_cron?: string | null;
  csc_codex_reliability_cron?: string | null;
  csc_codex_stability_enabled?: number;
  csc_codex_reliability_enabled?: number;
  [key: string]: unknown;
}

export interface TestclawEnvCrondsResponse {
  success?: boolean;
  defaultCron?: string;
  data?: TestclawEnvCronRow[];
  message?: string;
  [key: string]: unknown;
}

/** 环境巡检 cron GET /api/testclaw/env-crons */
export function getTestclawEnvCrons(): Promise<TestclawEnvCrondsResponse> {
  return legacyJson('/api/testclaw/env-crons', { method: 'GET' });
}

/** 保存环境巡检 cron PATCH /api/testclaw/env-crons */
export function saveTestclawEnvCrons(
  updates: Array<Record<string, unknown>>,
): Promise<{ success?: boolean; message?: string }> {
  return legacyJson('/api/testclaw/env-crons', { method: 'PATCH', body: { updates } });
}

/** 环境巡检最近结果 GET /api/testclaw/env-stats */
export interface TestclawEnvStatRow {
  cluster_ip?: string;
  test_type?: string;
  status?: string;
  suspected_bug?: number;
  bug?: number;
  pending?: number;
  report_time?: string;
  maintainer?: string;
  [key: string]: unknown;
}

export function getTestclawEnvStats(): Promise<{ success?: boolean; data?: TestclawEnvStatRow[]; error?: string }> {
  return legacyJson('/api/testclaw/env-stats', { method: 'GET' });
}

// ==================== 运维总览统计 ====================

export interface OpsOverviewRangeStat {
  key: 'today' | 'yesterday' | '7days';
  label: string;
  runs: number;
  pass: number;
  fail: number;
  rate: number;
}

export interface OpsOverviewSummary {
  envCount: number;
  runs: number;
  pass: number;
  fail: number;
  rate: number;
  aiRuns: number;
  expectedEnvs: number;
  inspectedEnvs: number;
  uninspectedCount: number;
  problemCount: number;
  unconfirmedCount: number;
}

export interface OpsOverviewFailTop {
  env_ip?: string;
  runs?: number;
  fail_ulog_total?: number;
  total_ulog_total?: number;
  last_time?: string;
}

export interface OpsOverviewRecentEvent {
  id?: number | string;
  env_ip?: string;
  env_name?: string;
  test_type?: string;
  status?: string;
  suspected_bug?: number;
  pending?: number;
  total?: number;
  report_time?: string;
  create_time?: string;
}

export interface OpsMaintainerCoverage {
  maintainer?: string;
  expected?: number;
  inspected?: number;
  problem?: number;
  unconfirmed?: number;
  rate?: number;
  [key: string]: unknown;
}

export interface OpsOverviewEnvItem {
  env_ip?: string;
  maintainer?: string;
  status?: string;
  fail_ulog?: number;
  total_ulog?: number;
  total_alert?: number;
  [key: string]: unknown;
}

export interface OpsOverviewStatsResponse {
  ranges?: OpsOverviewRangeStat[];
  current?: string;
  summary?: Partial<OpsOverviewSummary>;
  failTops?: OpsOverviewFailTop[];
  aiRecent?: Array<Record<string, unknown>>;
  recentEvents?: OpsOverviewRecentEvent[];
  maintainerCoverage?: OpsMaintainerCoverage[];
  uninspectedEnvs?: OpsOverviewEnvItem[];
  problemEnvs?: OpsOverviewEnvItem[];
  unconfirmedEnvs?: OpsOverviewEnvItem[];
  error?: string;
}

/** 运维总览统计 GET /api/ops/overview-stats（非 2xx 抛 HTTP status，沿用旧口径） */
export function getOpsOverviewStats(
  range: 'today' | 'yesterday' | '7days',
  signal?: AbortSignal,
): Promise<OpsOverviewStatsResponse> {
  return apiJson<OpsOverviewStatsResponse>('/api/ops/overview-stats', {
    method: 'GET',
    query: { range },
    signal,
    parse: 'json-safe',
    validate: (_parsed, ok, status) => (ok ? null : `HTTP ${status}`),
  });
}

// ==================== AI 运维记录（TestClaw 结果） ====================

export interface TestclawFilterOptions {
  test_status?: string[];
  test_type?: string[];
  version?: string[];
  cluster_ip?: string[];
  product?: string[];
  maintainer?: string[];
  product_by_ip?: Record<string, string>;
  maintainer_by_ip?: Record<string, string>;
  [key: string]: unknown;
}

export interface TestclawResultRow {
  id: number | string;
  result_id?: string;
  env_name?: string;
  display_name?: string | null;
  test_type?: string;
  cluster_ip?: string;
  manage_ip?: string | null;
  report_time?: string;
  test_status?: string;
  total?: number;
  not_bug?: number;
  suspected_bug?: number;
  bug?: number;
  pending?: number;
  manual_processing?: number;
  total_items?: number;
  actionable?: number;
  confirm_status?: string;
  product_version?: string;
  create_time?: string;
  maintainer?: string | null;
  error_msg?: string | null;
  codex_thread_id?: string | null;
  review_pending?: number | null;
  review_untouched?: number | null;
  review_followup?: number | null;
  review_queued?: number | null;
  review_processing?: number | null;
  review_done?: number | null;
  review_closed?: number | null;
  review_skipped?: number | null;
  review_without_item?: number | null;
  ops_progress_stage?: string | null;
  ops_progress_done?: number | null;
  ops_progress_total?: number | null;
  last_progress_at?: string | null;
  ops_nudge_count?: number | null;
  [key: string]: unknown;
}

export interface TestclawResultsResponse {
  data?: TestclawResultRow[];
  total?: number;
  warnings?: string[];
  [key: string]: unknown;
}

export interface TestclawResultsQuery {
  page: number;
  limit: number;
  search?: string;
  sortColumn?: string;
  sortDirection?: string;
  filters?: string;
}

/** AI 运维记录筛选项 GET /api/testclaw/results/filter-options */
export function getTestclawFilterOptions(): Promise<TestclawFilterOptions> {
  return legacyJson('/api/testclaw/results/filter-options', { method: 'GET' });
}

/** AI 运维记录列表 GET /api/testclaw/results（服务端分页；非 2xx 抛 HTTP status） */
export function getTestclawResults(
  params: TestclawResultsQuery,
  signal?: AbortSignal,
): Promise<TestclawResultsResponse> {
  return apiJson<TestclawResultsResponse>('/api/testclaw/results', {
    method: 'GET',
    query: {
      page: params.page,
      limit: params.limit,
      search: params.search || undefined,
      sortColumn: params.sortColumn || undefined,
      sortDirection: params.sortDirection || undefined,
      filters: params.filters || undefined,
    },
    signal,
    parse: 'json-safe',
    validate: (_parsed, ok, status) => (ok ? null : `HTTP ${status}`),
  });
}

/** 创建巡检任务 POST /api/testclaw/tasks（返回 { ok, status, data }） */
export function createTestclawTaskRaw(body: Record<string, unknown>): Promise<LegacyResponse<{ task_id?: string | null; error?: string }>> {
  return legacyResponse('/api/testclaw/tasks', { method: 'POST', body });
}

/** 更新巡检任务状态 PATCH /api/testclaw/tasks/:id/status（失败忽略） */
export function updateTestclawTaskStatusRaw(
  taskId: string,
  body: { status: string; error_msg?: string },
): Promise<LegacyResponse> {
  return legacyResponse(`/api/testclaw/tasks/${encodeURIComponent(taskId)}/status`, { method: 'PATCH', body });
}

// ==================== CSC-Codex 会话下发 ====================

export interface AiSessionCreateResponse {
  id?: string | number;
  session_id?: string;
  cid?: string;
  error?: string;
  detail?: { error?: { message?: string } | string; [key: string]: unknown };
  [key: string]: unknown;
}

/** 创建 AI 会话 POST /api/ai/sessions（旧口径：需要读取 status 与错误 detail） */
export function createOpsAiSessionRaw(body: Record<string, unknown>): Promise<LegacyResponse<AiSessionCreateResponse>> {
  return legacyResponse('/api/ai/sessions', { method: 'POST', body });
}

/** 向 AI 会话下发提示 POST /api/ai/sessions/:cid/prompt */
export function postOpsAiSessionPromptRaw(
  cid: string | number,
  body: Record<string, unknown>,
): Promise<LegacyResponse<{ error?: string; detail?: { error?: { message?: string } | string } }>> {
  return legacyResponse(`/api/ai/sessions/${encodeURIComponent(String(cid))}/prompt`, { method: 'POST', body });
}

// ==================== 巡检提示词模板 ====================

/** 公共提示词模板 GET /api/ops/inspection-prompt/template */
export function getInspectionPromptTemplate(): Promise<{ success?: boolean; data?: { template?: string }; message?: string }> {
  return legacyJson('/api/ops/inspection-prompt/template', { method: 'GET' });
}

/** 保存公共提示词模板 PUT /api/ops/inspection-prompt/template */
export function saveInspectionPromptTemplate(
  template: string,
): Promise<{ success?: boolean; data?: { template?: string }; message?: string }> {
  return legacyJson('/api/ops/inspection-prompt/template', { method: 'PUT', body: { template } });
}

/** 环境自定义提示词 GET /api/ops/inspection-prompt/env */
export function getInspectionPromptEnv(
  clusterIp: string,
): Promise<{ success?: boolean; data?: { custom_prompt?: string }; message?: string }> {
  return legacyJson('/api/ops/inspection-prompt/env', { method: 'GET', query: { cluster_ip: clusterIp } });
}

/** 保存环境自定义提示词 PUT /api/ops/inspection-prompt/env */
export function saveInspectionPromptEnv(
  clusterIp: string,
  customPrompt: string,
): Promise<{ success?: boolean; message?: string }> {
  return legacyJson('/api/ops/inspection-prompt/env', {
    method: 'PUT',
    body: { cluster_ip: clusterIp, custom_prompt: customPrompt },
  });
}

/** 预览渲染提示词 POST /api/ops/inspection-prompt/preview */
export function previewInspectionPrompt(
  clusterIp: string,
  customPrompt: string | null,
): Promise<{ success?: boolean; data?: { prompt?: string }; message?: string }> {
  return legacyJson('/api/ops/inspection-prompt/preview', {
    method: 'POST',
    body: { cluster_ip: clusterIp, custom_prompt: customPrompt },
  });
}

// ==================== 环境采集配置与日志 ====================

export interface CollectEnvConfigRow extends OpsEnvRow {
  remarks?: string;
  product_type?: string;
  collect_enabled?: number;
  inspect_enabled?: number;
  notify_enabled?: number;
}

export interface CollectEnvConfigResult {
  data?: CollectEnvConfigRow[];
  error?: string;
  success?: boolean;
  updated?: number;
}

/** 采集配置列表 GET /api/collect/env-config（返回 { ok, status, data }） */
export function getCollectEnvConfigRaw(): Promise<LegacyResponse<CollectEnvConfigResult>> {
  return legacyResponse('/api/collect/env-config', { method: 'GET' });
}

/** 保存采集配置 POST /api/collect/env-config */
export function saveCollectEnvConfigs(
  configs: Array<Record<string, unknown>>,
): Promise<{ success?: boolean; updated?: number; error?: string; message?: string }> {
  return legacyJson('/api/collect/env-config', { method: 'POST', body: { configs } });
}

/** 采集日志记录 */
export interface CollectLogRow {
  id?: number | string;
  env_ip?: string;
  collect_log_date_range?: string;
  collect_date?: string;
  create_time?: string;
  special_collect_ids?: string;
  core_files?: string | unknown[] | Record<string, unknown>;
  collect_core?: unknown;
  collect_kernel_core?: unknown;
  process?: number;
  status?: string;
  error_msg?: string | null;
  download_link?: string | null;
  [key: string]: unknown;
}

/** 已采集日志 GET /api/collect/logs */
export function getCollectLogsByEnv(envIp: string): Promise<LegacyResponse<{ data?: CollectLogRow[]; error?: string }>> {
  return legacyResponse('/api/collect/logs', {
    method: 'GET',
    query: { env_ip: envIp, limit: 50 },
  });
}

/** 全部采集记录 GET /api/collect/all-logs */
export function getAllCollectLogsRaw(envIp?: string): Promise<LegacyResponse<{ data?: CollectLogRow[]; error?: string }>> {
  return legacyResponse('/api/collect/all-logs', {
    method: 'GET',
    query: { limit: '200', env_ip: envIp || undefined },
  });
}

/** 触发采集 POST /api/collect/trigger */
export function triggerCollect(body: {
  env_ip: string;
  start_date: string;
  end_date: string;
}): Promise<{ success?: boolean; error?: string; message?: string }> {
  return legacyJson('/api/collect/trigger', { method: 'POST', body });
}

// ==================== 环境导入/移除/同步 ====================

export interface ImportClusterRow {
  id?: number | string;
  env_key?: string;
  env_type?: string;
  env_scale?: string;
  cluster_ip?: string | null;
  manage_ip?: string | null;
  env_name?: string;
  product?: string;
  sourceProduct?: string;
  product_version?: string;
  version?: string;
  arch?: string;
  node_count?: number;
  cluster_status?: string;
  user_info?: string;
  group_info?: string;
  purpose?: string;
  exists?: boolean;
  [key: string]: unknown;
}

export interface ImportClusterSearchResult {
  data?: ImportClusterRow[];
  filtered_product_count?: number;
  filtered_products?: Record<string, number>;
  error?: string;
  [key: string]: unknown;
}

export interface ImportNodeRow {
  node_id?: number | string;
  manage_ip?: string;
  node_type?: string;
  is_virtual?: boolean | number;
  brand?: string;
  model?: string;
  esn?: string;
  [key: string]: unknown;
}

/** 查询可导入环境 GET /api/hardware/clusters/search（返回 { ok, status, data }） */
export function searchImportClustersRaw(
  query: Record<string, string | undefined>,
  signal?: AbortSignal,
): Promise<LegacyResponse<ImportClusterSearchResult>> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, value);
  }
  // 保持旧实现 `...search?${params}` 的口径（无参数时也带尾随问号）
  return legacyResponse(`/api/hardware/clusters/search?${params.toString()}`, {
    method: 'GET',
    signal,
  });
}

/** 查询环境节点 POST /api/environments/nodes（旧导入弹窗按 env_id 查询） */
export function fetchImportNodesByEnvIdRaw(
  envId: number | string,
): Promise<LegacyResponse<{ success?: boolean; nodes?: ImportNodeRow[]; error?: string }>> {
  return legacyResponse('/api/environments/nodes', { method: 'POST', body: { env_id: Number(envId) } });
}

/** 查询已导入环境节点 POST /api/environments/imported-nodes */
export function fetchImportedNodesRaw(
  envKey: string,
): Promise<LegacyResponse<{ success?: boolean; node_ids?: Array<number | string>; error?: string }>> {
  return legacyResponse('/api/environments/imported-nodes', { method: 'POST', body: { env_key: envKey } });
}

/** 导入环境 POST /api/environments/import（返回 { ok, status, data }） */
export function importEnvironmentsRaw(
  clusters: Array<Record<string, unknown>>,
): Promise<LegacyResponse<{ success?: boolean; imported?: number; updated?: number; failed?: number; filtered?: number; filtered_items?: Array<{ env_key?: string }>; error?: string }>> {
  return legacyResponse('/api/environments/import', { method: 'POST', body: { clusters } });
}

/** 批量移除环境 POST /api/environments/batch-remove */
export function batchRemoveEnvironmentsRaw(
  envKeys: string[],
): Promise<LegacyResponse<{ success?: boolean; removed?: number; failed?: number; error?: string }>> {
  return legacyResponse('/api/environments/batch-remove', { method: 'POST', body: { env_keys: envKeys } });
}

/** 单个移除环境 DELETE /api/environments/:key */
export function removeEnvironmentByKeyRaw(
  envKey: string,
): Promise<LegacyResponse<{ success?: boolean; error?: string }>> {
  return legacyResponse(`/api/environments/${encodeURIComponent(envKey)}`, { method: 'DELETE' });
}

/** 从环境管理平台同步环境信息 POST /api/hardware/clusters/sync-all */
export function syncEnvironmentsInfoRaw(): Promise<LegacyResponse<{
  success?: boolean;
  total?: number;
  synced?: number;
  updated?: number;
  product_updated?: number;
  history_updated?: number;
  missing?: string[] | number;
  failed?: number | string[];
  error?: string;
  message?: string;
}>> {
  return legacyResponse('/api/hardware/clusters/sync-all', { method: 'POST', body: {} });
}

// ==================== Issue 流程（泄露问题 → GitLab Issue） ====================

export interface UpgradeAuthInfoResponse {
  code?: number;
  sshUser?: string;
  ssh_user?: string;
  sshPort?: number | string;
  ssh_port?: number | string;
  password?: string;
  username?: string;
  [key: string]: unknown;
}

/** 获取集群认证信息 GET /api/upgrade/auth-info */
export function getUpgradeAuthInfoRaw(clusterIp: string): Promise<LegacyResponse<UpgradeAuthInfoResponse>> {
  return legacyResponse('/api/upgrade/auth-info', { method: 'GET', query: { clusterIp } });
}

/** GitLab 配置 GET /api/gitlab/config */
export function getGitlabConfigRaw(): Promise<LegacyResponse<{ base_url?: string; project?: string; [key: string]: unknown }>> {
  return legacyResponse('/api/gitlab/config', { method: 'GET' });
}

/** 环境版本信息 GET /api/issues/env-version */
export function getIssueEnvVersionRaw(
  ip: string,
): Promise<LegacyResponse<{ code?: number; data?: { hci_version?: string; scp_version?: string } }>> {
  return legacyResponse('/api/issues/env-version', { method: 'GET', query: { ip } });
}
