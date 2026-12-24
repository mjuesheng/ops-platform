/**
 * 问题管理接口层。
 *
 * 数据来源（仅 HCI&SCP 产品可用，平台产品头由 platform-product.js 全局注入）：
 *  - GET  /api/team/issues        团队 issue 聚合（后端从 gitlab_issues 表读，DB 空时实时拉取补库；列表不带 description）
 *  - GET  /api/team/issues/detail 单条 issue 描述（展开行按需取）
 *  - POST /api/team/issues/sync   强制同步 GitLab 所有 issue 仓库
 *  - GET/PUT /api/team/settings   人员 / 仓库 / 责任田设置（任意登录用户可编辑）
 *  - GET/POST /api/issues/sync-config  同步配置（最近同步时间、状态）
 *  - GET  /api/gitlab/issues      仓库视图实时拉取单个仓库的 issue
 *  - GET  /api/gitlab/config      GitLab 默认地址、默认仓库与 assignee/labels
 *  - POST /api/issues/create      创建 Issue
 *  - GET  /api/credentials/resolve  取服务端保存的 GitLab Token（按域名，个人优先于共享）
 *
 * 后端沿用旧模块 `{ error }` / `{ success, data }` 契约，这里统一转成 ApiError。
 */
import { apiJson, fieldText } from './client';
import { fetchEnvList } from './environments';

export interface TeamIssue {
  repo_name: string;
  repo_project: string;
  iid: number;
  title: string;
  /** lean 列表不返回，展开行时通过 getTeamIssueDetail 获取 */
  description?: string;
  state: string;
  author: string;
  author_name: string;
  labels: string[];
  web_url: string;
  created_at: string;
  synced_at?: string | null;
}

export interface TeamIssueDetail {
  success?: boolean;
  description: string;
}

export interface TeamIssuesResult {
  data: TeamIssue[];
  source?: string;
  count?: number;
  warning?: string;
}

export interface TeamIssuesSyncResult {
  success: boolean;
  total: number;
  teamCount: number;
  upsertCount: number;
  repos: number;
  data: TeamIssue[];
}

export interface RepoIssue {
  iid: number;
  title: string;
  state: string;
  author: string;
  author_name: string;
  created_at: string;
  web_url: string;
  labels: string[];
}

export interface RepoIssuesResult {
  data: RepoIssue[];
  total?: number;
  skipped?: string;
}

export interface IssueMember {
  code: string;
  name: string;
  gitlab_username: string;
}

export interface IssueRepo {
  name: string;
  project: string;
  description: string;
}

export interface IssueResponsibility {
  l1: string;
  l2: string;
  owner: string;
  repo: string;
  tags: string[];
}

export interface TeamSettings {
  success: boolean;
  canEdit: boolean;
  members: IssueMember[];
  repos: IssueRepo[];
  responsibility: IssueResponsibility[];
}

export interface TeamSettingsPayload {
  members: IssueMember[];
  repos: IssueRepo[];
  responsibility?: IssueResponsibility[];
}

export interface GitlabConfig {
  base_url?: string;
  project?: string;
  assignee?: string;
  labels?: string;
  issue_repos?: Array<{ name?: string; project?: string; description?: string }>;
}

export interface IssueSyncConfig {
  interval_minutes?: number;
  last_sync_at?: string | null;
  last_sync_status?: string | null;
  last_sync_msg?: string | null;
  last_sync_count?: number | null;
}

export interface CreateIssuePayload {
  title: string;
  description: string;
  baseUrl: string;
  project: string;
  token: string;
  assignee?: string;
  labels?: string;
  /** 同步到其它仓库时携带源 Issue 信息（后端写入描述/标签并支持回溯） */
  sourceIssueUrl?: string;
  sourceIssueIid?: number;
  sourceRepoName?: string;
}

export interface CreateIssueResult {
  success?: boolean;
  ok?: boolean;
  status?: number;
  issue_url?: string;
  url?: string;
  issue?: { web_url?: string; iid?: number; title?: string };
  data?: { web_url?: string; iid?: number; title?: string };
}

function legacyError(body: unknown, status: number, fallback: string): string {
  return fieldText(body, ['error', 'message', 'msg', 'detail']) || `${fallback}（HTTP ${status}）`;
}

const statusOnly = (fallback: string) => (body: unknown, ok: boolean, status: number): string | null =>
  ok ? null : legacyError(body, status, fallback);

/** 团队 issue 聚合 GET /api/team/issues?lean=1（列表不带描述，展开行按需取） */
export function getTeamIssues(signal?: AbortSignal): Promise<TeamIssuesResult> {
  return apiJson<TeamIssuesResult>('/api/team/issues', {
    query: { lean: 1 },
    signal,
    parse: 'json-safe',
    validate: statusOnly('加载问题列表失败'),
  });
}

/** 单条 issue 描述 GET /api/team/issues/detail?repo_name=&iid= */
export async function getTeamIssueDetail(
  repoName: string,
  iid: number,
  signal?: AbortSignal,
): Promise<TeamIssueDetail> {
  const result = await apiJson<{ description?: string }>('/api/team/issues/detail', {
    query: { repo_name: repoName, iid },
    signal,
    parse: 'json-safe',
    validate: statusOnly('加载 Issue 描述失败'),
  });
  return { description: typeof result?.description === 'string' ? result.description : '' };
}

/** 强制同步全部 issue 仓库 POST /api/team/issues/sync */
export function syncTeamIssues(signal?: AbortSignal): Promise<TeamIssuesSyncResult> {
  return apiJson<TeamIssuesSyncResult>('/api/team/issues/sync', {
    method: 'POST',
    body: {},
    signal,
    parse: 'json-safe',
    validate: statusOnly('同步问题失败'),
  });
}

/** 读取问题管理设置 GET /api/team/settings */
export function getTeamSettings(signal?: AbortSignal): Promise<TeamSettings> {
  return apiJson<TeamSettings>('/api/team/settings', {
    signal,
    parse: 'json-safe',
    validate: statusOnly('读取问题管理设置失败'),
  });
}

/** 保存问题管理设置 PUT /api/team/settings（任意登录用户） */
export function saveTeamSettings(payload: TeamSettingsPayload): Promise<TeamSettings> {
  return apiJson<TeamSettings>('/api/team/settings', {
    method: 'PUT',
    body: { ...payload } as unknown as Record<string, unknown>,
    parse: 'json-safe',
    validate: statusOnly('保存问题管理设置失败'),
  });
}

/** 读取最近同步状态 GET /api/issues/sync-config */
export async function getIssueSyncConfig(signal?: AbortSignal): Promise<IssueSyncConfig> {
  const result = await apiJson<{ data?: IssueSyncConfig }>('/api/issues/sync-config', {
    signal,
    parse: 'json-safe',
    validate: statusOnly('读取同步状态失败'),
  });
  return result?.data || {};
}

/** GitLab 默认配置（base_url / 默认仓库）GET /api/gitlab/config */
export function getIssueGitlabConfig(signal?: AbortSignal): Promise<GitlabConfig> {
  return apiJson<GitlabConfig>('/api/gitlab/config', {
    signal,
    parse: 'json-safe',
    validate: statusOnly('读取 GitLab 配置失败'),
  });
}

/** 仓库视图：实时拉取单个仓库的 issue GET /api/gitlab/issues?project= */
export async function getRepoIssues(
  project: string,
  options: { token?: string; signal?: AbortSignal } = {},
): Promise<RepoIssuesResult> {
  const headers: Record<string, string> = {};
  if (options.token) headers['x-gitlab-token'] = options.token;
  const result = await apiJson<{ data?: RepoIssue[]; total?: number; skipped?: string }>(
    '/api/gitlab/issues',
    {
      query: { project },
      headers,
      signal: options.signal,
      parse: 'json-safe',
      validate: statusOnly('拉取仓库问题失败'),
    },
  );
  return {
    data: Array.isArray(result?.data) ? result.data : [],
    total: typeof result?.total === 'number' ? result.total : undefined,
    skipped: result?.skipped,
  };
}

/** 取服务端保存的 GitLab Token：GET /api/credentials/resolve?host=<hostname> */
export async function resolveIssueGitlabToken(baseUrl: string): Promise<string | null> {
  let host = baseUrl;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    // baseUrl 非标准 URL 时保留原字符串
  }
  try {
    const result = await apiJson<{ secret?: unknown }>('/api/credentials/resolve', {
      query: { host },
      parse: 'json-safe',
      validate: () => null,
    });
    return result && typeof result.secret === 'string' && result.secret ? result.secret : null;
  } catch {
    return null;
  }
}

/** 创建 Issue POST /api/issues/create */
export function createIssue(payload: CreateIssuePayload): Promise<CreateIssueResult> {
  return apiJson<CreateIssueResult>('/api/issues/create', {
    method: 'POST',
    body: { ...payload } as unknown as Record<string, unknown>,
    parse: 'json-safe',
    validate: (body, ok, status) => {
      if (ok) return null;
      return legacyError(body, status, '创建 Issue 失败');
    },
  });
}

/** 提交 Issue 弹窗用：环境下拉项（IP + 产品） */
export interface IssueEnvOption {
  value: string;
  label: string;
  product: string;
}

/** 环境下拉数据来源 GET /api/envs（复用环境管理接口） */
export async function fetchIssueEnvOptions(signal?: AbortSignal): Promise<IssueEnvOption[]> {
  const envs = await fetchEnvList(signal);
  return envs
    .map((env) => {
      const ip = String(env.cluster_ip || env.manage_ip || '').trim();
      if (!ip) return null;
      const product = String(env.product || '').trim();
      const name = String(env.display_name || env.env_name || '').trim();
      const label = [ip, product ? `(${product})` : '', name ? `· ${name}` : '']
        .filter(Boolean)
        .join(' ');
      return { value: ip, label, product };
    })
    .filter((item): item is IssueEnvOption => item !== null);
}

export interface EnvSshInfo {
  user: string;
  password: string;
  port: number;
}

/**
 * 环境 SSH 信息 GET /api/upgrade/auth-info?clusterIp=（提交 Issue 模板 2.3 节用）。
 * 后端渲染模板时统一补 HCI/SCP 密码后缀，前端只传原始密码。
 */
export async function fetchEnvSshInfo(clusterIp: string, signal?: AbortSignal): Promise<EnvSshInfo | null> {
  if (!clusterIp) return null;
  try {
    const body = await apiJson<{
      code?: number;
      sshUser?: string;
      ssh_user?: string;
      password?: string;
      sshPort?: number;
      ssh_port?: number;
    }>('/api/upgrade/auth-info', {
      query: { clusterIp },
      signal,
      parse: 'json-safe',
      validate: () => null,
    });
    if (body.code !== 0 && body.code !== undefined) return null;
    return {
      user: body.sshUser || body.ssh_user || 'root',
      password: body.password || '',
      port: Number(body.sshPort || body.ssh_port || 22),
    };
  } catch {
    return null;
  }
}

export interface InspectionLogRow {
  [key: string]: unknown;
  id: number;
  inspection_id: number;
  hostname?: string;
  log_type?: string;
  severity?: string;
  action?: string;
  alarm_name?: string;
  object_type?: string;
  object_name?: string;
  description?: string;
  operator?: string;
  created_at?: string;
}

export interface InspectionLogQuery {
  env_ip: string;
  log_type: string;
  page?: number;
  limit?: number;
  keyword?: string;
}

export interface InspectionLogPage {
  data: InspectionLogRow[];
  total: number;
}

/** 环境历史日志 GET /api/ops/inspections/latest-logs（提交 Issue 弹窗模板数据源） */
export async function fetchInspectionLogs(
  query: InspectionLogQuery,
  signal?: AbortSignal,
): Promise<InspectionLogPage> {
  const body = await apiJson<{ code?: number; data?: InspectionLogRow[]; total?: number; error?: string }>(
    '/api/ops/inspections/latest-logs',
    {
      query: {
        env_ip: query.env_ip,
        log_type: query.log_type,
        page: query.page ?? 1,
        limit: query.limit ?? 30,
        keyword: query.keyword || '',
      },
      signal,
      parse: 'json-safe',
      validate: (parsed, ok, status) => {
        if (!ok) return legacyError(parsed, status, '读取历史日志失败');
        return null;
      },
    },
  );
  return {
    data: Array.isArray(body?.data) ? body.data : [],
    total: typeof body?.total === 'number' ? body.total : 0,
  };
}

export interface IssueTemplatePayload {
  template_type: string;
  log_data: InspectionLogRow;
  env_ip?: string;
  ssh_info?: EnvSshInfo | null;
  version_info?: string;
}

/** 渲染 4 种日志模板为 Issue Markdown POST /api/issues/render-template */
export async function renderIssueTemplate(payload: IssueTemplatePayload): Promise<string> {
  const body = await apiJson<{ code?: number; markdown?: string; error?: string }>(
    '/api/issues/render-template',
    {
      method: 'POST',
      body: { ...payload } as unknown as Record<string, unknown>,
      parse: 'json-safe',
      validate: (parsed, ok, status) => {
        if (!ok) return legacyError(parsed, status, '渲染 Issue 模板失败');
        return null;
      },
    },
  );
  if (typeof body.markdown !== 'string' || !body.markdown) {
    return Promise.reject(new Error('模板渲染结果为空'));
  }
  return body.markdown;
}
