/**
 * experience_draft_ai 测试 —— AI 草案生成（mock shenma + ai_session.proxyToDevice）
 */
jest.mock('../../Service/dfx_platform/shenma', () => ({
  getValidToken: jest.fn()
}));
jest.mock('../../Service/dfx_platform/ai_session', () => ({
  proxyToDevice: jest.fn()
}));
// daemon 与目录来自预置工作区的个人绑定（token 同一行）
jest.mock('../../Service/dfx_platform/workspace_agent', () => ({
  getBuiltinTemplate: jest.fn().mockResolvedValue({ id: 6, name: 'dfx_env_ops' }),
  getMyRuntime: jest.fn().mockResolvedValue({
    workspace_agent_id: 6, daemon_id: 'd', init_status: 'ok',
    workspace_path: '/data/ops', workspace_id: 'ws-1',
  }),
}));

const shenma = require('../../Service/dfx_platform/shenma');
const aiSession = require('../../Service/dfx_platform/ai_session');
const workspaceAgent = require('../../Service/dfx_platform/workspace_agent');
const mod = require('../../Service/dfx_platform/experience_draft_ai');

const VALID_DRAFT = {
  schema_version: 'experience-draft.v2',
  experience_kind: 'simple',
  verification_required: false,
  proposed_verdict: 'bug',
  match_conditions: [{ field: 'description', operator: 'contains', value: '磁盘时延' }],
  conclusion_rules: [{ condition_text: 'x', verdict: 'bug', description: 'y' }],
  scope: { product_ids: ['hci'] }
};

const fakeAnomaly = { id: 1, type: '磁盘时延', description: '磁盘写时延过高', verdict: 'suspected_bug', raw_data: '{"error_msg":"timeout"}' };

describe('experience_draft_ai', () => {
  afterEach(() => jest.clearAllMocks());

  describe('extractJsonFromText', () => {
    it('剥围栏', () => {
      expect(mod.extractJsonFromText('好的\n```json\n{"a":1}\n```\n完').value).toEqual({ a: 1 });
    });
    it('行内截取', () => {
      expect(mod.extractJsonFromText('结果 {"a":2} 完').value).toEqual({ a: 2 });
    });
    it('无 JSON', () => {
      expect(mod.extractJsonFromText('没有').ok).toBe(false);
    });
  });

  describe('stripCredentials', () => {
    it('递归剔除凭据键', () => {
      expect(mod.stripCredentials({ user: 'x', password: '<REDACTED>', nested: { token: '<REDACTED>', ok: 1 } }))
        .toEqual({ user: 'x', nested: { ok: 1 } });
    });
  });

  describe('generateDraftViaAI', () => {
    it('无 token → AI_RUNTIME_UNBOUND', async () => {
      shenma.getValidToken.mockResolvedValue(null);
      const r = await mod.generateDraftViaAI({}, '59032', fakeAnomaly);
      expect(r.ok).toBe(false);
      expect(r.error).toBe('AI_RUNTIME_UNBOUND');
    });

    it('预置工作区未在我的执行机上初始化 → AI_RUNTIME_UNBOUND', async () => {
      shenma.getValidToken.mockResolvedValue({ token: '<REDACTED>', baseUrl: 'https://s' });
      workspaceAgent.getMyRuntime.mockResolvedValueOnce(null);
      const r = await mod.generateDraftViaAI({}, '59032', fakeAnomaly);
      expect(r.ok).toBe(false);
      expect(r.error).toBe('AI_RUNTIME_UNBOUND');
      expect(aiSession.proxyToDevice).not.toHaveBeenCalled();
    });

    it('daemon 与目录取自工作区绑定，而不是 token 行', async () => {
      shenma.getValidToken.mockResolvedValue({ token: '<REDACTED>', baseUrl: 'https://s' });
      workspaceAgent.getMyRuntime.mockResolvedValueOnce({
        workspace_agent_id: 6, daemon_id: 'daemon-bound', init_status: 'ok',
        workspace_path: '/data/bound',
      });
      aiSession.proxyToDevice.mockResolvedValueOnce({ status: 201, json: { id: 'c1' } });
      await mod.generateDraftViaAI({}, '59032', fakeAnomaly).catch(() => {});
      expect(aiSession.proxyToDevice.mock.calls[0][0]).toBe('daemon-bound');
      expect(aiSession.proxyToDevice.mock.calls[0][2].body.directory).toBe('/data/bound');
    });

    it('新建的会话固定改名「运维经验修改」', async () => {
      shenma.getValidToken.mockResolvedValue({ token: '<REDACTED>', baseUrl: 'https://s' });
      workspaceAgent.getMyRuntime.mockResolvedValueOnce({
        workspace_agent_id: 6, daemon_id: 'daemon-bound', init_status: 'ok',
        workspace_path: '/data/bound',
      });
      aiSession.proxyToDevice.mockImplementation(async (daemon, subPath) => {
        if (subPath === '/api/v1/conversations') return { status: 201, json: { id: 'c1' } };
        if (subPath.indexOf('/prompt/async') > 0) return { status: 202, json: {} };
        if (subPath.indexOf('/messages') > 0) return { status: 200, json: { data: [] } };
        return { status: 200, json: {} };
      });
      await mod.generateDraftViaAI({}, '59032', fakeAnomaly).catch(() => {});

      const rename = aiSession.proxyToDevice.mock.calls.find(
        c => c[2] && c[2].method === 'PATCH');
      expect(rename).toBeTruthy();
      expect(rename[2].body).toEqual({ title: '运维经验修改' });
      // 建会话本身不传 title（设备会忽略它）
      const create = aiSession.proxyToDevice.mock.calls.find(
        c => c[1] === '/api/v1/conversations');
      expect(create[2].body.title).toBeUndefined();
    });

    it('建会话失败 → AI_SESSION_CREATE_FAILED', async () => {
      shenma.getValidToken.mockResolvedValue({ token: '<REDACTED>', baseUrl: 'https://s', daemonId: 'd', row: { workspace_path: '/data/ops' } });
      aiSession.proxyToDevice.mockResolvedValueOnce({ status: 500, json: { error: 'offline' } });
      const r = await mod.generateDraftViaAI({}, '59032', fakeAnomaly);
      expect(r.error).toBe('AI_SESSION_CREATE_FAILED');
    });

    it('prompt 被拒 → AI_PROMPT_REJECTED', async () => {
      shenma.getValidToken.mockResolvedValue({ token: '<REDACTED>', baseUrl: 'https://s', daemonId: 'd', row: {} });
      // 按路径 mock：建会话之后还有一次改名 PATCH，顺序 mock 会被它挤掉
      aiSession.proxyToDevice.mockImplementation(async (daemon, subPath) => {
        if (subPath === '/api/v1/conversations') return { status: 200, json: { id: 'c1' } };
        if (subPath.endsWith('/prompt/async')) return { status: 400, json: { error: 'bad' } };
        return { status: 200, json: {} };
      });
      const r = await mod.generateDraftViaAI({}, '59032', fakeAnomaly);
      expect(r.error).toBe('AI_PROMPT_REJECTED');
    });

    it('成功路径：建会话→发 prompt→轮询得到合法草案', async () => {
      shenma.getValidToken.mockResolvedValue({ token: '<REDACTED>', baseUrl: 'https://s', daemonId: 'd', row: { workspace_path: '/data/ops' } });
      aiSession.proxyToDevice.mockImplementation(async (daemon, subPath) => {
        if (subPath === '/api/v1/conversations') return { status: 200, json: { id: 'c1' } };
        if (subPath.endsWith('/prompt/async')) return { status: 200, json: { accepted: true } };
        if (subPath.endsWith('/messages')) {
          return { status: 200, json: [ { info: { role: 'assistant' }, parts: [{ type: 'text', text: '```json\n' + JSON.stringify(VALID_DRAFT) + '\n```' }] } ] };
        }
        return { status: 404, json: {} };
      });
      const r = await mod.generateDraftViaAI({}, '59032', fakeAnomaly);
      expect(r.ok).toBe(true);
      expect(r.draft.schema_version).toBe('experience-draft.v2');
    });

    it('模型返回非 JSON → 超时未获合法草案（AI_TIMEOUT）', async () => {
      shenma.getValidToken.mockResolvedValue({ token: '<REDACTED>', baseUrl: 'https://s', daemonId: 'd', row: {} });
      aiSession.proxyToDevice.mockImplementation(async (daemon, subPath) => {
        if (subPath === '/api/v1/conversations') return { status: 200, json: { id: 'c1' } };
        if (subPath.endsWith('/prompt/async')) return { status: 200, json: { accepted: true } };
        if (subPath.endsWith('/messages')) {
          return { status: 200, json: [ { info: { role: 'assistant' }, parts: [{ type: 'text', text: '这不是 JSON' }] } ] };
        }
        return { status: 404, json: {} };
      });
      const r = await mod.generateDraftViaAI({}, '59032', fakeAnomaly);
      expect(r.ok).toBe(false);
      expect(r.error).toBe('AI_TIMEOUT');
    }, 120000);

    it('模型返回非法草案 → AI_DRAFT_INVALID', async () => {
      const bad = { ...VALID_DRAFT, proposed_verdict: 'nope' };
      shenma.getValidToken.mockResolvedValue({ token: '<REDACTED>', baseUrl: 'https://s', daemonId: 'd', row: {} });
      aiSession.proxyToDevice.mockImplementation(async (daemon, subPath) => {
        if (subPath === '/api/v1/conversations') return { status: 200, json: { id: 'c1' } };
        if (subPath.endsWith('/prompt/async')) return { status: 200, json: { accepted: true } };
        if (subPath.endsWith('/messages')) {
          return { status: 200, json: [ { info: { role: 'assistant' }, parts: [{ type: 'text', text: JSON.stringify(bad) }] } ] };
        }
        return { status: 404, json: {} };
      });
      const r = await mod.generateDraftViaAI({}, '59032', fakeAnomaly);
      expect(r.ok).toBe(false);
      expect(r.error).toBe('AI_DRAFT_INVALID');
    });
  });
});
