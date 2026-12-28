'use strict';

const request = require('supertest');
const express = require('express');
const http = require('http');

// 依赖 mock：GitLab 网络、平台数据库、凭据存储、当前登录人
jest.mock('../../Service/export_service/platform_db', () => ({
  getGitlabAuthorHostMap: jest.fn(),
  upsertGitlabIssues: jest.fn(),
  deleteGitlabIssuesByOtherRepoName: jest.fn(),
  deleteGitlabIssuesByOtherRepoProject: jest.fn(),
  getGitlabAuthorNameMap: jest.fn(),
  listGitlabIssues: jest.fn(),
  getGitlabIssueDescription: jest.fn(),
  getGitlabIssuesSyncConfig: jest.fn(),
  updateGitlabIssuesSyncConfig: jest.fn(),
}));
jest.mock('../../Service/export_service', () => ({
  gitlab: { makeRequest: jest.fn() },
}));
jest.mock('../../Service/dfx_platform/credential_store', () => ({
  init: jest.fn(),
  find: jest.fn(),
}));
jest.mock('../../Service/api_server/modules/auth', () => ({
  getCurrentUser: req => (req.headers['x-test-user'] ? { userid: req.headers['x-test-user'] } : null),
}));

const config = require('../../config');
const platformDb = require('../../Service/export_service/platform_db');
const externalService = require('../../Service/export_service');
const credentialStore = require('../../Service/dfx_platform/credential_store');
const issueSettingsStore = require('../../Service/dfx_platform/issue_settings_store');
const issues = require('../../Service/dfx_platform/issues');

function makeApp(productCode) {
  const router = express.Router();
  router.use((req, _res, next) => { req.productCode = productCode; next(); });
  issues.register(router);
  const application = express();
  application.use(express.json());
  application.use(router);
  return application;
}

describe('问题管理 · 设置校验', () => {
  test('normalizeIssueSettingsMembers 接受带 GitLab 用户名的人员并去空行', () => {
    const out = issues.normalizeIssueSettingsMembers([
      { code: '52253', name: '张三', gitlab_username: 'zhangsan' },
      { code: '59032', name: '李四' },
      { code: '', name: '' },
    ]);
    expect(out.error).toBeUndefined();
    expect(out.members).toEqual([
      { code: '52253', name: '张三', gitlab_username: 'zhangsan' },
      { code: '59032', name: '李四' },
    ]);
  });

  test('normalizeIssueSettingsMembers 拒绝非法输入', () => {
    expect(issues.normalizeIssueSettingsMembers([]).error).toBe('至少保留一名人员');
    expect(issues.normalizeIssueSettingsMembers([{ code: '52253' }]).error).toBe('人员的姓名和工号都必须填写');
    expect(issues.normalizeIssueSettingsMembers([{ code: 'a b', name: '张三' }]).error).toContain('工号格式不正确');
    expect(issues.normalizeIssueSettingsMembers([{ code: '1', name: '张三', gitlab_username: 'bad name' }]).error).toContain('GitLab 用户名格式不正确');
    expect(issues.normalizeIssueSettingsMembers([
      { code: '1', name: '张三' }, { code: '1', name: '李四' },
    ]).error).toBe('工号重复: 1');
  });

  test('normalizeIssueSettingsRepos 校验项目地址并保留改名锚点', () => {
    const out = issues.normalizeIssueSettingsRepos([
      { name: 'DFX', project: 'https://git.example.com/group/dfx/', description: ' 说明 ' },
      { name: 'SCP', project: 'https://git.example.com/group/scp', original_project: 'https://git.example.com/group/scp-old' },
    ]);
    expect(out.error).toBeUndefined();
    expect(out.repos[0]).toEqual({
      name: 'DFX', project: 'https://git.example.com/group/dfx', description: '说明',
      original_project: 'https://git.example.com/group/dfx',
    });
    expect(out.repos[1].original_project).toBe('https://git.example.com/group/scp-old');
    expect(issues.normalizeIssueSettingsRepos([]).error).toBe('至少保留一个仓库');
    expect(issues.normalizeIssueSettingsRepos([{ name: 'x' }]).error).toBe('仓库名称和项目地址都必须填写');
    expect(issues.normalizeIssueSettingsRepos([{ name: 'x', project: 'not-a-url' }]).error).toContain('项目地址不合法');
    expect(issues.normalizeIssueSettingsRepos([{ name: 'x', project: 'ftp://git.example.com/a/b' }]).error).toContain('项目地址必须是 http(s)');
    expect(issues.normalizeIssueSettingsRepos([{ name: 'x', project: 'https://git.example.com/onlyone' }]).error).toContain('项目地址需要包含命名空间和仓库名');
    expect(issues.normalizeIssueSettingsRepos([
      { name: 'a', project: 'https://git.example.com/g/r' },
      { name: 'b', project: 'https://git.example.com/g/r' },
    ]).error).toContain('项目地址重复');
  });

  test('normalizeIssueSettingsResponsibility 校验所有字段并支持改名映射', () => {
    const allowed = new Set(['https://git.example.com/g/new']);
    const rename = new Map([['https://git.example.com/g/old', 'https://git.example.com/g/new']]);
    const out = issues.normalizeIssueSettingsResponsibility([
      { l1: 'VT团队', l2: '平台', owner: '张三', repo: 'https://git.example.com/g/old', tags: ['Bug', 'bug', ' 性能 '] },
    ], allowed, rename);
    expect(out.error).toBeUndefined();
    expect(out.responsibility[0]).toEqual({
      l1: 'VT团队', l2: '平台', owner: '张三', repo: 'https://git.example.com/g/new', tags: ['Bug', '性能'],
    });
    expect(issues.normalizeIssueSettingsResponsibility([]).error).toBe('至少保留一个责任田');
    expect(issues.normalizeIssueSettingsResponsibility([{ l1: 'A' }]).error).toBe('责任田的一级、二级团队都必须填写');
    expect(issues.normalizeIssueSettingsResponsibility([
      { l1: 'A', l2: 'B', repo: 'https://git.example.com/g/unknown' },
    ], allowed, rename).error).toContain('责任田仓库不在仓库列表中');
    expect(issues.normalizeIssueSettingsResponsibility([
      { l1: 'A', l2: 'B' }, { l1: 'A', l2: 'B' },
    ], allowed, rename).error).toBe('责任田重复: A/B');
    expect(issues.normalizeIssueSettingsResponsibility([{ l1: 'A', l2: 'B', tags: ['x'.repeat(33)] }]).error).toContain('责任田标签过长');
  });

  test('validateIssueRepoProjects：issue 列表页地址 404、父项目存在时给出正确地址', async () => {
    credentialStore.find.mockResolvedValue({ secret: 'tok' });
    const requests = [];
    const server = http.createServer((req, res) => {
      requests.push(req.url);
      // 原路径 /group/repo/issues 404，父路径 /group/repo 200
      res.writeHead(req.url === '/api/v4/projects/group%2Frepo' ? 200 : 404);
      res.end('{}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const base = `http://127.0.0.1:${port}`;
      const err = await issues.validateIssueRepoProjects([{ name: 'DFX', project: `${base}/group/repo/issues` }], '52253');
      expect(err).toBe(`仓库「DFX」地址疑似 issue 列表页：${base}/group/repo/issues；请改为 ${base}/group/repo`);
      expect(requests).toContain('/api/v4/projects/group%2Frepo%2Fissues');
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  test('validateIssueRepoProjects：仓库名本身叫 issues 且原路径存在则放行；没有凭据时 fail-open', async () => {
    credentialStore.find.mockResolvedValue({ secret: 'tok' });
    const server = http.createServer((req, res) => {
      res.writeHead(req.url === '/api/v4/projects/team%2Fissues' ? 200 : 404);
      res.end('{}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const base = `http://127.0.0.1:${port}`;
      const err = await issues.validateIssueRepoProjects([{ name: 'issues', project: `${base}/team/issues` }], '52253');
      expect(err).toBeNull();
      // 普通仓库地址（不以 /issues 结尾）不触发探测
      const normal = await issues.validateIssueRepoProjects([{ name: 'DFX', project: `${base}/team/dfx` }], '52253');
      expect(normal).toBeNull();
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
    credentialStore.find.mockResolvedValue(null);
    expect(await issues.validateIssueRepoProjects([{ name: 'DFX', project: 'http://127.0.0.1:1/group/repo/issues' }], '52253')).toBeNull();
  });
});

describe('问题管理 · GitLab 同步', () => {
  const repo = { name: 'DFX', project: 'https://git.example.com/group/dfx' };

  beforeEach(() => {
    jest.clearAllMocks();
    issues._setExternalServiceForTest(externalService);
    issues._resetCacheForTest();
    config.loadGitlabConfig = () => ({ gitlab: { base_url: 'https://git.example.com' }, issue_repos: [repo], issue_sync: {} });
    config.loadTeamConfig = () => ({ team: [{ code: '52253', name: '张三', gitlab_username: '52253' }], settings_admins: ['52253'], responsibility: [] });
    config.loadTeamMembersConfig = () => ({ team_members: ['张三', '52253'] });
    platformDb.getGitlabAuthorHostMap.mockResolvedValue(new Map());
    platformDb.upsertGitlabIssues.mockImplementation(async list => list.length);
    platformDb.deleteGitlabIssuesByOtherRepoName.mockResolvedValue(0);
    platformDb.deleteGitlabIssuesByOtherRepoProject.mockResolvedValue(0);
    credentialStore.find.mockResolvedValue({ secret: 'tok' });
    externalService.gitlab.makeRequest.mockResolvedValue({ statusCode: 200, data: [] });
  });

  test('_syncAllReposToDb 拉取、去重、按团队过滤并清理改名遗留', async () => {
    externalService.gitlab.makeRequest.mockImplementation(async (url) => {
      const page = Number(new URL(url).searchParams.get('page') || '1');
      if (page !== 1) return { statusCode: 200, data: [] };
      return {
        statusCode: 200,
        data: [
          { iid: 1, title: '团队成员的 issue', description: '', state: 'opened', author: { username: '52253', name: '张三' }, created_at: '2026-12-01T00:00:00Z', web_url: 'https://git.example.com/group/dfx/-/issues/1', labels: ['bug'] },
          { iid: 2, title: '外部人员', description: '', state: 'opened', author: { username: 'other', name: '路人' }, created_at: '2026-12-02T00:00:00Z', web_url: 'https://git.example.com/group/dfx/-/issues/2', labels: [] },
        ],
      };
    });

    const result = await issues._syncAllReposToDb({}, '52253');
    expect(result).toEqual({ total: 2, teamCount: 1, upsertCount: 2, repos: 1 });
    expect(externalService.gitlab.makeRequest).toHaveBeenCalledWith(
      expect.stringContaining('/api/v4/projects/group%2Fdfx/issues?per_page=100'),
      expect.objectContaining({ headers: { 'Private-Token': 'tok' } }),
    );
    const upserted = platformDb.upsertGitlabIssues.mock.calls[0][0];
    expect(upserted[0]).toMatchObject({ iid: 1, author: '52253', author_name: '张三', repo_name: 'DFX', repo_project: repo.project });
    expect(platformDb.deleteGitlabIssuesByOtherRepoName).toHaveBeenCalledWith(repo.project, 'DFX');
    expect(platformDb.deleteGitlabIssuesByOtherRepoProject).toHaveBeenCalledWith('DFX', repo.project);
  });

  test('_syncAllReposToDb 仓库 401 时跳过该仓库不报错', async () => {
    externalService.gitlab.makeRequest.mockResolvedValue({ statusCode: 401, data: { message: '401 Unauthorized' } });
    const result = await issues._syncAllReposToDb({}, null);
    expect(result.total).toBe(0);
    expect(platformDb.upsertGitlabIssues).toHaveBeenCalledWith([]);
  });
});

describe('问题管理 · 路由', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    issues._setExternalServiceForTest(externalService);
    issues._resetCacheForTest();
    config.loadTeamMembersConfig = () => ({ team_members: [] });
    config.loadSettingsAdmins = () => ['52253'];
    config.applyIssueSettingsOverrides = jest.fn();
    platformDb.getGitlabAuthorNameMap.mockResolvedValue(new Map());
  });

  test('问题管理接口仅 HCI&SCP 可用，其它产品 400', async () => {
    const acgResp = await request(makeApp('acg')).get('/api/team/issues');
    expect(acgResp.status).toBe(400);
    expect(acgResp.body.error).toBe('问题管理仅支持 HCI&SCP 产品');
    const hostedGet = await request(makeApp('hosted_cloud')).get('/api/team/issues');
    expect(hostedGet.status).toBe(400);
    const hostedPost = await request(makeApp('hosted_cloud')).post('/api/team/issues/sync').send({});
    expect(hostedPost.status).toBe(400);
    const skeGet = await request(makeApp('ske')).get('/api/team/issues');
    expect(skeGet.status).toBe(400);
    expect(skeGet.body.error).toBe('问题管理仅支持 HCI&SCP 产品');
  });

  test('GET /api/team/issues 成员为空时返回提示', async () => {
    const res = await request(makeApp('hci')).get('/api/team/issues');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [], source: 'db-empty', warning: '团队成员名单为空，请先在 config/team.yaml 配置' });
  });

  test('GET /api/team/issues 优先读数据库并返回 source=db', async () => {
    config.loadTeamMembersConfig = () => ({ team_members: ['张三'] });
    platformDb.listGitlabIssues.mockResolvedValue([{ iid: 1, title: 'x' }]);
    const res = await request(makeApp('hci')).get('/api/team/issues');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('db');
    expect(res.body.count).toBe(1);
    expect(platformDb.listGitlabIssues).toHaveBeenCalledWith({ teamMembers: new Set(['张三']) });
  });

  test('GET /api/team/issues?lean=1 不查 description；不带参数保持完整字段', async () => {
    config.loadTeamMembersConfig = () => ({ team_members: ['张三'] });
    platformDb.listGitlabIssues.mockResolvedValue([{ iid: 1, title: 'x', description: '' }]);

    const lean = await request(makeApp('hci')).get('/api/team/issues').query({ lean: '1' });
    expect(lean.status).toBe(200);
    expect(platformDb.listGitlabIssues).toHaveBeenLastCalledWith({
      teamMembers: new Set(['张三']),
      includeDescription: false,
    });

    const full = await request(makeApp('hci')).get('/api/team/issues');
    expect(full.status).toBe(200);
    expect(platformDb.listGitlabIssues).toHaveBeenLastCalledWith({ teamMembers: new Set(['张三']) });
  });

  test('GET /api/team/issues/detail 返回描述；参数缺失 400、不存在 404', async () => {
    platformDb.getGitlabIssueDescription.mockResolvedValue('## 复现步骤');
    const ok = await request(makeApp('hci')).get('/api/team/issues/detail').query({ repo_name: 'DFX-issue', iid: 12 });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ success: true, description: '## 复现步骤' });
    expect(platformDb.getGitlabIssueDescription).toHaveBeenCalledWith('DFX-issue', 12);

    const missing = await request(makeApp('hci')).get('/api/team/issues/detail').query({ repo_name: 'DFX-issue' });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe('缺少 repo_name 或 iid 参数');

    platformDb.getGitlabIssueDescription.mockResolvedValue(null);
    const notFound = await request(makeApp('hci')).get('/api/team/issues/detail').query({ repo_name: 'DFX-issue', iid: 99 });
    expect(notFound.status).toBe(404);
    expect(notFound.body.error).toBe('问题不存在');

    const wrongProduct = await request(makeApp('acg')).get('/api/team/issues/detail').query({ repo_name: 'DFX-issue', iid: 12 });
    expect(wrongProduct.status).toBe(400);
    expect(wrongProduct.body.error).toBe('问题管理仅支持 HCI&SCP 产品');
  });

  test('POST /api/team/issues/sync 回写的列表不带 description', async () => {
    config.loadTeamMembersConfig = () => ({ team_members: ['张三'] });
    config.loadGitlabConfig = () => ({ gitlab: { base_url: 'https://git.example.com' }, issue_repos: [], issue_sync: {} });
    credentialStore.find.mockResolvedValue(null);
    platformDb.listGitlabIssues.mockResolvedValue([{ iid: 1, title: 'x' }]);
    platformDb.updateGitlabIssuesSyncConfig.mockResolvedValue();
    const res = await request(makeApp('hci')).post('/api/team/issues/sync').send({});
    expect(res.status).toBe(200);
    expect(platformDb.listGitlabIssues).toHaveBeenLastCalledWith({
      teamMembers: new Set(['张三']),
      includeDescription: false,
    });
  });

  test('GET /api/team/settings 返回人员、仓库、责任田与 canEdit', async () => {
    config.loadTeamConfig = () => ({
      team: [{ code: '52253', name: '张三' }],
      responsibility: [{ l1: 'VT团队', l2: '平台', owner: '张三', repo: '', tags: ['bug'] }, { l1: '', l2: '' }],
    });
    config.loadGitlabConfig = () => ({
      gitlab: { base_url: 'https://git.example.com' },
      issue_repos: [{ name: 'DFX', project: 'https://git.example.com/group/dfx', description: '说明', token: 'secret' }],
    });
    platformDb.getGitlabAuthorNameMap.mockResolvedValue(new Map([['张三52253', { author: '52253', author_name: '张三' }]]));
    const res = await request(makeApp('hci')).get('/api/team/settings').set('x-test-user', '52253');
    expect(res.status).toBe(200);
    expect(res.body.canEdit).toBe(true);
    expect(res.body.members).toEqual([{ code: '52253', name: '张三', gitlab_username: '52253' }]);
    expect(res.body.repos).toEqual([{ name: 'DFX', project: 'https://git.example.com/group/dfx', description: '说明' }]);
    expect(res.body.responsibility).toEqual([{ l1: 'VT团队', l2: '平台', owner: '张三', repo: '', tags: ['bug'] }]);

    // 不在 settings_admins 名单内的登录用户同样可编辑
    const other = await request(makeApp('hci')).get('/api/team/settings').set('x-test-user', '99999');
    expect(other.status).toBe(200);
    expect(other.body.canEdit).toBe(true);
  });

  test('PUT /api/team/settings 不限管理员，任意登录用户可保存并回写覆盖配置', async () => {
    const saved = {
      members: [{ code: '52253', name: '张三', gitlab_username: '52253' }],
      repos: [{ name: 'DFX', project: 'https://git.example.com/group/dfx', description: '', original_project: 'https://git.example.com/group/dfx' }],
      responsibility: [{ l1: 'A', l2: 'B', owner: '张三', repo: '', tags: [] }],
    };
    const spy = jest.spyOn(issueSettingsStore, 'setMany').mockResolvedValue(saved);
    try {
      const ok = await request(makeApp('hci')).put('/api/team/settings')
        .set('x-test-user', '99999')
        .send({
          members: [{ code: '52253', name: '张三', gitlab_username: '52253' }],
          repos: [{ name: 'DFX', project: 'https://git.example.com/group/dfx' }],
          responsibility: [{ l1: 'A', l2: 'B', owner: '张三', repo: '', tags: [] }],
        });
      expect(ok.status).toBe(200);
      expect(ok.body.success).toBe(true);
      expect(ok.body.repos[0]).toEqual({ name: 'DFX', project: 'https://git.example.com/group/dfx', description: '' });
      expect(spy).toHaveBeenCalled();
      expect(config.applyIssueSettingsOverrides).toHaveBeenCalledWith(saved);
    } finally {
      spy.mockRestore();
    }
  });

  test('GET /api/gitlab/issues 读取仓库 issue 并按带协议地址查凭据表，取不到再退回主机名', async () => {
    config.loadGitlabConfig = () => ({ gitlab: { base_url: 'http://mq.code.sangfor.org' }, issue_repos: [] });
    externalService.gitlab.makeRequest.mockResolvedValue({ statusCode: 200, data: [
      { iid: 7, title: '存储告警', state: 'opened', author: { username: 'zhang', name: '张三' }, created_at: '2026-12-01T00:00:00Z', web_url: 'http://mq.code.sangfor.org/15346/VN-issues/-/issues/7', labels: ['bug'] },
    ] });
    credentialStore.find.mockImplementation(async (host) => (host === 'http://mq.code.sangfor.org' ? { secret: 'http-tok' } : null));

    const first = await request(makeApp('hci')).get('/api/gitlab/issues').query({ project: 'http://mq.code.sangfor.org/15346/VN-issues' });
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual([{
      iid: 7, title: '存储告警', state: 'opened', author: 'zhang', author_name: '张三',
      created_at: '2026-12-01T00:00:00Z', web_url: 'http://mq.code.sangfor.org/15346/VN-issues/-/issues/7', labels: ['bug'],
    }]);
    expect(externalService.gitlab.makeRequest.mock.calls[0][1].headers['Private-Token']).toBe('http-tok');

    credentialStore.find.mockClear();
    credentialStore.find.mockImplementation(async (host) => (host === 'git.example.com' ? { secret: 'host-tok' } : null));
    const second = await request(makeApp('hci')).get('/api/gitlab/issues').query({ project: 'https://git.example.com/group/dfx' });
    expect(second.status).toBe(200);
    expect(credentialStore.find.mock.calls.map(call => call[0])).toEqual(['https://git.example.com', 'git.example.com']);
    expect(externalService.gitlab.makeRequest.mock.calls[1][1].headers['Private-Token']).toBe('host-tok');
  });

  test('GET/POST /api/issues/sync-config 读写同步配置', async () => {
    platformDb.getGitlabIssuesSyncConfig.mockResolvedValue({ intervalMinutes: 60 });
    platformDb.updateGitlabIssuesSyncConfig.mockResolvedValue();
    const application = makeApp('hci');
    const getRes = await request(application).get('/api/issues/sync-config');
    expect(getRes.status).toBe(200);
    expect(getRes.body).toEqual({ data: { intervalMinutes: 60 } });
    const bad = await request(application).post('/api/issues/sync-config').send({ intervalMinutes: '60' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('intervalMinutes 必须是数字');
    const ok = await request(application).post('/api/issues/sync-config').send({ intervalMinutes: 60 });
    expect(ok.status).toBe(200);
    expect(platformDb.updateGitlabIssuesSyncConfig).toHaveBeenCalledWith({ intervalMinutes: 60 });
  });
});
