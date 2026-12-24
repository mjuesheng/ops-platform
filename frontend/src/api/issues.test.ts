/**
 * 问题管理 API 层测试（api/issues.ts）：URL、方法、请求头/请求体、错误文案与返回值归一。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createIssue,
  fetchEnvSshInfo,
  fetchInspectionLogs,
  fetchIssueEnvOptions,
  getIssueGitlabConfig,
  getIssueSyncConfig,
  getRepoIssues,
  getTeamIssueDetail,
  getTeamIssues,
  getTeamSettings,
  renderIssueTemplate,
  resolveIssueGitlabToken,
  saveTeamSettings,
  syncTeamIssues,
} from './issues';

interface Reply {
  body: unknown;
  ok?: boolean;
  status?: number;
}

interface FetchCall {
  url: string;
  init?: RequestInit;
}

let calls: FetchCall[] = [];

function installFetch(handler: (url: string, init?: RequestInit) => Reply) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const reply = handler(String(input), init);
    return Promise.resolve({
      ok: reply.ok ?? true,
      status: reply.status ?? 200,
      json: async () => reply.body,
    });
  }));
}

beforeEach(() => {
  delete window.__OPS_BASE__;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.__OPS_BASE__;
});

describe('团队问题接口', () => {
  it('getTeamIssues 走 GET /api/team/issues?lean=1 并原样返回结果', async () => {
    installFetch(() => ({ body: { data: [{ iid: 1 }], source: 'db', count: 1 } }));
    const result = await getTeamIssues();
    expect(result.count).toBe(1);
    expect(calls.map((c) => c.url)).toEqual(['/api/team/issues?lean=1']);
    expect(calls[0].init?.method).toBeUndefined();
  });

  it('getTeamIssueDetail 按 repo_name 与 iid 取描述，缺字段回落空串', async () => {
    installFetch(() => ({ body: { success: true, description: '## 复现步骤' } }));
    await expect(getTeamIssueDetail('HCI-issue', 101)).resolves.toEqual({ description: '## 复现步骤' });
    expect(calls[0].url).toContain('/api/team/issues/detail?');
    expect(calls[0].url).toContain('repo_name=HCI-issue');
    expect(calls[0].url).toContain('iid=101');

    installFetch(() => ({ body: { success: true } }));
    await expect(getTeamIssueDetail('HCI-issue', 102)).resolves.toEqual({ description: '' });
  });

  it('getTeamIssueDetail 失败时透传后端错误文案', async () => {
    installFetch(() => ({ body: { error: '问题不存在' }, ok: false, status: 404 }));
    await expect(getTeamIssueDetail('HCI-issue', 999)).rejects.toMatchObject({ message: '问题不存在', status: 404 });
  });

  it('getTeamIssues 失败时用 error 字段文案', async () => {
    installFetch(() => ({ body: { error: '数据库不可用' }, ok: false, status: 500 }));
    await expect(getTeamIssues()).rejects.toMatchObject({ message: '数据库不可用', status: 500 });
  });

  it('syncTeamIssues 走 POST /api/team/issues/sync', async () => {
    installFetch(() => ({ body: { success: true, total: 2, teamCount: 1, upsertCount: 2, repos: 3, data: [] } }));
    const result = await syncTeamIssues();
    expect(result).toMatchObject({ success: true, total: 2, repos: 3 });
    expect(calls[0].url).toBe('/api/team/issues/sync');
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({});
  });
});

describe('问题管理设置接口', () => {
  it('getTeamSettings 返回 canEdit 与成员/仓库/责任田', async () => {
    installFetch(() => ({
      body: {
        success: true,
        canEdit: true,
        members: [{ code: '1', name: '张三', gitlab_username: 'zs' }],
        repos: [{ name: 'VT-issue', project: 'http://gitlab/vt/issue', description: '' }],
        responsibility: [],
      },
    }));
    const result = await getTeamSettings();
    expect(result.canEdit).toBe(true);
    expect(result.members).toHaveLength(1);
    expect(calls[0].url).toBe('/api/team/settings');
  });

  it('saveTeamSettings 走 PUT 并提交完整载荷', async () => {
    installFetch(() => ({ body: { success: true, canEdit: true, members: [], repos: [], responsibility: [] } }));
    const payload = {
      members: [{ code: '1', name: '张三', gitlab_username: '' }],
      repos: [{ name: 'VT-issue', project: 'http://gitlab/vt/issue', description: '' }],
      responsibility: [{ l1: 'VT', l2: '平台', owner: '张三', repo: 'http://gitlab/vt/issue', tags: ['集群升级'] }],
    };
    await saveTeamSettings(payload);
    expect(calls[0].url).toBe('/api/team/settings');
    expect(calls[0].init?.method).toBe('PUT');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual(payload);
  });

  it('saveTeamSettings 403 时透传后端文案', async () => {
    installFetch(() => ({ body: { error: '只有管理员可以修改人员和仓库配置' }, ok: false, status: 403 }));
    await expect(saveTeamSettings({ members: [], repos: [] })).rejects.toMatchObject({
      message: '只有管理员可以修改人员和仓库配置',
      status: 403,
    });
  });
});

describe('同步状态与仓库接口', () => {
  it('getIssueSyncConfig 取 data 字段，空响应回落空对象', async () => {
    installFetch(() => ({ body: { data: { last_sync_status: 'success', last_sync_count: 12 } } }));
    await expect(getIssueSyncConfig()).resolves.toEqual({ last_sync_status: 'success', last_sync_count: 12 });

    installFetch(() => ({ body: {} }));
    await expect(getIssueSyncConfig()).resolves.toEqual({});
  });

  it('getIssueGitlabConfig 返回 issue_repos 与 base_url', async () => {
    installFetch(() => ({ body: { base_url: 'http://gitlab', issue_repos: [{ name: 'VT-issue' }] } }));
    const result = await getIssueGitlabConfig();
    expect(result.base_url).toBe('http://gitlab');
    expect(result.issue_repos).toHaveLength(1);
    expect(calls[0].url).toBe('/api/gitlab/config');
  });

  it('getRepoIssues 带 project 查询参数与 x-gitlab-token 请求头', async () => {
    installFetch(() => ({ body: { data: [{ iid: 5, title: 't' }], total: 1 } }));
    const result = await getRepoIssues('http://gitlab/vt/issue', { token: 'tok' });
    expect(result.data).toHaveLength(1);
    expect(result.total).toBe(1);
    expect(calls[0].url).toContain('/api/gitlab/issues?project=');
    expect(calls[0].url).toContain(encodeURIComponent('http://gitlab/vt/issue'));
    expect(new Headers(calls[0].init?.headers).get('x-gitlab-token')).toBe('tok');
  });

  it('getRepoIssues 无 token 时不传 x-gitlab-token 头', async () => {
    installFetch(() => ({ body: { data: [], skipped: '需要Token认证' } }));
    const result = await getRepoIssues('http://gitlab/vt/issue');
    expect(result).toMatchObject({ data: [], skipped: '需要Token认证' });
    expect(new Headers(calls[0].init?.headers).get('x-gitlab-token')).toBeNull();
  });
});

describe('Token 解析与创建 Issue', () => {
  it('resolveIssueGitlabToken 按 hostname 取 secret，未找到/失败返回 null', async () => {
    installFetch(() => ({ body: { success: true, secret: 'abc' } }));
    await expect(resolveIssueGitlabToken('http://gitlab.example.com:8080/ns/proj')).resolves.toBe('abc');
    expect(calls[0].url).toBe('/api/credentials/resolve?host=gitlab.example.com');

    installFetch(() => ({ body: { success: false, error: 'NO_CREDENTIAL' }, ok: false, status: 404 }));
    await expect(resolveIssueGitlabToken('http://gitlab.example.com')).resolves.toBeNull();
  });

  it('resolveIssueGitlabToken 对非 URL 输入保留原字符串作为 host', async () => {
    installFetch(() => ({ body: {} }));
    await expect(resolveIssueGitlabToken('gitlab.example.com')).resolves.toBeNull();
    expect(calls[0].url).toBe('/api/credentials/resolve?host=gitlab.example.com');
  });

  it('createIssue 走 POST 并提交载荷；失败用 error 文案', async () => {
    installFetch(() => ({ body: { ok: true, status: 201, issue_url: 'http://gitlab/9' } }));
    const payload = {
      title: '标题',
      description: '描述',
      baseUrl: 'http://gitlab',
      project: 'http://gitlab/vt/issue',
      token: 't',
      labels: 'bug',
      sourceIssueUrl: 'http://gitlab/src/1',
      sourceIssueIid: 1,
      sourceRepoName: 'SRC',
    };
    await createIssue(payload);
    expect(calls[0].url).toBe('/api/issues/create');
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual(payload);

    installFetch(() => ({ body: { error: '目标 GitLab 仓库未关联当前产品' }, ok: false, status: 409 }));
    await expect(createIssue(payload)).rejects.toMatchObject({
      message: '目标 GitLab 仓库未关联当前产品',
      status: 409,
    });
  });
});

describe('提交 Issue 弹窗数据源', () => {
  it('fetchIssueEnvOptions 归一环境下拉项并跳过无 IP 记录', async () => {
    installFetch(() => ({
      body: {
        data: [
          { cluster_ip: '10.0.0.1', product: 'hci', display_name: '环境一' },
          { manage_ip: '10.0.0.2', product: '', env_name: '' },
          { cluster_ip: '', product: 'acg' },
        ],
      },
    }));
    const options = await fetchIssueEnvOptions();
    expect(options).toEqual([
      { value: '10.0.0.1', label: '10.0.0.1 (hci) · 环境一', product: 'hci' },
      { value: '10.0.0.2', label: '10.0.0.2', product: '' },
    ]);
    expect(calls[0].url).toBe('/api/envs');
  });

  it('fetchEnvSshInfo 归一字段，code 非 0 返回 null', async () => {
    installFetch(() => ({ body: { code: 0, sshUser: 'root', password: 'p', sshPort: 22345 } }));
    await expect(fetchEnvSshInfo('10.0.0.1')).resolves.toEqual({ user: 'root', password: 'p', port: 22345 });
    expect(calls[0].url).toBe('/api/upgrade/auth-info?clusterIp=10.0.0.1');

    installFetch(() => ({ body: { code: 1, message: '不存在' } }));
    await expect(fetchEnvSshInfo('10.0.0.1')).resolves.toBeNull();

    await expect(fetchEnvSshInfo('')).resolves.toBeNull();
  });

  it('fetchInspectionLogs 带分页/关键字参数并归一 data/total', async () => {
    installFetch(() => ({ body: { code: 0, data: [{ id: 1 }], total: 12 } }));
    const result = await fetchInspectionLogs({ env_ip: '10.0.0.1', log_type: 'alert', page: 2, limit: 10, keyword: 'k' });
    expect(result).toEqual({ data: [{ id: 1 }], total: 12 });
    expect(calls[0].url).toContain('/api/ops/inspections/latest-logs?');
    expect(calls[0].url).toContain('env_ip=10.0.0.1');
    expect(calls[0].url).toContain('log_type=alert');
    expect(calls[0].url).toContain('page=2');
    expect(calls[0].url).toContain('limit=10');
    expect(calls[0].url).toContain('keyword=k');
  });

  it('fetchInspectionLogs 失败后抛错误文案', async () => {
    installFetch(() => ({ body: { error: '查询失败' }, ok: false, status: 500 }));
    await expect(fetchInspectionLogs({ env_ip: '10.0.0.1', log_type: 'alert' })).rejects.toMatchObject({
      message: '查询失败',
      status: 500,
    });
  });

  it('renderIssueTemplate 返回 markdown，空结果判失败', async () => {
    installFetch(() => ({ body: { code: 0, markdown: '## 标题' } }));
    const payload = { template_type: 'hci_ulog', log_data: { id: 1, inspection_id: 2 }, env_ip: '10.0.0.1' };
    await expect(renderIssueTemplate(payload)).resolves.toBe('## 标题');
    expect(calls[0].url).toBe('/api/issues/render-template');
    expect(calls[0].init?.method).toBe('POST');

    installFetch(() => ({ body: { code: 0, markdown: '' } }));
    await expect(renderIssueTemplate(payload)).rejects.toThrow('模板渲染结果为空');
  });
});
