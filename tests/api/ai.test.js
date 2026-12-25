'use strict';

const request = require('supertest');
const express = require('express');

// Mock openclaw service
jest.mock('../../Service/export_service/openclaw', () => ({
  init: jest.fn(),
  chat: jest.fn().mockResolvedValue({ content: 'test response' }),
  getAgents: jest.fn().mockReturnValue([
    { id: 'personal', name: '个人助手', description: 'test' },
    { id: 'reliability_helper', name: '运维助手', description: 'test' }
  ]),
  getConfig: jest.fn().mockReturnValue({
    openclaw: { base_url: 'http://localhost', hook_token: 'test', default_agent: 'personal' },
    agents: {},
    quick_actions: [],
    settings: {}
  }),
  updateConfig: jest.fn().mockReturnValue(true)
}));

jest.mock('../../Service/export_service/local_csc', () => ({
  chat: jest.fn().mockResolvedValue({ success: true, content: 'local-csc-reply', sessionId: 'sess-1' }),
  buildPrompt: jest.fn((m, u) => m),
  buildArgs: jest.fn(() => []),
  buildEnv: jest.fn(() => ({})),
  parseStreamEvent: jest.fn(() => null)
}));

jest.mock('../../Service/export_service', () => ({
  opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
  hardwareDb: { pool: null }
}));

jest.mock('../../config', () => ({
  getApiPort: () => 8099,
  setDebugMode: jest.fn(),
  getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'test' }),
  loadGitlabConfig: () => ({}),
  loadAiConfig: () => ({ openclaw: { base_url: 'http://localhost', hook_token: 'test', default_agent: 'personal' }, agents: {}, quick_actions: [], settings: {} }),
  loadShenmaConfig: () => ({
    base_url: 'https://shenma.example.com',
    workspace_name: 'dfx_env_ops',
    workspace_dir: '/data/ops',
    remote_path_prepend: ['~/.costrict/bin', '/usr/local/nodejs/bin'],
    ai_prompt_file: 'config/prompts/experience_draft_v2.md',
    ai_agent: 'Default',
    ai_prompt_timeout_ms: 3000,
    ai_poll_interval_ms: 1,
    ai_poll_max_attempts: 3,
    ai_max_context_chars: 4000,
    ssh_timeout_ms: 20000
  })
}));

// Mock shenma 绑定模块（避免真实 SSH/HTTP）
jest.mock('../../Service/dfx_platform/shenma', () => ({
  bootstrapRuntime: jest.fn().mockResolvedValue({
    status: 'ok', error: null, employeeId: '59032', employeeName: 'test',
    cloudIp: '10.0.0.1', daemonId: 'daemon-x', deviceId: 'dev-short-1',
    workspaceId: 'ws-1', workspaceName: 'dfx_env_ops', workspacePath: '/data/ops',
    token: 'tok', refreshToken: 'rtok', tokenState: 'st', baseUrl: 'https://shenma.example.com',
    tokenExpiryAt: new Date('2026-12-01T00:00:00Z'), lkKey: 'lk-x', deviceDisplayName: 'host-1'
  }),
  getRuntimes: jest.fn().mockResolvedValue([]),
  getValidToken: jest.fn().mockResolvedValue(null),
  decodeJwtPayload: jest.fn().mockReturnValue({ id: '59032' })
}));

// bootstrapRuntime 的返回值会被 initRuntime 落进绑定行（token 与目录同一行）
jest.mock('../../Service/dfx_platform/workspace_agent', () => ({
  init: jest.fn(),
  getBuiltinTemplate: jest.fn().mockResolvedValue({ id: 6, name: 'dfx_env_ops', work_path: '/data/ops' }),
  initRuntime: jest.fn(),
  resolve: jest.fn(),
  resolveSkills: jest.fn().mockResolvedValue({ skills: [], source: 'none', workspace: null }),
}));

const ai = require('../../Service/dfx_platform/ai');

describe('ai 模块', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use(express.json());

    ai.init();
    app.use(ai.router);
  });

  beforeEach(() => { jest.clearAllMocks(); });

  describe('POST /api/ai/chat', () => {
    it('should return 400 when message is missing', async () => {
      const res = await request(app).post('/api/ai/chat').send({});
      expect(res.status).toBe(400);
    });

    it('should accept valid chat message', async () => {
      const res = await request(app)
        .post('/api/ai/chat')
        .send({ message: 'hello', base_url: 'http://localhost', hook_token: 'test' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
      expect(res.body).toHaveProperty('content');
    });

    it('should dispatch to local_csc when backend=local_csc', async () => {
      const localCsc = require('../../Service/export_service/local_csc');
      const res = await request(app)
        .post('/api/ai/chat')
        .send({ message: 'hi', backend: 'local_csc', stream: false });
      expect(res.status).toBe(200);
      expect(localCsc.chat).toHaveBeenCalled();
      const callArg = localCsc.chat.mock.calls[0][0];
      expect(callArg.prompt).toBe('hi');
    });

    it('should reject local_csc when message missing', async () => {
      const res = await request(app).post('/api/ai/chat').send({ backend: 'local_csc' });
      expect(res.status).toBe(400);
    });
  });

  describe('GET /api/ai/agents', () => {
    it('should return available agents', async () => {
      const res = await request(app).get('/api/ai/agents');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('agents');
      expect(Array.isArray(res.body.agents)).toBe(true);
    });
  });

  describe('GET /api/ai/config', () => {
    it('should return ai config', async () => {
      const res = await request(app).get('/api/ai/config');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('config');
    });

    it('优先返回当前用户在 user_config 中保存的默认 Agent', async () => {
      const USER_COOKIE = "idtrust_user_test_sso=" + encodeURIComponent(encodeURIComponent(
        JSON.stringify({ username: '59032', userid: '59032', name: '59032', user_name: 'test' })
      ));
      const db = {
        query: jest.fn(async (sql) => {
          if (/SELECT config_value FROM user_config/.test(String(sql))) {
            return [[{ config_value: JSON.stringify({ default_agent: 'reliability_helper' }) }]];
          }
          return [[]];
        }),
      };
      ai.init(db);
      const res = await request(app).get('/api/ai/config').set('Cookie', USER_COOKIE);
      expect(res.status).toBe(200);
      expect(res.body.config.openclaw.default_agent).toBe('reliability_helper');
      expect(db.query).toHaveBeenCalledWith(expect.stringContaining('user_config'), ['59032']);
      ai.init();
    });

    it('用户未配置或 default_agent 非字符串时回退 openclaw 默认 Agent', async () => {
      const USER_COOKIE = "idtrust_user_test_sso=" + encodeURIComponent(encodeURIComponent(
        JSON.stringify({ username: '59032', userid: '59032', name: '59032', user_name: 'test' })
      ));
      for (const userConfig of [null, { default_agent: '' }, { default_agent: 123 }]) {
        const db = {
          query: jest.fn(async () => (userConfig ? [[{ config_value: JSON.stringify(userConfig) }]] : [[]])),
        };
        ai.init(db);
        const res = await request(app).get('/api/ai/config').set('Cookie', USER_COOKIE);
        expect(res.status).toBe(200);
        expect(res.body.config.openclaw.default_agent).toBe('personal');
      }
      ai.init();
    });
  });

  describe('POST /api/ai/config', () => {
    it('should save ai config', async () => {
      const res = await request(app)
        .post('/api/ai/config')
        .send({ model: 'gpt-4', api_key: 'sk-test' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });
  });

  describe('POST /api/ai/clear-session', () => {
    it('should clear session', async () => {
      const res = await request(app)
        .post('/api/ai/clear-session')
        .send({ session_id: 'test-session' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });
  });

  describe('POST /api/ai/csc/ssh-check', () => {
    const ssh = require('../../Service/api_server/modules/ssh');

    afterEach(() => { jest.restoreAllMocks(); });

    it('缺 IP / 密码 → 400，不发起 SSH', async () => {
      const spy = jest.spyOn(ssh, 'execCommand');
      const res = await request(app).post('/api/ai/csc/ssh-check').send({ cloud_ip: '10.0.0.1' });
      expect(res.status).toBe(400);
      expect(res.body.ok).toBe(false);
      expect(spy).not.toHaveBeenCalled();
    });

    it('SSH 成功 → ok 并报告 cs-bridge / csc 是否已安装', async () => {
      jest.spyOn(ssh, 'execCommand').mockResolvedValue({
        output: 'ok\nbridge_present\ncsc_present', error: null, code: 0,
      });
      const res = await request(app).post('/api/ai/csc/ssh-check')
        .send({ cloud_ip: '10.0.0.1', cloud_password: 'pw' });
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.bridge_installed).toBe(true);
      expect(res.body.csc_installed).toBe(true);
      expect(typeof res.body.elapsed_ms).toBe('number');
    });

    it('机器上没有 cs-bridge → 仍然 ok，但 bridge_installed=false', async () => {
      jest.spyOn(ssh, 'execCommand').mockResolvedValue({
        output: 'ok\nbridge_absent\ncsc_absent', error: null, code: 0,
      });
      const res = await request(app).post('/api/ai/csc/ssh-check')
        .send({ cloud_ip: '10.0.0.1', cloud_password: 'pw' });
      expect(res.body.ok).toBe(true);
      expect(res.body.bridge_installed).toBe(false);
      expect(res.body.csc_installed).toBe(false);
    });

    it('认证失败 → 502 并给出可读原因', async () => {
      jest.spyOn(ssh, 'execCommand').mockResolvedValue({
        output: '', error: 'Permission denied (publickey,password).', code: 255,
      });
      const res = await request(app).post('/api/ai/csc/ssh-check')
        .send({ cloud_ip: '10.0.0.1', cloud_password: 'bad' });
      expect(res.status).toBe(502);
      expect(res.body.ok).toBe(false);
      expect(res.body.error).toContain('认证失败');
    });

    it('连接超时 → 502 提示不可达', async () => {
      jest.spyOn(ssh, 'execCommand').mockRejectedValue(new Error('SSH 命令超时（20000ms）'));
      const res = await request(app).post('/api/ai/csc/ssh-check')
        .send({ cloud_ip: '10.0.0.1', cloud_password: 'pw' });
      expect(res.status).toBe(502);
      expect(res.body.error).toContain('超时');
    });

    it('不传 plugin_path 也能用（与 /csc/test 的区别）', async () => {
      const spy = jest.spyOn(ssh, 'execCommand').mockResolvedValue({
        output: 'ok\ncsc_present', error: null, code: 0,
      });
      const res = await request(app).post('/api/ai/csc/ssh-check')
        .send({ cloud_ip: '10.0.0.1', cloud_password: 'pw' });
      expect(res.status).toBe(200);
      expect(spy.mock.calls[0][3]).not.toContain('plugin-dir');
    });
  });

  describe('POST /api/ai/csc/check（三项独立）', () => {
    const ssh = require('../../Service/api_server/modules/ssh');
    const skillSync = require('../../Service/dfx_platform/skill_sync');
    // cs-bridge 的位置由 locateBins 定位，版本再单独取一次；这里把两段都 mock 掉，
    // 只验证接口层的组装与文案。
    const mockBridge = (located, versionOut) => {
      jest.spyOn(skillSync, 'locateBins').mockResolvedValue(located || {});
      // 多份 codex 落点探测（probeCodexCandidates）走 skill_sync 内部的
      // execCommand（加载时解构，spy 拦不住），不 stub 会真连执行机。
      jest.spyOn(skillSync, 'probeCodexCandidates').mockResolvedValue([]);
      // 按命令内容区分：SSH 连通性检查（echo ok）、固定落点兜底、取版本、
      // 以及查制品库最新版本（测试里不打真实制品库）
      jest.spyOn(ssh, 'execCommand').mockImplementation(async (h, u, p, cmd) => {
        const c = String(cmd);
        if (/by_remote_repository_name/.test(c)) return { output: '9.9.9\n', error: null, code: 0 };
        if (/\bversion\b/.test(c)) return { output: versionOut == null ? '' : versionOut, error: null, code: 0 };
        // 兜底命令是 `p=${CS_CLOUD_BIN}; if [ -x "$p" ]…`，里面不再有连续的
        // `.costrict/bin/cs-cloud`，只按目录特征匹配
        if (/\.costrict\/bin/.test(c)) {
          return { output: located && located['cs-cloud'] ? located['cs-cloud'] : '', error: null, code: 0 };
        }
        return { output: 'ok', error: null, code: 0 };
      });
    };

    afterEach(() => { jest.restoreAllMocks(); });

    it('缺 IP / 密码 → 400，三项都标不可查，不发 SSH', async () => {
      const spy = jest.spyOn(ssh, 'execCommand');
      const res = await request(app).post('/api/ai/csc/check').send({ cloud_ip: '10.0.0.1' });
      expect(res.status).toBe(400);
      expect(res.body.checks.ssh.ok).toBe(false);
      expect(res.body.checks.bridge.detail).toContain('未填密码');
      expect(res.body.checks.codex.detail).toContain('未填密码');
      expect(spy).not.toHaveBeenCalled();
    });

    it('三项全过 → ok=true，各自带版本/耗时', async () => {
      mockBridge({ 'cs-cloud': '/usr/bin/cs-cloud' }, 'cs-bridge version: 1.2.87');
      jest.spyOn(skillSync, 'probeTools').mockResolvedValue({
        ok: true,
        codex: { installed: true, version: '0.153.4', path: '/usr/bin/codex' },
        cs_cloud: { installed: true, version: '1.2.87', path: '/usr/bin/cs-cloud' },
      });
      const res = await request(app).post('/api/ai/csc/check')
        .send({ cloud_ip: '10.0.0.1', cloud_password: 'pw' });
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.checks.ssh.ok).toBe(true);
      expect(typeof res.body.checks.ssh.elapsed_ms).toBe('number');
      expect(res.body.checks.bridge).toMatchObject({ ok: true, version: '1.2.87', path: '/usr/bin/cs-cloud' });
      // 0.153.4 < 9.9.9 → 明确标出不是最新
      expect(res.body.checks.codex).toMatchObject({
        ok: true, version: '0.153.4', latest_version: '9.9.9', up_to_date: false,
      });
    });

    it('cs-bridge 走 locateBins 定位（与 codex 同一套登录 shell 口径）', async () => {
      mockBridge({ 'cs-cloud': '/opt/bridge/bin/cs-cloud' }, 'cs-bridge version: 9.9.9');
      const locate = skillSync.locateBins;
      jest.spyOn(skillSync, 'probeTools').mockResolvedValue({
        ok: true, codex: { installed: true, version: '0.153.4', path: '/usr/bin/codex' },
        cs_cloud: { installed: true, version: '1.2.87', path: '/usr/bin/cs-cloud' },
      });
      const res = await request(app).post('/api/ai/csc/check')
        .send({ cloud_ip: '10.0.0.1', cloud_password: 'pw' });
      expect(locate).toHaveBeenCalledWith('10.0.0.1', 'pw', ['cs-cloud']);
      // 定位到的绝对路径直接拿来取版本
      expect(res.body.checks.bridge).toMatchObject({ ok: true, path: '/opt/bridge/bin/cs-cloud', version: '9.9.9' });
    });

    it('SSH 失败 → ssh 红，csc/codex 明确写"无法检查"而不是假装没装', async () => {
      // sshpass -p 密码错时真实表现：stderr 空、退出码 5
      jest.spyOn(ssh, 'execCommand').mockResolvedValue({ output: '', error: null, code: 5 });
      const res = await request(app).post('/api/ai/csc/check')
        .send({ cloud_ip: '10.0.0.1', cloud_password: 'bad' });
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(false);
      expect(res.body.checks.ssh.ok).toBe(false);
      // 不能只甩"退出码 5"
      expect(res.body.checks.ssh.detail).toContain('认证失败');
      expect(res.body.checks.ssh.detail).not.toBe('退出码 5');
      // 关键：不能因为 SSH 断了就说"机器上没装 csc/codex"
      expect(res.body.checks.bridge.ok).toBe(false);
      expect(res.body.checks.bridge.detail).toContain('SSH 未连通');
      expect(res.body.checks.codex.detail).toContain('SSH 未连通');
    });

    it('SSH 退出码 255（网络不通）→ 给连接失败而不是认证失败', async () => {
      jest.spyOn(ssh, 'execCommand').mockResolvedValue({ output: '', error: null, code: 255 });
      const res = await request(app).post('/api/ai/csc/check')
        .send({ cloud_ip: '10.0.0.1', cloud_password: 'pw' });
      expect(res.body.checks.ssh.detail).toContain('连接失败');
    });

    it('SSH 通但没 cs-bridge → ssh 绿、bridge 红、codex 不受影响', async () => {
      mockBridge({}, '');
      jest.spyOn(skillSync, 'probeTools').mockResolvedValue({
        ok: true, codex: { installed: true, version: '0.153.4', path: '/usr/bin/codex' },
        cs_cloud: { installed: false },
      });
      const res = await request(app).post('/api/ai/csc/check')
        .send({ cloud_ip: '10.0.0.1', cloud_password: 'pw' });
      expect(res.body.ok).toBe(false);
      expect(res.body.checks.ssh.ok).toBe(true);
      expect(res.body.checks.bridge.ok).toBe(false);
      expect(res.body.checks.bridge.detail).toContain('没找到 cs-bridge');
      // 一个失败不覆盖其余的结论
      expect(res.body.checks.codex.ok).toBe(true);
    });

    it('SSH 通但没 codex → 只有 codex 红', async () => {
      mockBridge({ 'cs-cloud': '/usr/bin/cs-cloud' }, 'cs-bridge version: 1.2.87');
      jest.spyOn(skillSync, 'probeTools').mockResolvedValue({
        ok: false, codex: { installed: false, version: null, path: null },
        cs_cloud: { installed: true, version: '1.2.87' },
      });
      const res = await request(app).post('/api/ai/csc/check')
        .send({ cloud_ip: '10.0.0.1', cloud_password: 'pw' });
      expect(res.body.checks.ssh.ok).toBe(true);
      expect(res.body.checks.bridge.ok).toBe(true);
      expect(res.body.checks.codex.ok).toBe(false);
      expect(res.body.checks.codex.detail).toContain('codex');
    });
  });

  describe('POST /api/ai/csc/config（执行机配置独立保存）', () => {
    const USER_COOKIE = "idtrust_user_test_sso=" + encodeURIComponent(encodeURIComponent(
      JSON.stringify({ username: '59032', userid: '59032', name: '59032', user_name: 'test' })
    ));
    const workspaceAgent = require('../../Service/dfx_platform/workspace_agent');

    // 极简 user_config：只认本模块用到的那两条语句
    function makeDb(initial) {
      const state = { value: initial || null };
      return {
        state,
        query: jest.fn(async (sql, params) => {
          const s = String(sql).replace(/\s+/g, ' ').trim();
          if (/^SELECT config_value FROM user_config WHERE employee_id/.test(s)) {
            return [state.value ? [{ config_value: JSON.stringify(state.value) }] : []];
          }
          if (/^INSERT INTO user_config/.test(s)) {
            state.value = JSON.parse(params[3]);
            return [{ affectedRows: 1 }];
          }
          return [[]];
        }),
      };
    }

    afterEach(() => { jest.clearAllMocks(); });

    it('未登录 → 401', async () => {
      const db = makeDb(null);
      ai.init(db);
      const res = await request(app).post('/api/ai/csc/config').send({ cloud_ip: '10.0.0.1' });
      expect(res.status).toBe(401);
      expect(db.query).not.toHaveBeenCalled();
    });

    it('缺 IP / IP 不合法 → 400', async () => {
      const db = makeDb(null);
      ai.init(db);
      let res = await request(app).post('/api/ai/csc/config').set('Cookie', USER_COOKIE).send({});
      expect(res.status).toBe(400);
      res = await request(app).post('/api/ai/csc/config').set('Cookie', USER_COOKIE)
        .send({ cloud_ip: 'not-an-ip' });
      expect(res.status).toBe(400);
    });

    it('首次保存：写库、回显脱敏、重新绑定预置工作区', async () => {
      const db = makeDb(null);
      ai.init(db);
      workspaceAgent.initRuntime.mockResolvedValue({ ok: true, result: { status: 'ok' } });

      const res = await request(app).post('/api/ai/csc/config').set('Cookie', USER_COOKIE)
        .send({ cloud_ip: '10.103.94.203', cloud_password: 'pw', plugin_dir: '/p' });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.password_set).toBe(true);
      expect(res.body).not.toHaveProperty('cloud_password');
      expect(db.state.value).toMatchObject({
        csc_cloud_ip: '10.103.94.203', csc_cloud_password: 'pw', csc_plugin_dir: '/p',
      });
      expect(workspaceAgent.initRuntime).toHaveBeenCalledWith(6, expect.objectContaining({
        employeeId: '59032', cloudIp: '10.103.94.203', cloudPassword: 'pw',
      }));
    });

    it('密码留空 → 沿用库里已有的，不会被清空', async () => {
      const db = makeDb({ csc_cloud_ip: '10.0.0.9', csc_cloud_password: 'old-pw' });
      ai.init(db);
      workspaceAgent.initRuntime.mockResolvedValue({ ok: true, result: { status: 'ok' } });

      const res = await request(app).post('/api/ai/csc/config').set('Cookie', USER_COOKIE)
        .send({ cloud_ip: '10.0.0.10' });
      expect(res.status).toBe(200);
      expect(db.state.value).toEqual({
        csc_cloud_ip: '10.0.0.10', csc_cloud_password: 'old-pw',
      });
    });

    it('从没存过密码且本次也不填 → 400，不写库', async () => {
      const db = makeDb({ csc_cloud_ip: '10.0.0.9' });
      ai.init(db);
      const res = await request(app).post('/api/ai/csc/config').set('Cookie', USER_COOKIE)
        .send({ cloud_ip: '10.0.0.10' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('密码');
      expect(db.state.value.csc_cloud_ip).toBe('10.0.0.9');
    });

    it('不影响 openclaw 的既有配置（合并写入，不覆盖别的 key）', async () => {
      const db = makeDb({ base_url: 'https://x', hook_token: 'tk', csc_cloud_password: 'pw' });
      ai.init(db);
      workspaceAgent.initRuntime.mockResolvedValue({ ok: true, result: { status: 'ok' } });
      await request(app).post('/api/ai/csc/config').set('Cookie', USER_COOKIE)
        .send({ cloud_ip: '10.0.0.10' });
      expect(db.state.value).toMatchObject({ base_url: 'https://x', hook_token: 'tk' });
    });
  });

  describe('POST /api/ai/csc/init', () => {
    const USER_COOKIE = "idtrust_user_test_sso=" + encodeURIComponent(encodeURIComponent(
      JSON.stringify({ username: '59032', userid: '59032', name: '59032', user_name: 'test' })
    ));

    it('should return 400 when cloud_ip/cloud_password missing', async () => {
      const res = await request(app)
        .post('/api/ai/csc/init')
        .set('Cookie', USER_COOKIE)
        .send({ cloud_ip: '10.0.0.1' });
      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('error');
    });

    it('should bind to builtin workspace and return sanitized result', async () => {
      const shenma = require('../../Service/dfx_platform/shenma');
      const workspaceAgent = require('../../Service/dfx_platform/workspace_agent');
      workspaceAgent.initRuntime.mockResolvedValue({
        ok: true,
        workspace: { id: 6 },
        result: {
          status: 'ok', workspaceId: 'ws-1', deviceId: 'dev-short-1', daemonId: 'daemon-x',
          token: 'SECRET', lkKey: 'lk-secret', lk_key: 'lk-secret',
        },
      });
      const res = await request(app)
        .post('/api/ai/csc/init')
        .set('Cookie', USER_COOKIE)
        .send({ cloud_ip: '10.0.0.1', cloud_password: 'pw' });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
      expect(res.body.workspace_id).toBe('ws-1');
      expect(res.body.device_id).toBe('dev-short-1');
      // 绑定落在预置工作区上，不再写"默认运行时"
      expect(workspaceAgent.initRuntime).toHaveBeenCalledWith(6, expect.objectContaining({
        employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'pw',
      }));
      expect(shenma.persistRuntime).toBeUndefined();
      // 脱敏：不得返回 token / lk_key
      expect(res.body.token).toBeUndefined();
      expect(res.body.lk_key).toBeUndefined();
    });
  });
});