/**
 * 日志详情与巡检详情页接口层。
 *
 * 职责：封装原 Web_UI/pages/log-detail.js、inspection-detail.js 使用的 REST 接口
 * （巡检项类型/执行记录、日志列表、日志详情、确认巡检、诊断匹配与执行）。
 * 口径沿用旧页面的裸 fetch + response.json()：不按 HTTP 状态抛错，由调用方读取响应体字段；
 * 巡检基本信息与流水线失败数复用 api/pipeline.ts 的 getInspection / getInspectionPipelineFailures。
 */
import { apiJson, type ApiBody, type ApiRequestOptions } from './client';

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
