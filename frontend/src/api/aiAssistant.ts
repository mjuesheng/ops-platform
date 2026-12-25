/**
 * AI 助手域接口（/api/ai/**）。
 *
 * 数据来源：
 *  - 助手对话：/api/ai/config（agents / quick_actions / default_agent）、/api/ai/chat（SSE 流）、/api/ai/clear-session；
 *  - CSC-Codex 运行时会话：/api/ai/sessions/**（列表、建/删、消息分页、权限、清理与残留）；
 *  - 服务端事件流 /api/ai/sessions/events 走 EventSource（由页面直接使用 apiUrl 拼接）。
 *
 * 口径：失败由 apiJson 抛 ApiError（message 取服务端 error 字段），调用方按需读取
 * `status`/`payload`（如 DEVICE_OFFLINE、THREAD_BUSY、codex_recovered）；接口字段与迁移前保持一致。
 */
import { apiFetch, apiJson, type ApiBody } from './client';

export interface AiAgentConfig {
  name?: string;
  description?: string;
  backend?: string | null;
}

export interface AiConfig {
  openclaw?: { default_agent?: string; defaultAgent?: string };
  agents?: Record<string, AiAgentConfig>;
  quick_actions?: AiQuickAction[];
}

export interface AiQuickAction {
  icon: string;
  label: string;
  prompt: string;
}

export interface AiConfigResponse {
  config?: AiConfig;
}

export interface AiWorkspaceRef {
  workspace_agent_id?: number | string;
  id?: number | string;
}

export interface AiWorkspace {
  workspace_agent_id: number | string;
  name?: string;
  workspace_name?: string;
  cloud_ip?: string;
  is_builtin?: boolean;
  employee_name?: string;
  workspace_path?: string;
  session_retention_days?: number;
  init_status?: string;
  session_url?: string | null;
}

export interface AiRuntimeResponse {
  runtimes?: AiWorkspace[];
}

export interface AiWorkspaceListResponse {
  workspaces?: AiWorkspace[];
}

export interface AiSessionRecord {
  id?: string;
  session_id?: string;
  cid?: string;
  title?: string;
  name?: string;
  directory?: string;
  cwd?: string;
  parentID?: string;
  parent_id?: string;
  state?: string;
  status?: string;
  last_active_at?: number;
  time?: { updated?: number; created?: number };
  [key: string]: unknown;
}

export interface AiSessionsResponse {
  conversations?: AiSessionRecord[];
  sessions?: AiSessionRecord[];
  directory?: string | null;
}

export interface AiSessionMessagePart {
  type?: string;
  text?: string;
  id?: string;
  messageID?: string;
  tool?: string;
  state?: {
    status?: string;
    input?: Record<string, unknown>;
    output?: unknown;
    title?: string;
    time?: { start?: number; end?: number };
  };
  [key: string]: unknown;
}

export interface AiSessionMessage {
  id?: string;
  role?: string;
  type?: string;
  content?: string;
  text?: string;
  info?: { id?: string; role?: string; time?: { completed?: number } };
  parts?: AiSessionMessagePart[];
  [key: string]: unknown;
}

export interface AiSessionMessageResponse {
  messages?: AiSessionMessage[];
  data?: AiSessionMessage[];
  codex_recovered?: boolean;
  [key: string]: unknown;
}

export interface AiPermissionRecord {
  permission_id?: string | number;
  asked_at?: number | string;
  daemon_id?: string;
  tool?: string;
  command?: string;
  decision?: string;
  source?: string;
}

export interface AiBatchDeleteFailure {
  cid?: string;
  title?: string;
  error?: string;
}

export interface AiBatchDeleteResult {
  requested?: number;
  expanded?: number;
  deleted?: string[];
  failed?: AiBatchDeleteFailure[];
}

export interface AiCleanupStatus {
  enabled?: boolean;
  interval_ms?: number;
  last_run?: { started_at?: number | string; deleted?: number };
}

export interface AiResidualItem {
  session_id?: string;
  title?: string;
  workspace_name?: string;
  cloud_ip?: string;
  created_at?: number | string;
}

export interface AiResidualResponse {
  residual?: AiResidualItem[];
  errors?: { message?: string }[];
  released?: string[];
}

/** 工作区范围：有 workspace_agent_id 时所有会话接口都带它。 */
function wsQuery(workspaceAgentId: string | number | undefined) {
  return workspaceAgentId ? { workspace_agent_id: workspaceAgentId } : undefined;
}

export function getAiConfig(): Promise<AiConfigResponse> {
  return apiJson<AiConfigResponse>('/api/ai/config');
}

export function getClientIp(): Promise<{ ip?: string }> {
  return apiJson<{ ip?: string }>('/api/client/ip');
}

export function clearAiSession(): Promise<unknown> {
  return apiJson<unknown>('/api/ai/clear-session', { method: 'POST', parse: 'json-safe' });
}

/** 助手对话流式接口：返回原始 Response，由调用方按 SSE 行读取 */
export function postAiChatStream(body: Record<string, unknown>): Promise<Response> {
  return apiFetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body as ApiBody,
  });
}

export function listAiSessions(workspaceAgentId?: string | number): Promise<AiSessionsResponse> {
  return apiJson<AiSessionsResponse>('/api/ai/sessions', { query: wsQuery(workspaceAgentId), parse: 'json-safe' });
}

export function getCodexStatus(workspaceAgentId?: string | number): Promise<{ alive?: boolean; recovering?: boolean }> {
  return apiJson<{ alive?: boolean; recovering?: boolean }>('/api/ai/sessions/codex-status', {
    query: wsQuery(workspaceAgentId),
    parse: 'json-safe',
  });
}

export function getAiRuntimeRows(): Promise<AiRuntimeResponse> {
  return apiJson<AiRuntimeResponse>('/api/ai/sessions/runtime', { parse: 'json-safe' });
}

export function listAiWorkspaces(): Promise<AiWorkspaceListResponse> {
  return apiJson<AiWorkspaceListResponse>('/api/ai/sessions/workspaces', { parse: 'json-safe' });
}

export function createAiSession(
  workspaceAgentId: string | number | undefined,
  body: Record<string, unknown>,
): Promise<{ id?: string; session_id?: string; cid?: string }> {
  return apiJson<{ id?: string; session_id?: string; cid?: string }>('/api/ai/sessions', {
    method: 'POST',
    query: wsQuery(workspaceAgentId),
    body,
    parse: 'json-safe',
  });
}

export function getSessionMessages(
  cid: string,
  opts: { limit: number; before?: string; workspaceAgentId?: string | number },
): Promise<AiSessionMessageResponse> {
  return apiJson<AiSessionMessageResponse>(
    `/api/ai/sessions/${encodeURIComponent(cid)}/messages`,
    {
      query: {
        limit: opts.limit,
        before: opts.before,
        ...(wsQuery(opts.workspaceAgentId) || {}),
      },
      parse: 'json-safe',
    },
  );
}

export function getSessionPermissions(
  cid: string,
  workspaceAgentId?: string | number,
): Promise<{ permissions?: AiPermissionRecord[] }> {
  return apiJson<{ permissions?: AiPermissionRecord[] }>(
    `/api/ai/sessions/${encodeURIComponent(cid)}/permissions`,
    { query: wsQuery(workspaceAgentId), parse: 'json-safe' },
  );
}

export function postSessionPrompt(
  cid: string,
  body: Record<string, unknown>,
  workspaceAgentId?: string | number,
): Promise<{ codex_recovered?: boolean; accepted?: boolean }> {
  return apiJson<{ codex_recovered?: boolean; accepted?: boolean }>(
    `/api/ai/sessions/${encodeURIComponent(cid)}/prompt`,
    { method: 'POST', query: wsQuery(workspaceAgentId), body, parse: 'json-safe' },
  );
}

export function deleteAiSession(
  cid: string,
  workspaceAgentId?: string | number,
): Promise<unknown> {
  return apiJson<unknown>(`/api/ai/sessions/${encodeURIComponent(cid)}`, {
    method: 'DELETE',
    query: wsQuery(workspaceAgentId),
    parse: 'json-safe',
  });
}

export function batchDeleteAiSessions(
  cids: string[],
  workspaceAgentId?: string | number,
): Promise<AiBatchDeleteResult> {
  return apiJson<AiBatchDeleteResult>('/api/ai/sessions/batch-delete', {
    method: 'POST',
    query: wsQuery(workspaceAgentId),
    body: { cids },
    parse: 'json-safe',
  });
}

export function saveWorkspaceRetention(
  workspaceAgentId: string | number,
  retentionDays: number,
): Promise<unknown> {
  return apiJson<unknown>('/api/ai/sessions/workspace-retention', {
    method: 'POST',
    body: { workspace_agent_id: Number(workspaceAgentId), retention_days: retentionDays },
    parse: 'json-safe',
  });
}

export function getCleanupStatus(): Promise<{ success?: boolean; data?: AiCleanupStatus }> {
  return apiJson<{ success?: boolean; data?: AiCleanupStatus }>('/api/ai/sessions/cleanup-status', {
    parse: 'json-safe',
  });
}

export function getResidualSessions(): Promise<{ success?: boolean; data?: AiResidualResponse }> {
  return apiJson<{ success?: boolean; data?: AiResidualResponse }>('/api/ai/sessions/residual', {
    parse: 'json-safe',
  });
}

export function cleanResidualSessions(
  sessionIds: string[],
): Promise<{ success?: boolean; data?: AiResidualResponse }> {
  return apiJson<{ success?: boolean; data?: AiResidualResponse }>('/api/ai/sessions/residual/clean', {
    method: 'POST',
    body: { session_ids: sessionIds },
    parse: 'json-safe',
  });
}
