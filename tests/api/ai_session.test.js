/**
 * AI 会话模块测试 —— 复用 shenma cloud proxy 的代理层
 */
const express = require('express');
const request = require('supertest');

// mock shenma 绑定模块（token/运行时/请求都由它提供）
jest.mock('../../Service/dfx_platform/shenma', () => ({
  getValidToken: jest.fn(),
  getRuntimes: jest.fn(),
  shenmaRequest: jest.fn()
}));

jest.mock('../../Service/dfx_platform/workspace_agent', () => ({
  getMyRuntime: jest.fn(),
  listReadyRuntimes: jest.fn(),
  listMyRuntimeRows: jest.fn(),
  getBuiltinTemplate: jest.fn().mockResolvedValue({ id: 6, name: 'dfx_env_ops' }),
  init: jest.fn()
}));

const shenma = require('../../Service/dfx_platform/shenma');
const workspaceAgent = require('../../Service/dfx_platform/workspace_agent');
const aiSession = require('../../Service/dfx_platform/ai_session');

function buildApp(dbPool = { query: jest.fn() }) {
  const app = express();
  app.use(express.json());
  app.use(aiSession.init(dbPool));
  return app;
}

const USER_COOKIE = "idtrust_user_test_sso=" + encodeURIComponent(encodeURIComponent(
  JSON.stringify({ username: '59032', userid: '59032', name: '59032', user_name: 'test' })
));

describe('ai_session 模块', () => {
  afterEach(() => jest.clearAllMocks());

  // 工作区绑定：默认用预置模板（id=6）
  const READY_RUNTIME = {
    employee_id: '59032', workspace_agent_id: 6, cloud_ip: '198.51.100.12',
    daemon_id: 'daemon-1', device_id: 'dev-1', workspace_id: 'ws-1',
    workspace_name: 'dfx_env_ops', workspace_path: '/data/ops', init_status: 'ok',
  };
  const TOKEN = { token: '<REDACTED>', baseUrl: 'https://s' };

  it('无 token 时 GET /api/ai/sessions 返回 412', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(null);
    const res = await request(buildApp()).get('/api/ai/sessions').set('Cookie', USER_COOKIE);
    expect(res.status).toBe(412);
    expect(res.body).toHaveProperty('error');
  });

  it('已绑定时转发列会话', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    shenma.shenmaRequest.mockResolvedValue({ status: 200, json: { conversations: [{ id: 'c1' }] } });
    const res = await request(buildApp()).get('/api/ai/sessions').set('Cookie', USER_COOKIE);
    expect(res.status).toBe(200);
    expect(res.body.conversations[0].id).toBe('c1');
    // 转发的路径包含设备 proxy 前缀 + daemon_id
    const calledPath = shenma.shenmaRequest.mock.calls[0][0];
    expect(calledPath).toContain('/cloud-api/cloud/device/daemon-1/proxy/api/v1/conversations');
  });

  describe('读消息的分页透传', () => {
    const mockMessages = (body = []) => {
      workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
      shenma.getValidToken.mockResolvedValue(TOKEN);
      shenma.shenmaRequest.mockResolvedValue({ status: 200, json: body });
    };

    it('不带参数时与以前一致：路径上没有任何 query', async () => {
      mockMessages([]);
      await request(buildApp()).get('/api/ai/sessions/c1/messages').set('Cookie', USER_COOKIE);
      const p = shenma.shenmaRequest.mock.calls[0][0];
      expect(p).toContain('/api/v1/conversations/c1/messages');
      expect(p).not.toContain('?');
    });

    it('limit 透传到设备侧', async () => {
      mockMessages([]);
      await request(buildApp()).get('/api/ai/sessions/c1/messages?limit=50').set('Cookie', USER_COOKIE);
      expect(shenma.shenmaRequest.mock.calls[0][0]).toContain('messages?limit=50');
    });

    it('before 透传到设备侧（加载更早用的游标）', async () => {
      mockMessages([]);
      await request(buildApp()).get('/api/ai/sessions/c1/messages?limit=50&before=msg-abc').set('Cookie', USER_COOKIE);
      const p = shenma.shenmaRequest.mock.calls[0][0];
      expect(p).toContain('limit=50');
      expect(p).toContain('before=msg-abc');
    });

    it('limit 非法（负数/非数字/0）不拼进路径', async () => {
      for (const bad of ['-5', 'abc', '0']) {
        jest.clearAllMocks();
        mockMessages([]);
        await request(buildApp()).get(`/api/ai/sessions/c1/messages?limit=${bad}`).set('Cookie', USER_COOKIE);
        expect(shenma.shenmaRequest.mock.calls[0][0]).not.toContain('limit');
      }
    });

    it('limit 上限截到 500，防止一次拉全量拖垮设备', async () => {
      mockMessages([]);
      await request(buildApp()).get('/api/ai/sessions/c1/messages?limit=99999').set('Cookie', USER_COOKIE);
      expect(shenma.shenmaRequest.mock.calls[0][0]).toContain('limit=500');
    });

    it('设备侧返回分页结果原样透传给前端', async () => {
      mockMessages([{ info: { id: 'm1' }, parts: [{ type: 'text', text: 'hi' }] }]);
      const res = await request(buildApp()).get('/api/ai/sessions/c1/messages?limit=1').set('Cookie', USER_COOKIE);
      expect(res.status).toBe(200);
      expect(res.body[0].info.id).toBe('m1');
    });
  });

  it('GET /api/ai/sessions/codex-status 探活正常 → alive', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    shenma.shenmaRequest.mockResolvedValue({
      status: 503,
      json: { error: { code: 'UNAVAILABLE', message: 'thread not loaded: 00000000-0000-0000-0000-000000000000' } },
    });

    const res = await request(buildApp()).get('/api/ai/sessions/codex-status').set('Cookie', USER_COOKIE);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ alive: true, recovering: false });
    // 探针查的是不存在的 thread，不是 /api/v1/agents
    expect(shenma.shenmaRequest.mock.calls[0][0])
      .toContain('/api/v1/conversations/00000000-0000-0000-0000-000000000000');
  });

  it('GET /api/ai/sessions/codex-status 探活发现断开 → recovering', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    shenma.shenmaRequest.mockResolvedValue({
      status: 503,
      text: '{"error":"codex: connection closed"}',
    });

    const res = await request(buildApp()).get('/api/ai/sessions/codex-status').set('Cookie', USER_COOKIE);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ alive: false, recovering: true });
  });

  // 发消息前先探会话忙闲（GET 会话详情），据此决定要不要投递。
  function mockDevice({ state = 'stopped', probeStatus = 200 } = {}) {
    shenma.shenmaRequest.mockImplementation(async (url) => {
      if (/\/conversations\/[^/]+$/.test(url)) {
        return probeStatus === 200
          ? { status: 200, json: { id: 'c1', state } }
          : { status: probeStatus, text: 'unavailable' };
      }
      return { status: 200, json: { accepted: true } };
    });
  }

  it('POST /api/ai/sessions/:cid/prompt 空闲时转发到 prompt/async', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    mockDevice({ state: 'stopped' });
    const res = await request(buildApp())
      .post('/api/ai/sessions/c1/prompt')
      .set('Cookie', USER_COOKIE)
      .send({ parts: [{ type: 'text', text: 'hi' }] });
    expect(res.status).toBe(200);
    expect(res.body.accepted).toBe(true);
    const calledPath = shenma.shenmaRequest.mock.calls
      .map(c => c[0]).find(p => p.includes('prompt/async'));
    expect(calledPath).toContain('/conversations/c1/prompt/async');
  });

  // 设备对运行中的会话照样回 200 accepted，但会打断当前 turn。
  // 平台必须先探到 busy 并拒发，否则页面以为发出去了，执行机上那一轮没了。
  it('POST prompt：会话仍在跑 → 409 THREAD_BUSY，且不投递', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    mockDevice({ state: 'active' });
    const res = await request(buildApp())
      .post('/api/ai/sessions/c1/prompt')
      .set('Cookie', USER_COOKIE)
      .send({ parts: [{ type: 'text', text: 'hi' }] });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('THREAD_BUSY');
    expect(shenma.shenmaRequest.mock.calls.some(c => String(c[0]).includes('prompt/async'))).toBe(false);
  });

  it('POST prompt：探不到忙闲时照常投递（不能因为探测失败就永远发不出）', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    mockDevice({ probeStatus: 503 });
    const res = await request(buildApp())
      .post('/api/ai/sessions/c1/prompt')
      .set('Cookie', USER_COOKIE)
      .send({ parts: [{ type: 'text', text: 'hi' }] });
    expect(res.status).toBe(200);
    expect(shenma.shenmaRequest.mock.calls.some(c => String(c[0]).includes('prompt/async'))).toBe(true);
  });

  it('conversationBusy：state=active 判忙，stopped 判闲', async () => {
    shenma.shenmaRequest.mockResolvedValue({ status: 200, json: { state: 'active' } });
    expect((await aiSession.conversationBusy('d1', 'c1', {})).busy).toBe(true);
    shenma.shenmaRequest.mockResolvedValue({ status: 200, json: { state: 'stopped' } });
    expect((await aiSession.conversationBusy('d1', 'c1', {})).busy).toBe(false);
  });

  it('conversationBusy：HTTP 非 200 → ok=false（探不到不等于空闲）', async () => {
    shenma.shenmaRequest.mockResolvedValue({ status: 500, text: 'boom' });
    const r = await aiSession.conversationBusy('d1', 'c1', {});
    expect(r.ok).toBe(false);
    expect(r.busy).toBe(null);
  });

  it('DELETE /api/ai/sessions/:cid 转发 DELETE 到设备并返回 deleted', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    shenma.shenmaRequest.mockResolvedValue({ status: 200, json: { ok: true, data: { deleted: true, id: 'c1' } } });
    const res = await request(buildApp()).delete('/api/ai/sessions/c1').set('Cookie', USER_COOKIE);
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(true);
    const [calledPath, opts] = shenma.shenmaRequest.mock.calls[0];
    expect(calledPath).toContain('/conversations/c1');
    expect(opts.method).toBe('DELETE');
  });

  it('DELETE 已不存在的会话按已删除处理（设备回 thread not found）', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    shenma.shenmaRequest.mockResolvedValue({
      status: 503, json: { ok: false, error: { code: 'UNAVAILABLE', message: 'codex: thread not found: c9' } }
    });
    const res = await request(buildApp()).delete('/api/ai/sessions/c9').set('Cookie', USER_COOKIE);
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(true);
    expect(res.body.already_gone).toBe(true);
  });

  it('DELETE 被长会话把桥读挂 → 503，不能误报已删除', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    shenma.shenmaRequest.mockImplementation((url) => {
      if (String(url).includes('00000000-0000-0000-0000-000000000000')) {
        return Promise.resolve({ status: 503, text: '{"error":"codex: connection closed"}' });
      }
      return Promise.resolve({
        status: 503,
        text: 'agent backend DELETE /api/v1/conversations/c9: HTTP 404: '
          + '{"code":"NOT_FOUND","message":"conversation not found: c9"}',
      });
    });

    const res = await request(buildApp()).delete('/api/ai/sessions/c9').set('Cookie', USER_COOKIE);

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('CODEX_BRIDGE_DOWN');
  });

  it('DELETE 回 thread not found 但列表里还有 → 409，不能谎报已删除', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    shenma.shenmaRequest.mockImplementation((url) => {
      const u = String(url);
      if (u.includes('00000000-0000-0000-0000-000000000000')) {
        return Promise.resolve({
          status: 503,
          text: '{"error":{"code":"UNAVAILABLE","message":"thread not loaded: x"}}',
        });
      }
      if (u.endsWith('/api/v1/conversations')) {
        return Promise.resolve({ status: 200, json: [{ id: 'c9' }, { id: 'other' }] });
      }
      return Promise.resolve({
        status: 503,
        text: '{"code":"UNAVAILABLE","message":"codex: thread not found: c9"}',
      });
    });

    const res = await request(buildApp()).delete('/api/ai/sessions/c9').set('Cookie', USER_COOKIE);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SESSION_NOT_REMOVED');
  });

  it('DELETE 报 no rollout found → 503 且把原因返回给前端', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    shenma.shenmaRequest.mockResolvedValue({
      status: 503,
      json: { error: { message: 'UNAVAILABLE: rpc error -32600: no rollout found for thread id c9' } },
    });

    const res = await request(buildApp()).delete('/api/ai/sessions/c9').set('Cookie', USER_COOKIE);

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('DELETE_FAILED');
    expect(res.body.error).toContain('no rollout found');
    expect(res.body.error).toContain('仍在运行');
  });

  it('DELETE 回 thread not found 且列表已无该会话 → 按已删除处理', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    shenma.shenmaRequest.mockImplementation((url) => {
      const u = String(url);
      if (u.includes('00000000-0000-0000-0000-000000000000')) {
        return Promise.resolve({
          status: 503,
          text: '{"error":{"code":"UNAVAILABLE","message":"thread not loaded: x"}}',
        });
      }
      if (u.endsWith('/api/v1/conversations')) {
        return Promise.resolve({ status: 200, json: [{ id: 'other' }] });
      }
      return Promise.resolve({
        status: 503,
        text: '{"code":"UNAVAILABLE","message":"codex: thread not found: c9"}',
      });
    });

    const res = await request(buildApp()).delete('/api/ai/sessions/c9').set('Cookie', USER_COOKIE);

    expect(res.status).toBe(200);
    expect(res.body.already_gone).toBe(true);
  });

  it('DELETE 无绑定时返回 412，不会真的去删', async () => {
    shenma.getValidToken.mockResolvedValue(null);
    const res = await request(buildApp()).delete('/api/ai/sessions/c1').set('Cookie', USER_COOKIE);
    expect(res.status).toBe(412);
    expect(shenma.shenmaRequest).not.toHaveBeenCalled();
  });

  it('GET /api/ai/sessions/runtime 返回我的绑定 + 跳转链接，且不含 token', async () => {
    workspaceAgent.listMyRuntimeRows.mockResolvedValue([
      { workspace_agent_id: 6, name: 'dfx_env_ops', cloud_ip: '198.51.100.12', daemon_id: 'daemon-1',
        device_id: 'dev-1', workspace_id: 'ws-1', workspace_path: '/data/ops',
        init_status: 'ok', init_error: null, last_init_at: null, shenma_token: '<REDACTED>' }
    ]);
    const res = await request(buildApp()).get('/api/ai/sessions/runtime').set('Cookie', USER_COOKIE);
    expect(res.status).toBe(200);
    expect(res.body.runtimes[0].device_id).toBe('dev-1');
    expect(res.body.runtimes[0].workspace_agent_id).toBe(6);
    expect(res.body.runtimes[0].session_url).toContain('/workflow-web/');
    expect(res.body.runtimes[0].session_url).toContain('source=');
    // 脱敏：不得泄漏 token
    expect(res.body.runtimes[0].shenma_token).toBeUndefined();
  });

  // ---- 按工作区切换（CSC-Codex 会话语义） ----

  it('GET /api/ai/sessions/workspaces 只返回已就绪的工作区', async () => {
    workspaceAgent.listReadyRuntimes.mockResolvedValue([
      { workspace_agent_id: 6, name: 'dfx_env_ops', cloud_ip: '198.51.100.12', daemon_id: 'daemon-1',
        workspace_id: 'ws-1', workspace_path: '/data/ops', is_builtin: true, skills: ['env-ops'] },
    ]);
    const res = await request(buildApp()).get('/api/ai/sessions/workspaces').set('Cookie', USER_COOKIE);
    expect(res.status).toBe(200);
    expect(res.body.workspaces).toHaveLength(1);
    expect(res.body.workspaces[0].name).toBe('dfx_env_ops');
    expect(res.body.workspaces[0].workspace_agent_id).toBe(6);
    // 工号用 userid
    expect(workspaceAgent.listReadyRuntimes).toHaveBeenCalledWith('59032');
  });

  it('指定 workspace_agent_id 后，转发用的是该工作区的 daemon 与目录', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue({
      employee_id: '59032', workspace_agent_id: 6, cloud_ip: '198.51.100.162',
      daemon_id: 'daemon-ws6', device_id: 'dev-6', workspace_id: 'ws-6',
      workspace_name: 'dfx_env_ops', workspace_path: '/data/ops6', init_status: 'ok',
    });
    // token 不再带 daemon；路由用的 daemon 只能来自工作区绑定
    shenma.getValidToken.mockResolvedValue(TOKEN);
    shenma.shenmaRequest.mockResolvedValue({ status: 200, json: { conversations: [] } });

    const res = await request(buildApp())
      .get('/api/ai/sessions?workspace_agent_id=6')
      .set('Cookie', USER_COOKIE);
    expect(res.status).toBe(200);
    const calledPath = shenma.shenmaRequest.mock.calls[0][0];
    expect(calledPath).toContain('/device/daemon-ws6/proxy');
    expect(calledPath).not.toContain('daemon-default');
  });

  it('新建会话时目录取自选中的工作区', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue({
      workspace_agent_id: 6, daemon_id: 'daemon-ws6', device_id: 'd6',
      workspace_id: 'ws-6', workspace_path: '/data/ops6', init_status: 'ok',
    });
    shenma.getValidToken.mockResolvedValue(TOKEN);
    shenma.shenmaRequest.mockResolvedValue({ status: 200, json: { id: 'c-new' } });

    const res = await request(buildApp())
      .post('/api/ai/sessions?workspace_agent_id=6')
      .set('Cookie', USER_COOKIE)
      .send({ agent: 'Default' });
    expect(res.status).toBe(200);
    const body = shenma.shenmaRequest.mock.calls[0][1].body;
    expect(body.directory).toBe('/data/ops6');
  });

  // 巡检下发带 task_id：会话建成就挂到那条巡检记录上，列表才有会话链接
  describe('建会话带 task_id', () => {
    const withTask = (pool) => {
      workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
      shenma.getValidToken.mockResolvedValue(TOKEN);
      shenma.shenmaRequest.mockResolvedValue({ status: 200, json: { id: 'c-abc' } });
      return buildApp(pool);
    };

    it('回写会话 id、daemon 与工号，且 task_id 不转发给设备', async () => {
      const query = jest.fn().mockResolvedValue([{ affectedRows: 1 }]);
      const res = await request(withTask({ query }))
        .post('/api/ai/sessions').set('Cookie', USER_COOKIE)
        .send({ task_id: 'task_20261103_0001' });

      expect(res.status).toBe(200);
      expect(shenma.shenmaRequest.mock.calls[0][1].body.task_id).toBeUndefined();
      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain('UPDATE testclaw_results_new');
      expect(sql).toContain('codex_thread_id = COALESCE(codex_thread_id, ?)');
      expect(sql).toContain('codex_daemon_id = ?');
      expect(sql).toContain('codex_employee_id = ?');
      expect(params).toEqual(['c-abc', 'daemon-1', '59032', 'task_20261103_0001']);
    });

    it('带产品时回写会话信息并限定产品范围', async () => {
      workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
      shenma.getValidToken.mockResolvedValue(TOKEN);
      shenma.shenmaRequest.mockResolvedValue({ status: 200, json: { id: 'c-prod' } });
      const calls = [];
      const query = jest.fn().mockImplementation(async (sql, params) => {
        calls.push([sql, params]);
        if (sql.startsWith('SELECT 1 FROM testclaw_results_new')) return [[{ 1: 1 }]];
        if (sql.startsWith('INSERT INTO ops_ai_session_product')) return [{}];
        if (sql.startsWith('SELECT product_code')) return [[{ product_code: 'hci' }]];
        if (sql.startsWith('UPDATE testclaw_results_new')) return [{ affectedRows: 1 }];
        return [[]];
      });
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => { req.productCode = 'hci'; next(); });
      app.use(aiSession.init({ query }));

      const res = await request(app)
        .post('/api/ai/sessions').set('Cookie', USER_COOKIE)
        .send({ task_id: 'task_hci' });
      expect(res.status).toBe(200);
      const update = calls.find(([sql]) => sql.startsWith('UPDATE testclaw_results_new'));
      expect(update).toBeTruthy();
      expect(update[0]).toContain('codex_daemon_id = ?');
      expect(update[0]).toContain('codex_employee_id = ?');
      expect(update[0]).toContain('AND platform_product_code=?');
      expect(update[1]).toEqual(['c-prod', 'daemon-1', '59032', 'task_hci', 'hci']);
    });

    it('不带 task_id 时不碰数据库', async () => {
      const query = jest.fn();
      const res = await request(withTask({ query }))
        .post('/api/ai/sessions').set('Cookie', USER_COOKIE).send({});
      expect(res.status).toBe(200);
      expect(query).not.toHaveBeenCalled();
      expect(shenma.shenmaRequest.mock.calls[0][1].body.task_id).toBeUndefined();
    });

    it('记录不存在只记 warning，会话创建照样成功', async () => {
      const query = jest.fn().mockResolvedValue([{ affectedRows: 0 }]);
      const res = await request(withTask({ query }))
        .post('/api/ai/sessions').set('Cookie', USER_COOKIE)
        .send({ task_id: 'task-missing' });
      expect(res.status).toBe(200);
      expect(res.body.id).toBe('c-abc');
    });

    it('回写抛错不影响会话创建', async () => {
      const query = jest.fn().mockRejectedValue(new Error('db down'));
      const res = await request(withTask({ query }))
        .post('/api/ai/sessions').set('Cookie', USER_COOKIE)
        .send({ task_id: 'task_x' });
      expect(res.status).toBe(200);
      expect(res.body.id).toBe('c-abc');
    });

    it('建会话失败时不写库', async () => {
      workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
      shenma.getValidToken.mockResolvedValue(TOKEN);
      shenma.shenmaRequest.mockResolvedValue({ status: 500, json: { error: 'boom' } });
      const query = jest.fn();
      const res = await request(buildApp({ query }))
        .post('/api/ai/sessions').set('Cookie', USER_COOKIE)
        .send({ task_id: 'task_y' });
      expect(res.status).toBe(500);
      expect(query).not.toHaveBeenCalled();
    });
  });

  it('选中的工作区未初始化 → 412 workspace_not_ready，不转发', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(null);
    const res = await request(buildApp())
      .get('/api/ai/sessions?workspace_agent_id=99')
      .set('Cookie', USER_COOKIE);
    expect(res.status).toBe(412);
    expect(res.body.status).toBe('workspace_not_ready');
    expect(shenma.shenmaRequest).not.toHaveBeenCalled();
  });

  it('工作区已初始化但没有 token → 412 unbound', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue({
      workspace_agent_id: 6, daemon_id: 'd6', workspace_id: 'ws-6',
      workspace_path: '/p', init_status: 'ok',
    });
    shenma.getValidToken.mockResolvedValue(null);
    const res = await request(buildApp())
      .get('/api/ai/sessions?workspace_agent_id=6')
      .set('Cookie', USER_COOKIE);
    expect(res.status).toBe(412);
    expect(res.body.status).toBe('unbound');
  });

  it('不传 workspace_agent_id 时默认用预置工作区（不再是"默认运行时"）', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    shenma.shenmaRequest.mockResolvedValue({ status: 200, json: { conversations: [] } });
    const res = await request(buildApp()).get('/api/ai/sessions').set('Cookie', USER_COOKIE);
    expect(res.status).toBe(200);
    // 绑定按预置模板 id 查，daemon 取自该绑定
    expect(workspaceAgent.getMyRuntime).toHaveBeenCalledWith(6, '59032');
    expect(shenma.shenmaRequest.mock.calls[0][0]).toContain('/device/daemon-1/proxy');
  });

  it('预置工作区未在我机器上初始化 → 412，不转发', async () => {
    workspaceAgent.getMyRuntime.mockResolvedValue(null);
    shenma.getValidToken.mockResolvedValue(TOKEN);
    const res = await request(buildApp()).get('/api/ai/sessions').set('Cookie', USER_COOKIE);
    expect(res.status).toBe(412);
    expect(res.body.status).toBe('workspace_not_ready');
    expect(shenma.shenmaRequest).not.toHaveBeenCalled();
  });

  // 会话命名：设备建会话时不认 title（实测被忽略），平台建完再 PATCH 改名。
  // 巡检会话按「环境 + 时间」命名，否则列表里全是 "New session - <时间>"，分不清哪台。
  describe('建会话带 title（建完 PATCH 改名）', () => {
    const withTitle = (pool) => {
      workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
      shenma.getValidToken.mockResolvedValue(TOKEN);
      shenma.shenmaRequest.mockImplementation(async (url, opts) => {
        if (!opts || !opts.method || opts.method === 'POST') return { status: 201, json: { id: 'c-name' } };
        return { status: 200, json: { id: 'c-name', title: opts.body && opts.body.title } };
      });
      return buildApp(pool);
    };

    it('title 转成 PATCH，且不随建会话请求发给设备', async () => {
      const res = await request(withTitle({ query: jest.fn() }))
        .post('/api/ai/sessions').set('Cookie', USER_COOKIE)
        .send({ title: '198.51.100.127 2026-11-10 18:20' });

      expect(res.status).toBe(200);
      const createCall = shenma.shenmaRequest.mock.calls[0][1];
      expect(createCall.body.title).toBeUndefined();
      expect(createCall.method).toBe('POST');

      const patchCall = shenma.shenmaRequest.mock.calls.find(c => c[1] && c[1].method === 'PATCH');
      expect(patchCall).toBeTruthy();
      expect(patchCall[0]).toContain('/api/v1/conversations/c-name');
      expect(patchCall[1].body).toEqual({ title: '198.51.100.127 2026-11-10 18:20' });
    });

    it('不带 title 时不多发一次 PATCH', async () => {
      const res = await request(withTitle({ query: jest.fn() }))
        .post('/api/ai/sessions').set('Cookie', USER_COOKIE).send({});
      expect(res.status).toBe(200);
      expect(shenma.shenmaRequest.mock.calls.some(c => c[1] && c[1].method === 'PATCH')).toBe(false);
    });

    it('改名失败不影响会话创建（标题只是锦上添花）', async () => {
      workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
      shenma.getValidToken.mockResolvedValue(TOKEN);
      shenma.shenmaRequest.mockImplementation(async (url, opts) => {
        if (opts && opts.method === 'PATCH') return { status: 500, json: { error: 'nope' } };
        return { status: 201, json: { id: 'c-name' } };
      });
      const res = await request(buildApp({ query: jest.fn() }))
        .post('/api/ai/sessions').set('Cookie', USER_COOKIE)
        .send({ title: 'x' });
      expect(res.status).toBe(200);
      expect(res.body.id).toBe('c-name');
    });
  });
  // ==================== 批量删除 ====================
  // 父子语义是这次改动的全部理由：
  //   选中父会话 → 它下面所有层级的子会话都要删
  //   选中子会话 → 只删自己，父会话必须留着
  // 设备端 DELETE 只删指定那一条（实测不级联），所以平台必须自己展开。
  describe('POST /api/ai/sessions/batch-delete', () => {
    // 父 p1 ├ 子 c1 ├ 孙 g1；另一棵树 p2 ├ c2
    const TREE = [
      { id: 'p1', title: 'parent-1' },
      { id: 'c1', title: 'child-1', parentID: 'p1' },
      { id: 'g1', title: 'grand-1', parentID: 'c1' },
      { id: 'p2', title: 'parent-2' },
      { id: 'c2', title: 'child-2', parentID: 'p2' },
    ];

    /** 装一个假的执行机：GET 返回 TREE，DELETE 从树里摘掉 */
    function fakeDevice(tree = TREE.slice()) {
      const deleted = [];
      shenma.shenmaRequest.mockImplementation(async (url, opts) => {
        const method = (opts && opts.method) || 'GET';
        if (method === 'GET' && /\/api\/v1\/conversations(\?|$)/.test(url)) {
          return { status: 200, json: tree.slice() };
        }
        const m = url.match(/\/api\/v1\/conversations\/([^/?]+)$/);
        if (method === 'DELETE' && m) {
          const cid = decodeURIComponent(m[1]);
          deleted.push(cid);
          const i = tree.findIndex(x => x.id === cid);
          if (i < 0) return { status: 404, json: { error: { message: 'not found' } } };
          tree.splice(i, 1);
          return { status: 200, json: { ok: true } };
        }
        return { status: 200, json: [] };
      });
      return deleted;
    }

    const ready = () => {
      workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
      shenma.getValidToken.mockResolvedValue(TOKEN);
    };

    it('删父会话 → 父 + 子 + 孙 全部删掉', async () => {
      ready();
      const deleted = fakeDevice();
      const res = await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['p1'] });

      expect(res.status).toBe(200);
      expect(deleted.sort()).toEqual(['c1', 'g1', 'p1']);
      expect(res.body.deleted.sort()).toEqual(['c1', 'g1', 'p1']);
      expect(res.body.failed).toEqual([]);
      expect(res.body.expanded).toBe(3);
    });

    it('删子会话 → 只删它自己，父会话不动', async () => {
      ready();
      const deleted = fakeDevice();
      const res = await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['c1'] });

      expect(res.status).toBe(200);
      // c1 有子 g1：子会话自己也是"父"，它的后代要一起删
      expect(deleted.sort()).toEqual(['c1', 'g1']);
      expect(deleted).not.toContain('p1');
      expect(res.body.deleted.sort()).toEqual(['c1', 'g1']);
    });

    it('删叶子子会话 → 不碰父也不碰兄弟', async () => {
      ready();
      const deleted = fakeDevice();
      const res = await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['c2'] });

      expect(deleted).toEqual(['c2']);
      expect(deleted).not.toContain('p2');
      expect(deleted).not.toContain('p1');
    });

    it('多选跨两棵树 → 全部按各自的父子关系展开', async () => {
      ready();
      const deleted = fakeDevice();
      const res = await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['p1', 'c2'] });

      expect(deleted.sort()).toEqual(['c1', 'c2', 'g1', 'p1']);
    });

    it('先删子再删父（深度倒序）—— 设备若改成级联删除也不会报错', async () => {
      ready();
      const deleted = fakeDevice();
      await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['p1'] });

      const depth = { p1: 2, c1: 1, g1: 0 };
      expect(deleted.map(x => depth[x])).toEqual([0, 1, 2]);
    });

    it('重复 cid 去重，不会删两次', async () => {
      ready();
      const deleted = fakeDevice();
      const res = await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['p2', 'p2', 'c2'] });

      expect(deleted.filter(x => x === 'p2')).toHaveLength(1);
      expect(res.body.requested).toBe(2);
    });

    it('include_children=false → 只删选中的，不带子会话', async () => {
      ready();
      const deleted = fakeDevice();
      await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['p1'], include_children: false });

      expect(deleted).toEqual(['p1']);
    });

    it('parentID 成环也不会死循环、不重复删（脏数据兜底）', async () => {
      ready();
      // 环上三个节点都不是用户直接选中的：只有靠"已访问"判断才不会无限入队
      // root → a，然后 a→b→z→a 自成一环：a 已经被访问过，环不会无限展开
      const deleted = fakeDevice([
        { id: 'root', parentID: null },
        { id: 'a', parentID: 'root' },
        { id: 'b', parentID: 'a' },
        { id: 'z', parentID: 'b' },
        { id: 'a2', parentID: 'root' },
      ]);
      const res = await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['root'] });

      expect(res.status).toBe(200);
      expect(res.body.failed).toEqual([]);
      // root 的后代形成 a→b→z→a 的环，每个都只应删一次
      expect(new Set(deleted).size).toBe(deleted.length);
      expect(deleted.sort()).toEqual(['a', 'a2', 'b', 'root', 'z']);
    });

    it('设备说 not found 但会话其实还在 → 记为失败，不谎报成功', async () => {
      ready();
      shenma.shenmaRequest.mockImplementation(async (url, opts) => {
        const method = (opts && opts.method) || 'GET';
        if (method === 'GET') return { status: 200, json: [{ id: 'x' }] };
        return { status: 404, json: { error: { message: 'not found' } } };
      });
      const res = await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['x'] });

      expect(res.body.deleted).toEqual([]);
      expect(res.body.failed).toHaveLength(1);
      expect(res.body.failed[0].cid).toBe('x');
      expect(res.body.failed[0].error).toContain('删除未生效');
      expect(res.body.failed[0].error).toContain('not found');
      expect(res.body.success).toBe(false);
    });

    it('活跃/幽灵子会话删不掉时，失败原因要能看懂（no rollout found）', async () => {
      ready();
      shenma.shenmaRequest.mockImplementation(async (url, opts) => {
        const method = (opts && opts.method) || 'GET';
        if (method === 'GET') return { status: 200, json: [{ id: 'ghost' }] };
        return {
          status: 503,
          json: { error: { message: 'UNAVAILABLE: rpc error -32600: no rollout found for thread id ghost' } },
        };
      });
      const res = await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['ghost'] });

      expect(res.body.failed).toHaveLength(1);
      expect(res.body.failed[0].status).toBe(503);
      expect(res.body.failed[0].error).toContain('no rollout found');
      expect(res.body.failed[0].error).toContain('仍在运行');
    });

    it('设备说 not found 且确实没了 → 记为成功', async () => {
      ready();
      let listing = [{ id: 'x' }];
      shenma.shenmaRequest.mockImplementation(async (url, opts) => {
        const method = (opts && opts.method) || 'GET';
        if (method === 'GET') return { status: 200, json: listing };
        listing = [];                       // 删完列表里就没了
        return { status: 404, json: { error: { message: 'not found' } } };
      });
      const res = await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['x'] });

      expect(res.body.deleted).toEqual(['x']);
      expect(res.body.failed).toEqual([]);
    });

    it('设备回的是数字键对象（Object.assign 把数组摊开）也要能删', async () => {
      // 真实踩坑：GET /api/ai/sessions 用 Object.assign({}, list, {directory}) 组合，
      // 数组变成 {"0":{...},"1":{...}}。只判 Array.isArray 会当成空列表，
      // 结果是一个都不删还回 success。
      ready();
      const deleted = [];
      shenma.shenmaRequest.mockImplementation(async (url, opts) => {
        const method = (opts && opts.method) || 'GET';
        if (method === 'GET') {
          return { status: 200, json: { 0: { id: 'p' }, 1: { id: 'c', parentID: 'p' }, directory: '/ws' } };
        }
        const cid = decodeURIComponent(url.split('/').pop());
        deleted.push(cid);
        return { status: 200, json: { ok: true } };
      });
      const res = await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['p'] });

      expect(res.status).toBe(200);
      expect(deleted.sort()).toEqual(['c', 'p']);
      expect(res.body.deleted.sort()).toEqual(['c', 'p']);
    });

    it('cids 非法 → 400', async () => {
      ready();
      for (const body of [{}, { cids: [] }, { cids: 'x' }, { cids: ['', '  '] }]) {
        const res = await request(buildApp())
          .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE).send(body);
        expect(res.status).toBe(400);
      }
    });

    it('没有运行时 → 不删任何东西', async () => {
      workspaceAgent.getMyRuntime.mockResolvedValue(null);
      shenma.getValidToken.mockResolvedValue(TOKEN);
      const res = await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['p1'] });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(shenma.shenmaRequest).not.toHaveBeenCalled();
    });

    it('拉不到会话列表 → 502，不瞎删', async () => {
      ready();
      shenma.shenmaRequest.mockRejectedValue(new Error('bridge down'));
      const res = await request(buildApp())
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['p1'] });
      expect(res.status).toBe(502);
      expect(res.body.code).toBe('LIST_FAILED');
    });
  });

  describe('审批记录', () => {
    it('GET /api/ai/sessions/:cid/permissions 只取该会话的记录', async () => {
      workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
      shenma.getValidToken.mockResolvedValue(TOKEN);
      const dbPool = { query: jest.fn().mockResolvedValue([[{
        permission_id: '0', decision: 'acceptForSession', tool: 'bash', asked_at: 1763200000000,
      }]]) };
      const res = await request(buildApp(dbPool))
        .get('/api/ai/sessions/c1/permissions').set('Cookie', USER_COOKIE);

      expect(res.status).toBe(200);
      expect(res.body.permissions[0].permission_id).toBe('0');
      expect(dbPool.query.mock.calls[0][0]).toContain('ops_ai_session_permission');
      expect(dbPool.query.mock.calls[0][1]).toEqual(['c1']);
    });

    it('删除会话后清理对应审批记录', async () => {
      workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
      shenma.getValidToken.mockResolvedValue(TOKEN);
      shenma.shenmaRequest.mockResolvedValue({ status: 200, json: {} });
      const dbPool = { query: jest.fn().mockResolvedValue([{}]) };

      const res = await request(buildApp(dbPool))
        .delete('/api/ai/sessions/c1').set('Cookie', USER_COOKIE);

      expect(res.status).toBe(200);
      const del = dbPool.query.mock.calls.find(
        c => String(c[0]).startsWith('DELETE FROM `ops_ai_session_permission`'));
      expect(del).toBeTruthy();
      expect(del[1]).toEqual([['c1']]);
    });

    it('删除会话后顺便清掉该执行机上已经没有会话的审批记录', async () => {
      workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
      shenma.getValidToken.mockResolvedValue(TOKEN);
      shenma.shenmaRequest
        .mockResolvedValueOnce({ status: 200, json: {} }) // DELETE
        .mockResolvedValueOnce({ status: 200, json: { conversations: [{ id: 'c2' }] } }); // 删除后列表
      const dbPool = { query: jest.fn().mockResolvedValue([{}]) };

      const res = await request(buildApp(dbPool))
        .delete('/api/ai/sessions/c1').set('Cookie', USER_COOKIE);

      expect(res.status).toBe(200);
      const orphan = dbPool.query.mock.calls.find(
        c => String(c[0]).includes('`session_id` NOT IN (?)'));
      expect(orphan).toBeTruthy();
      expect(orphan[1]).toEqual(['daemon-1', ['c2']]);
    });

    it('批量删除时一次清理所有被删会话的记录', async () => {
      workspaceAgent.getMyRuntime.mockResolvedValue(READY_RUNTIME);
      shenma.getValidToken.mockResolvedValue(TOKEN);
      shenma.shenmaRequest
        .mockResolvedValueOnce({ status: 200, json: { conversations: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }] } })
        .mockResolvedValueOnce({ status: 200, json: {} })
        .mockResolvedValueOnce({ status: 200, json: {} });
      const dbPool = { query: jest.fn().mockResolvedValue([{}]) };

      const res = await request(buildApp(dbPool))
        .post('/api/ai/sessions/batch-delete').set('Cookie', USER_COOKIE)
        .send({ cids: ['c1', 'c2'] });

      expect(res.status).toBe(200);
      const del = dbPool.query.mock.calls.find(
        c => String(c[0]).startsWith('DELETE FROM `ops_ai_session_permission`'));
      expect(del).toBeTruthy();
      expect(del[1][0].sort()).toEqual(['c1', 'c2']);

      const orphan = dbPool.query.mock.calls.find(
        c => String(c[0]).includes('`session_id` NOT IN (?)'));
      expect(orphan).toBeTruthy();
      expect(orphan[1]).toEqual(['daemon-1', ['c3']]);
    });
  });

});
