/**
 * 系统设置域接口。
 *
 * 覆盖设置页各标签与工作区 Agent 管理：
 *  - 定时任务配置 /api/schedule/config；
 *  - 监控接入 /api/platform-monitor/configuration（加载/保存/测试/立即同步）；
 *  - 凭据库 /api/credentials/**（列表、校验、查看明文、保存、删除）；
 *  - CRH 产品目录与令牌校验 /api/crh/**；
 *  - AI 配置 /api/ai/config、连接测试 /api/ai/chat、CSC 执行机 /api/ai/csc/**；
 *  - 工作区 Agent /api/workspace-agents/**（模板、技能、调试、自动更新、环境变量绑定、知识注入、运行时）；
 *  - 系统设置 /api/system-settings 与用户 /users。
 *
 * 接口路径、字段与成功/失败口径与旧 settings.js 保持一致。
 */

import { apiJson, apiUrl } from './client';

// ==================== 定时任务 ====================

export interface SyncRule {
  product: string;
  version: string;
  paths: string[];
}

export interface ScheduleTaskEntry {
  enabled?: boolean;
  cron?: string;
  description?: string;
  days?: number;
  sync_rules?: SyncRule[];
}

export type ScheduleConfig = Record<string, ScheduleTaskEntry>;

export interface ScheduleConfigResponse {
  data?: ScheduleConfig;
  success?: boolean;
  error?: string;
}

export function getScheduleConfig(): Promise<ScheduleConfigResponse> {
  return apiJson<ScheduleConfigResponse>('/api/schedule/config', { parse: 'json-safe' });
}

export function saveScheduleConfig(config: ScheduleConfig): Promise<{ success?: boolean; error?: string }> {
  return apiJson<{ success?: boolean; error?: string }>('/api/schedule/config', {
    method: 'POST',
    body: config as unknown as Record<string, unknown>,
    parse: 'json-safe',
  });
}

// ==================== 监控接入 ====================

export interface MonitorConnectionSourceField {
  effective?: string;
  source?: string;
  env?: string;
}

export interface MonitorConnectionData {
  prometheus_url?: string;
  console_url?: string;
  source?: Record<string, string>;
  sync_environments?: boolean;
  sync_interval_minutes?: number;
  sync_products?: string;
  last_sync?: {
    at?: string;
    actor?: string;
    environments?: number;
    nodes?: number;
    remote_clusters?: number;
  };
}

export interface MonitorTestItem {
  ok?: boolean;
  message?: string;
}

export interface MonitorTestResponse {
  prometheus?: MonitorTestItem;
  console?: MonitorTestItem;
}

export function getMonitorConfiguration(): Promise<MonitorConnectionData> {
  return apiJson<MonitorConnectionData>('/api/platform-monitor/configuration', {
    parse: 'json-safe',
  });
}

export function saveMonitorConfiguration(
  body: Record<string, unknown>,
): Promise<MonitorConnectionData> {
  return apiJson<MonitorConnectionData>('/api/platform-monitor/configuration', {
    method: 'PUT',
    body,
    parse: 'json-safe',
  });
}

export function testMonitorConnection(): Promise<MonitorTestResponse> {
  return apiJson<MonitorTestResponse>('/api/platform-monitor/configuration/test', {
    method: 'POST',
    body: {},
    parse: 'json-safe',
  });
}

export function syncMonitorEnvironments(): Promise<{ environments?: number; nodes?: number }> {
  return apiJson<{ environments?: number; nodes?: number }>('/api/platform-monitor/configuration/sync', {
    method: 'POST',
    body: {},
    parse: 'json-safe',
  });
}

// ==================== 凭据库 ====================

export interface CredentialRow {
  id?: number;
  provider?: string;
  host?: string;
  label?: string;
  scope?: string | null;
  secret_type?: string;
  is_default?: boolean;
  verified?: boolean;
  verifiable?: boolean;
  mine?: boolean;
  enabled?: boolean;
  owner_id?: string;
  checked_at?: string | null;
  check_error?: string | null;
  write_check?: string | null;
  [key: string]: unknown;
}

export interface CredentialListResponse {
  success?: boolean;
  error?: string;
  credentials?: CredentialRow[];
}

export interface CredentialVerifyResult {
  ok?: boolean;
  message?: string;
  error?: string;
  can_write?: boolean | null;
  write_check?: string;
  code?: string;
  identity?: { name?: string; username?: string; email?: string; provider?: string };
}

export interface CredentialVerifyResponse extends CredentialVerifyResult {
  success?: boolean;
}

export interface CredentialSecretResponse {
  success?: boolean;
  secret?: string;
  message?: string;
  error?: string;
}

export function listCredentials(): Promise<CredentialListResponse> {
  return apiJson<CredentialListResponse>('/api/credentials', { parse: 'json-safe' });
}

export function verifyCredential(
  body: Record<string, unknown>,
): Promise<CredentialVerifyResponse> {
  return apiJson<CredentialVerifyResponse>('/api/credentials/verify', {
    method: 'POST',
    body,
    parse: 'json-safe',
  });
}

export function getCredentialSecret(params: {
  provider: string;
  host?: string;
  label: string;
}): Promise<CredentialSecretResponse> {
  return apiJson<CredentialSecretResponse>('/api/credentials/secret', {
    query: params,
    parse: 'json-safe',
  });
}

export function saveCredential(body: Record<string, unknown>): Promise<{
  success?: boolean;
  error?: string;
  message?: string;
}> {
  return apiJson<{ success?: boolean; error?: string; message?: string }>('/api/credentials', {
    method: 'POST',
    body,
    parse: 'json-safe',
  });
}

export function deleteCredential(params: {
  provider: string;
  host?: string;
  label: string;
  shared?: string;
}): Promise<{ success?: boolean; error?: string; message?: string }> {
  return apiJson<{ success?: boolean; error?: string; message?: string }>('/api/credentials', {
    method: 'DELETE',
    query: {
      host: params.host || '',
      provider: params.provider,
      label: params.label,
      shared: params.shared,
    },
    parse: 'json-safe',
  });
}

// ==================== CRH ====================

export interface CrhProduct {
  name: string;
  versions?: string[];
}

export interface CrhProductTreeResponse {
  code?: number;
  data?: CrhProduct[];
  error?: string;
}

export function getCrhProductTree(): Promise<CrhProductTreeResponse> {
  return apiJson<CrhProductTreeResponse>('/api/crh/product-tree', { parse: 'json-safe' });
}

// 令牌放 POST 请求体，避免出现在 URL（query 会进入访问日志与浏览器历史）
export function validateCrhToken(ipdToken: string, authorization: string): Promise<{
  code?: number;
  error?: string;
  data?: { valid?: boolean; message?: string };
}> {
  return apiJson('/api/crh/validate-token', {
    method: 'POST',
    body: { ipd_token: ipdToken, authorization },
    parse: 'json-safe',
  });
}

export function getSystemSettings(): Promise<{ data?: Record<string, string> }> {
  return apiJson<{ data?: Record<string, string> }>('/api/system-settings', {
    parse: 'json-safe',
  });
}

export function saveSystemSettings(
  settings: Record<string, string>,
): Promise<{ success?: boolean; error?: string }> {
  return apiJson<{ success?: boolean; error?: string }>('/api/system-settings', {
    method: 'PUT',
    body: { settings },
    parse: 'json-safe',
  });
}

// ==================== AI 配置 ====================

export interface AiQuickActionItem {
  icon?: string;
  label?: string;
  prompt?: string;
  isGlobal?: boolean;
}

export interface SettingsAiConfig {
  openclaw?: { base_url?: string; hook_token?: string; default_agent?: string };
  agents?: Record<string, { name?: string }>;
  csc?: { cloud_ip?: string; cloud_password?: string; plugin_dir?: string };
  quick_actions?: AiQuickActionItem[];
  settings?: {
    temperature?: number;
    max_tokens?: number;
    stream?: boolean;
  };
}

export interface SettingsAiConfigResponse {
  config?: SettingsAiConfig;
}

export function getSettingsAiConfig(): Promise<SettingsAiConfigResponse> {
  return apiJson<SettingsAiConfigResponse>('/api/ai/config', { parse: 'json-safe' });
}

export function saveSettingsAiConfig(body: Record<string, unknown>): Promise<{
  success?: boolean;
  error?: string;
  config?: SettingsAiConfig;
}> {
  return apiJson<{ success?: boolean; error?: string; config?: SettingsAiConfig }>('/api/ai/config', {
    method: 'POST',
    body,
    parse: 'json-safe',
  });
}

export function testAiChat(body: Record<string, unknown>): Promise<{
  error?: string;
  content?: string;
}> {
  return apiJson('/api/ai/chat', { method: 'POST', body, parse: 'json-safe' });
}

// ==================== CSC 执行机 ====================

export type CscConfigBody = {
  cloud_ip: string;
  cloud_password: string;
  plugin_dir: string;
};

export interface CscCheckItem {
  ok?: boolean;
  label?: string;
  detail?: string;
  elapsed_ms?: number;
  path?: string;
  version?: string;
  latest_version?: string;
  up_to_date?: boolean;
  consistent?: boolean;
  candidates?: { version?: string; path: string }[];
}

export interface CscCheckResponse {
  checks?: Record<string, CscCheckItem>;
}

export interface CscTestResponse {
  ok?: boolean;
  serverNotRunning?: boolean;
  output?: string;
  error?: string;
}

export interface CscSetupStep {
  id?: string;
  state?: string;
  title?: string;
  detail?: string;
}

export interface CscSetupSession {
  id: string;
  host?: string;
  done?: boolean;
  error?: string;
  login_state?: string;
  login_url?: string;
  login_log?: string;
  manual_action?: string;
  models?: string[];
  current_model?: string;
  steps?: CscSetupStep[];
}

export interface CscSetupModelSwitchStep {
  detail?: string;
}

export function saveCscConfig(body: CscConfigBody): Promise<{ success?: boolean; error?: string }> {
  return apiJson<{ success?: boolean; error?: string }>('/api/ai/csc/config', {
    method: 'POST',
    body,
    parse: 'json-safe',
  });
}

export function checkCsc(body: { cloud_ip: string; cloud_password: string }): Promise<CscCheckResponse> {
  return apiJson<CscCheckResponse>('/api/ai/csc/check', {
    method: 'POST',
    body,
    parse: 'json-safe',
  });
}

export function testCsc(body: {
  cloud_ip: string;
  cloud_password: string;
  plugin_path: string;
}): Promise<CscTestResponse> {
  return apiJson<CscTestResponse>('/api/ai/csc/test', {
    method: 'POST',
    body,
    parse: 'json-safe',
  });
}

export function startCscSetup(body: {
  cloud_ip: string;
  cloud_password: string;
}): Promise<{ ok?: boolean; error?: string; session?: CscSetupSession }> {
  return apiJson('/api/ai/csc/setup', { method: 'POST', body, parse: 'json-safe' });
}

export function getCscSetup(sid: string): Promise<{
  ok?: boolean;
  error?: string;
  session?: CscSetupSession;
}> {
  return apiJson(`/api/ai/csc/setup/${encodeURIComponent(sid)}`, { parse: 'json-safe' });
}

export function applyCscSetupModel(
  sid: string,
  body: { model: string; cloud_password: string },
): Promise<{
  ok?: boolean;
  error?: string;
  session?: CscSetupSession;
  step?: CscSetupModelSwitchStep;
}> {
  return apiJson(`/api/ai/csc/setup/${encodeURIComponent(sid)}/model`, {
    method: 'POST',
    body,
    parse: 'json-safe',
  });
}

// ==================== 工作区 Agent ====================

export interface EnvVarRequirement {
  env_var: string;
  description?: string;
  type?: string;
  source?: string;
  platform?: string;
  path?: string;
}

export interface WorkspaceSkillItem {
  slug: string;
  type?: string;
  tags?: string[];
}

export interface AgentBaseline {
  agent?: string;
  changed?: boolean;
  checked_at?: string;
}

export interface WorkspaceRuntime {
  cloud_ip?: string;
  device_id?: string;
  daemon_id?: string;
  workspace_id?: string;
  workspace_name?: string;
  workspace_path?: string;
  codex_version?: string;
  cs_cloud_version?: string;
  tools_checked_at?: string;
  last_init_at?: string;
  init_status?: string;
  init_error?: string;
  agent_baseline?: AgentBaseline;
  auto_update_enabled?: boolean;
  auto_update_interval_hours?: number | string;
  auto_update_last_status?: string;
  scope_tags?: string[];
  env_bindings?: EnvBinding[];
  [key: string]: unknown;
}

export interface EnvBinding {
  env_var?: string;
  provider?: string;
  host?: string;
  label?: string;
}

export interface WorkspaceAgent {
  id: number;
  name?: string;
  work_path?: string;
  is_builtin?: boolean;
  owner_id?: string;
  created_by?: string;
  user_count?: number;
  ready?: boolean;
  skills?: string[];
  items?: WorkspaceSkillItem[];
  required_env_vars?: EnvVarRequirement[];
  my_runtime?: WorkspaceRuntime | null;
  [key: string]: unknown;
}

export interface WorkspaceAgentListResponse {
  success?: boolean;
  workspace_agents?: WorkspaceAgent[];
  error?: string;
}

export function listWorkspaceAgents(): Promise<WorkspaceAgentListResponse> {
  return apiJson<WorkspaceAgentListResponse>('/api/workspace-agents', { parse: 'json-safe' });
}

export function createWorkspaceAgent(body: Record<string, unknown>): Promise<{
  success?: boolean;
  error?: string;
  errors?: string[];
}> {
  return apiJson('/api/workspace-agents', { method: 'POST', body, parse: 'json-safe' });
}

export function updateWorkspaceAgent(
  id: number | string,
  body: Record<string, unknown>,
): Promise<{ success?: boolean; error?: string }> {
  return apiJson(`/api/workspace-agents/${encodeURIComponent(String(id))}`, {
    method: 'PUT',
    body,
    parse: 'json-safe',
  });
}

export function deleteWorkspaceAgent(
  id: number | string,
): Promise<{ success?: boolean; error?: string }> {
  return apiJson(`/api/workspace-agents/${encodeURIComponent(String(id))}`, {
    method: 'DELETE',
    parse: 'json-safe',
  });
}

export function checkWorkspaceSkill(slug: string): Promise<{
  success?: boolean;
  verified?: boolean;
  reason?: string;
  exists?: boolean;
  item_type?: string;
  version?: string;
  error?: string;
}> {
  return apiJson('/api/workspace-agents/skills/check', {
    query: { slug },
    parse: 'json-safe',
  });
}

export function addWorkspaceSkill(
  id: number | string,
  body: { slug: string; type?: string },
): Promise<{
  success?: boolean;
  error?: string;
  errors?: string[];
  item_type?: string;
  verified?: boolean;
  reason?: string;
  version?: string;
}> {
  return apiJson(`/api/workspace-agents/${encodeURIComponent(String(id))}/skills`, {
    method: 'POST',
    body,
    parse: 'json-safe',
  });
}

export function removeWorkspaceSkill(
  id: number | string,
  slug: string,
): Promise<{ success?: boolean; error?: string }> {
  return apiJson(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/skills/${encodeURIComponent(slug)}`,
    { method: 'DELETE', parse: 'json-safe' },
  );
}

export function patchWorkspaceSkill(
  id: number | string,
  slug: string,
  body: { tags?: string[]; type?: string },
): Promise<{ success?: boolean; message?: string; error?: string }> {
  return apiJson(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/skills/${encodeURIComponent(slug)}`,
    { method: 'PATCH', body, parse: 'json-safe' },
  );
}

export interface SkillStatusItem {
  slug?: string;
  state?: string;
  local_version?: string;
  latest_version?: string;
  [key: string]: unknown;
}

export interface SkillStatusResponse {
  success?: boolean;
  error?: string;
  ready?: boolean;
  reason?: string;
  detail?: string;
  items?: SkillStatusItem[];
  total?: number;
  expected?: number;
  versions_checked?: boolean;
  versions_reason?: string;
}

export function getWorkspaceSkillStatus(
  id: number | string,
  tags: string[],
): Promise<SkillStatusResponse> {
  return apiJson<SkillStatusResponse>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/skill-status`,
    { query: tags.length ? { tags: tags.join(',') } : undefined, parse: 'json-safe' },
  );
}

export interface DebugStateEntry {
  branch?: string;
  commit?: string;
  type?: string;
}

export interface DebugResultItem {
  slug: string;
  exists?: boolean;
  commit?: string;
  reason?: string;
}

export interface SkillDebugResponse {
  success?: boolean;
  error?: string;
  message?: string;
  state?: Record<string, DebugStateEntry>;
  results?: DebugResultItem[];
  candidates?: string[];
  items?: WorkspaceSkillItem[];
  branch_ok?: boolean;
  branch_error?: string;
}

export interface SkillDebugInstallResponse {
  success?: boolean;
  error?: string;
  message?: string;
  result?: {
    installed?: { slug?: string; commit?: string }[];
    failures?: { slug?: string; phase?: string; detail?: string }[];
  };
}

export interface SkillDebugRestoreResponse {
  success?: boolean;
  error?: string;
  message?: string;
  result?: { removed?: string[] };
}

export function getWorkspaceSkillsDebug(
  id: number | string,
  options: { branch?: string; tags?: string[] } = {},
): Promise<SkillDebugResponse> {
  return apiJson<SkillDebugResponse>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/skills/debug`,
    {
      query: {
        branch: options.branch || undefined,
        tags: options.tags?.length ? options.tags.join(',') : undefined,
      },
      parse: 'json-safe',
    },
  );
}

export function installWorkspaceDebug(
  id: number | string,
  body: { slugs: string[]; branch: string; tags: string[] },
): Promise<SkillDebugInstallResponse> {
  return apiJson<SkillDebugInstallResponse>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/skills/debug`,
    { method: 'POST', body, parse: 'json-safe' },
  );
}

export function restoreWorkspaceDebug(
  id: number | string,
  slugs: string[],
): Promise<SkillDebugRestoreResponse> {
  return apiJson<SkillDebugRestoreResponse>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/skills/debug/restore`,
    { method: 'POST', body: { slugs }, parse: 'json-safe' },
  );
}

export function saveScopeTags(
  id: number | string,
  tags: string[],
): Promise<{ message?: string; error?: string }> {
  return apiJson<{ message?: string; error?: string }>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/scope-tags`,
    { method: 'PUT', body: { tags }, parse: 'json-safe' },
  );
}

export interface AutoUpdateResolvedItem {
  slug?: string;
}

export interface AutoUpdateConfig {
  enabled?: boolean;
  interval_hours?: number | string;
  scope_tags?: string[];
  last_status?: string;
  last_at?: string;
  last_error?: string;
}

export interface AutoUpdateResponse {
  success?: boolean;
  error?: string;
  message?: string;
  auto_update?: AutoUpdateConfig;
  limits?: {
    default_interval_hours?: number;
    min_interval_hours?: number;
    max_interval_hours?: number;
  };
  debug?: {
    checked?: boolean;
    active?: boolean;
    error?: string;
    branches?: Record<string, { branch?: string }>;
  };
  resolved_items?: AutoUpdateResolvedItem[];
}

export function getAutoUpdate(id: number | string): Promise<AutoUpdateResponse> {
  return apiJson<AutoUpdateResponse>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/auto-update`,
    { parse: 'json-safe' },
  );
}

export function saveAutoUpdate(
  id: number | string,
  body: { enabled: boolean; interval_hours: number },
): Promise<AutoUpdateResponse & { warning?: string }> {
  return apiJson<AutoUpdateResponse & { warning?: string }>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/auto-update`,
    { method: 'PUT', body, parse: 'json-safe' },
  );
}

export function saveEnvBindings(
  id: number | string,
  body: { bindings: EnvBinding[] },
): Promise<{ success?: boolean; error?: string; message?: string; detail?: { message?: string } }> {
  return apiJson<{ success?: boolean; error?: string; message?: string; detail?: { message?: string } }>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/env-bindings`,
    { method: 'PUT', body, parse: 'json-safe' },
  );
}

export interface KnowledgeEntry {
  env_var: string;
  state?: string;
  ok?: boolean;
  code?: string;
  message?: string;
  value?: string;
  literal?: boolean;
  shared?: boolean;
}

export interface KnowledgeStatusResponse {
  knowledge_inject?: {
    code?: string;
    message?: string;
    injected?: boolean;
    restarted?: boolean;
    restart_message?: string;
    entries?: KnowledgeEntry[];
    present?: string[];
    types?: Record<string, { label?: string; target?: string }>;
  };
  required_env_vars?: EnvVarRequirement[];
}

export function getKnowledgeStatus(id: number | string): Promise<KnowledgeStatusResponse> {
  return apiJson<KnowledgeStatusResponse>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/knowledge-status`,
    { parse: 'json-safe' },
  );
}

export function injectKnowledgeToken(id: number | string): Promise<KnowledgeStatusResponse> {
  return apiJson<KnowledgeStatusResponse>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/inject-knowledge-token`,
    { method: 'POST', parse: 'json-safe' },
  );
}

export interface InitRuntimeResponse {
  ok?: boolean;
  error?: string;
  code?: string;
  detail?: { error?: string };
  capability_error?: string;
  capabilities?: { ok?: boolean; installed?: string[] };
  knowledge_inject?: {
    code?: string;
    message?: string;
    injected?: boolean;
    restarted?: boolean;
  };
}

export function initWorkspaceRuntime(
  id: number | string,
  body: { cloud_ip: string; cloud_password: string },
): Promise<InitRuntimeResponse> {
  return apiJson<InitRuntimeResponse>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/init-runtime`,
    { method: 'POST', body, parse: 'json-safe' },
  );
}

export interface BaselineCheckResponse {
  ok?: boolean;
  error?: string;
  message?: string;
  code?: string;
  agent?: string;
  required_agent?: string;
  saved?: boolean;
}

export function checkAgentBaseline(id: number | string): Promise<BaselineCheckResponse> {
  return apiJson<BaselineCheckResponse>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/check-baseline`,
    { method: 'POST', body: {}, parse: 'json-safe' },
  );
}

export interface RefreshToolsResponse {
  success?: boolean;
  error?: string;
  message?: string;
  tools?: { codex?: { version?: string }; cs_cloud?: { version?: string } };
}

export function refreshWorkspaceTools(id: number | string): Promise<RefreshToolsResponse> {
  return apiJson<RefreshToolsResponse>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/refresh-tools`,
    { method: 'POST', body: {}, parse: 'json-safe' },
  );
}

export interface RepairStep {
  step?: string;
  ok?: boolean;
  message?: string;
}

export interface RepairResponse {
  ok?: boolean;
  error?: string;
  message?: string;
  code?: string;
  failedStep?: string;
  steps?: RepairStep[];
}

export function restartAgentOnHost(id: number | string): Promise<{
  ok?: boolean;
  message?: string;
  error?: string;
  code?: string;
}> {
  return apiJson<{ ok?: boolean; message?: string; error?: string; code?: string }>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/restart-agent`,
    { method: 'POST', body: {}, parse: 'json-safe' },
  );
}

export function repairAgentHost(id: number | string): Promise<RepairResponse> {
  return apiJson<RepairResponse>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/repair`,
    { method: 'POST', body: {}, parse: 'json-safe' },
  );
}

export function listUsers(): Promise<{ users?: unknown[] }> {
  return apiJson<{ users?: unknown[] }>('/users', { parse: 'json-safe' });
}

export interface WorkspaceAgentUser {
  employee_id?: string;
  employee_name?: string;
  cloud_ip?: string;
  init_status?: string;
  [key: string]: unknown;
}

export function listWorkspaceAgentUsers(
  id: number | string,
): Promise<{ success?: boolean; users?: WorkspaceAgentUser[]; error?: string }> {
  return apiJson<{ success?: boolean; users?: WorkspaceAgentUser[]; error?: string }>(
    `/api/workspace-agents/${encodeURIComponent(String(id))}/users`,
    { parse: 'json-safe' },
  );
}

export function workspaceSkillSyncStreamUrl(id: number | string, force: boolean, tags: string[]): string {
  return apiUrl(`/api/workspace-agents/${encodeURIComponent(String(id))}/sync-skills/stream`, {
    force: force ? 1 : 0,
    tags: tags.join(','),
  });
}
