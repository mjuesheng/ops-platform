/**
 * shenma 运行时绑定模块单元测试
 * 重点覆盖纯逻辑：JWT 解码、设备解析、工作空间幂等 ensure
 */
jest.mock('../../Service/api_server/modules/ssh', () => ({
  execCommand: jest.fn()
}));

const { execCommand } = require('../../Service/api_server/modules/ssh');

const shenma = require('../../Service/dfx_platform/shenma');

function makeTokenWithExp(expSeconds) {
  const payload = Buffer.from(JSON.stringify({ id: '59032', exp: expSeconds })).toString('base64url');
  return `h.${payload}.s`;
}

function makeTokenPool(row, updates = []) {
  return {
    query: jest.fn(async (sql, params) => {
      if (/^\s*SELECT/i.test(sql)) return [[row]];
      if (/^\s*UPDATE/i.test(sql)) {
        updates.push(params);
        return [{}];
      }
      return [{}];
    }),
  };
}

describe('getValidToken 刷新策略', () => {
  const NOW = Date.now();
  const baseRow = {
    employee_id: '59032',
    shenma_token: 'tok-old',
    shenma_refresh_token: 'ref-old',
    token_state: 'st',
    base_url: 'https://shenma.example.com',
    workspace_id: null,
  };

  afterEach(() => jest.clearAllMocks());

  it('token 还有 1 小时有效期时不刷新', async () => {
    const spy = jest.spyOn(shenma, 'shenmaRequest');
    const pool = makeTokenPool({
      ...baseRow,
      token_expiry_at: new Date(NOW + 60 * 60 * 1000),
    });
    const got = await shenma.getValidToken(pool, '59032');
    expect(got.token).toBe('tok-old');
    expect(spy).not.toHaveBeenCalled();
  });

  it('刷新失败但 token 尚未过期时继续使用旧 token', async () => {
    jest.spyOn(shenma, 'shenmaRequest').mockResolvedValue({ status: 401, json: {} });
    const updates = [];
    const pool = makeTokenPool({
      ...baseRow,
      token_expiry_at: new Date(NOW + 2 * 60 * 1000),
    }, updates);
    const got = await shenma.getValidToken(pool, '59032');
    expect(got.token).toBe('tok-old');
    expect(updates).toHaveLength(0);
  });

  it('刷新失败且 token 已过期时返回 null', async () => {
    jest.spyOn(shenma, 'shenmaRequest').mockResolvedValue({ status: 401, json: {} });
    const pool = makeTokenPool({
      ...baseRow,
      token_expiry_at: new Date(NOW - 60 * 1000),
    });
    expect(await shenma.getValidToken(pool, '59032')).toBeNull();
  });

  it('并发请求只发起一次刷新，双方都拿到新 token', async () => {
    const newToken = makeTokenWithExp(Math.floor(NOW / 1000) + 3600);
    let release;
    const calls = [];
    jest.spyOn(shenma, 'shenmaRequest').mockImplementation(() => {
      calls.push(1);
      return new Promise(resolve => {
        release = () => resolve({
          status: 200,
          json: { data: { access_token: newToken, refresh_token: 'ref-new', state: 'st2' } },
        });
      });
    });
    const pool = makeTokenPool({
      ...baseRow,
      token_expiry_at: new Date(NOW + 60 * 1000),
    });

    const p1 = shenma.getValidToken(pool, '59032');
    const p2 = shenma.getValidToken(pool, '59032');
    await new Promise(r => setTimeout(r, 10));
    release();
    const [a, b] = await Promise.all([p1, p2]);

    expect(calls).toHaveLength(1);
    expect(a.token).toBe(newToken);
    expect(b.token).toBe(newToken);
  });
});

describe('shenma 模块', () => {
  afterEach(() => jest.clearAllMocks());

  describe('decodeJwtPayload', () => {
    it('应解码出 payload 字段', () => {
      // payload = {"id":"59032","sub":"abc","exp":2000000000}
      const payload = Buffer.from(JSON.stringify({ id: '59032', sub: 'abc', exp: 2000000000 })).toString('base64url');
      const token = `header.${payload}.sig`;
      const decoded = shenma.decodeJwtPayload(token);
      expect(decoded.id).toBe('59032');
      expect(decoded.sub).toBe('abc');
      expect(decoded.exp).toBe(2000000000);
    });

    it('非法 token 返回 null', () => {
      expect(shenma.decodeJwtPayload('not-a-jwt')).toBeNull();
      expect(shenma.decodeJwtPayload('')).toBeNull();
      expect(shenma.decodeJwtPayload(null)).toBeNull();
    });
  });

  describe('resolveDevice', () => {
    it('按长 daemon_id 匹配返回短 id 设备', async () => {
      jest.spyOn(shenma, 'shenmaRequest').mockResolvedValue({
        status: 200,
        json: { devices: [
          { id: 'short-a', deviceId: 'long-a', displayName: 'host-a' },
          { id: 'short-b', deviceId: 'long-b', displayName: 'host-b' }
        ] }
      });
      const dev = await shenma.resolveDevice('tok', 'long-b');
      expect(dev.id).toBe('short-b');
      expect(dev.displayName).toBe('host-b');
    });

    it('无匹配返回 null', async () => {
      jest.spyOn(shenma, 'shenmaRequest').mockResolvedValue({ status: 200, json: { devices: [] } });
      expect(await shenma.resolveDevice('tok', 'nope')).toBeNull();
    });
  });

  describe('ensureWorkspace 幂等', () => {
    it('已存在（name+deviceId 命中）→ 复用，不创建', async () => {
      const spy = jest.spyOn(shenma, 'shenmaRequest').mockResolvedValue({
        status: 200,
        json: { workspaces: [
          { id: 'ws-old', name: 'dfx_env_ops', deviceId: 'dev-1', directories: [{ path: '/data/ops' }] }
        ] }
      });
      const ws = await shenma.ensureWorkspace('tok', 'dev-1', 'dfx_env_ops', '/data/ops');
      expect(ws.id).toBe('ws-old');
      expect(ws.created).toBe(false);
      // 只调了一次 GET，没有 POST
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][1].method || 'GET').toBe('GET');
    });

    it('不存在 → 创建', async () => {
      const spy = jest.spyOn(shenma, 'shenmaRequest').mockImplementation(async (path, opts) => {
        if (opts && opts.method === 'POST') {
          return { status: 201, json: { workspace: { id: 'ws-new', name: 'dfx_env_ops' } } };
        }
        return { status: 200, json: { workspaces: [] } };
      });
      const ws = await shenma.ensureWorkspace('tok', 'dev-1', 'dfx_env_ops', '/data/ops');
      expect(ws.id).toBe('ws-new');
      expect(ws.created).toBe(true);
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it('创建返回 409 → 重查当复用', async () => {
      let getCount = 0;
      jest.spyOn(shenma, 'shenmaRequest').mockImplementation(async (path, opts) => {
        if (opts && opts.method === 'POST') {
          return { status: 409, json: { error: 'workspace name already exists' } };
        }
        getCount += 1;
        return {
          status: 200,
          json: { workspaces: getCount === 1 ? [] : [
            { id: 'ws-race', name: 'dfx_env_ops', deviceId: 'dev-1', directories: [{ path: '/data/ops' }] }
          ] }
        };
      });
      const ws = await shenma.ensureWorkspace('tok', 'dev-1', 'dfx_env_ops', '/data/ops');
      expect(ws.id).toBe('ws-race');
      expect(ws.created).toBe(false);
    });

    it('同名但设备短 id 变了（设备重装）→ 复用唯一同名工作空间', async () => {
      const spy = jest.spyOn(shenma, 'shenmaRequest').mockImplementation(async (path, opts) => {
        if (opts && opts.method === 'POST') {
          return { status: 409, json: { error: 'workspace name already exists' } };
        }
        return { status: 200, json: { workspaces: [
          { id: 'ws-dev1', name: 'dfx_env_ops', deviceId: 'old-dev', directories: [{ path: '/data/ops' }] }
        ] } };
      });
      const ws = await shenma.ensureWorkspace('tok', 'new-dev', 'dfx_env_ops', '/data/ops');
      expect(ws.id).toBe('ws-dev1');
      expect(ws.created).toBe(false);
      expect(ws.reusedStaleDevice).toBe(true);
      // 不再白跑一次必然 409 的创建
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('同名工作空间不止一个 → 不猜，走创建', async () => {
      const spy = jest.spyOn(shenma, 'shenmaRequest').mockImplementation(async (path, opts) => {
        if (opts && opts.method === 'POST') {
          return { status: 201, json: { workspace: { id: 'ws-dev2', name: 'dfx_env_ops' } } };
        }
        return { status: 200, json: { workspaces: [
          { id: 'ws-a', name: 'dfx_env_ops', deviceId: 'dev-a', directories: [] },
          { id: 'ws-b', name: 'dfx_env_ops', deviceId: 'dev-b', directories: [] }
        ] } };
      });
      const ws = await shenma.ensureWorkspace('tok', 'dev-2', 'dfx_env_ops', '/data/ops');
      expect(ws.id).toBe('ws-dev2');
      expect(ws.created).toBe(true);
      expect(spy).toHaveBeenCalledTimes(2);
    });
  });

  describe('ensureWorkspaceDir 工作空间目录实体化', () => {
    it('mkdir 成功 → ok', async () => {
      execCommand.mockResolvedValue({ output: 'OK\n', error: null, code: 0 });
      const r = await shenma.ensureWorkspaceDir('10.0.0.9', 'pw', '/config/data/ops');
      expect(r.ok).toBe(true);
      expect(r.path).toBe('/config/data/ops');
      expect(execCommand.mock.calls[0][3]).toContain('mkdir -p /config/data/ops');
      expect(execCommand.mock.calls[0][3]).toContain('test -d /config/data/ops');
    });

    it('mkdir 失败 → ok=false 并带回原因', async () => {
      execCommand.mockResolvedValue({ output: '', error: 'Permission denied', code: 1 });
      const r = await shenma.ensureWorkspaceDir('10.0.0.9', 'pw', '/config/data/ops');
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(/Permission denied/);
    });

    it('SSH 抛异常 → 不抛出，转成 ok=false', async () => {
      execCommand.mockRejectedValue(new Error('connect timeout'));
      const r = await shenma.ensureWorkspaceDir('10.0.0.9', 'pw', '/config/data/ops');
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(/connect timeout/);
    });

    it('未配置目录 → 直接失败，不发起 SSH', async () => {
      execCommand.mockClear();
      const r = await shenma.ensureWorkspaceDir('10.0.0.9', 'pw', '');
      expect(r.ok).toBe(false);
      expect(execCommand).not.toHaveBeenCalled();
    });
  });

  // 初始化此前只验证「绑定成立」：读 auth.json / device_v2.json 走 SSH 直连机器，
  // 查设备表 / 建工作空间是 shenma 管理接口，都不要求设备连着 shenma。
  // 于是设备掉线时这一路全绿，写下一个 init_status='ok' 的假状态，
  // 而会话走 device/<daemon>/proxy 才暴露 device not connected。
  // probeDeviceOnline 就是补上的那一步。
  describe('probeDeviceOnline 设备真在线探测', () => {
    const DAEMON = 'daemon-abc';

    it('代理返回 200 → 在线', async () => {
      const spy = jest.spyOn(shenma, 'shenmaRequest')
        .mockResolvedValue({ status: 200, json: { data: [] }, text: '' });
      const r = await shenma.probeDeviceOnline('tk', DAEMON);
      expect(r.ok).toBe(true);
      expect(r.message).toBe('');
      // 必须打设备代理路径，而不是设备表：表里有记录不等于设备连着
      expect(spy.mock.calls[0][0]).toContain(`/device/${DAEMON}/proxy/`);
    });

    it('device not connected → 判离线，并给出可操作的提示', async () => {
      jest.spyOn(shenma, 'shenmaRequest').mockResolvedValue({
        status: 404, json: { error: 'device not connected' }, text: '',
      });
      const r = await shenma.probeDeviceOnline('tk', DAEMON);
      expect(r.ok).toBe(false);
      expect(r.code).toBe('DEVICE_OFFLINE');
      expect(r.message).toContain('未连线');
      // 要告诉人往哪查，而不是只说"失败"
      expect(r.message).toContain('agent');
    });

    it('HTTP 5xx 不当成可用（宁可让人去查，也不给假绿）', async () => {
      jest.spyOn(shenma, 'shenmaRequest').mockResolvedValue({
        status: 502, json: {}, text: 'bad gateway',
      });
      const r = await shenma.probeDeviceOnline('tk', DAEMON);
      expect(r.ok).toBe(false);
      expect(r.code).toBe('DEVICE_PROBE_FAILED');
      expect(r.message).toContain('502');
    });

    it('网络异常不抛，转成探测失败', async () => {
      jest.spyOn(shenma, 'shenmaRequest').mockRejectedValue(new Error('ECONNRESET'));
      const r = await shenma.probeDeviceOnline('tk', DAEMON);
      expect(r.ok).toBe(false);
      expect(r.code).toBe('DEVICE_PROBE_ERROR');
      expect(r.message).toContain('ECONNRESET');
    });

    it('body 里带 device not connected 时，非 404 也认作离线', async () => {
      jest.spyOn(shenma, 'shenmaRequest').mockResolvedValue({
        status: 503, json: { error: 'Device Not Connected' }, text: '',
      });
      const r = await shenma.probeDeviceOnline('tk', DAEMON);
      expect(r.code).toBe('DEVICE_OFFLINE');
    });
  });

  describe('setWorkspaceAutoAccept', () => {
    it('PUT 工作空间，只写 settings.autoAccept', async () => {
      const spy = jest.spyOn(shenma, 'shenmaRequest').mockResolvedValue({ status: 200, json: {} });
      const r = await shenma.setWorkspaceAutoAccept('tk', 'ws-1', true);
      expect(r.ok).toBe(true);
      expect(spy).toHaveBeenCalledWith('/cloud-api/api/workspaces/ws-1', expect.objectContaining({
        method: 'PUT',
        token: 'tk',
        body: { settings: { autoAccept: true } },
      }));
    });

    it('接口失败不抛异常，返回 ok:false', async () => {
      jest.spyOn(shenma, 'shenmaRequest').mockResolvedValue({ status: 500, json: {} });
      const r = await shenma.setWorkspaceAutoAccept('tk', 'ws-1', true);
      expect(r.ok).toBe(false);
      expect(r.status).toBe(500);
    });
  });
});

describe('readAuthJson 多副本选择', () => {
    beforeEach(() => { execCommand.mockReset(); });

    test('同一台机器两份 auth.json 时取 exp 最新的', async () => {
        const now = Math.floor(Date.now() / 1000);
        const oldTok = makeTokenWithExp(now - 86400);
        const newTok = makeTokenWithExp(now + 86400);
        execCommand.mockImplementation(async (ip, user, pw, cmd) => {
            if (cmd.includes('/config/')) {
                return { code: 0, output: JSON.stringify({ access_token: oldTok, refresh_token: 'r-old' }) };
            }
            if (cmd.includes('/root/')) {
                return { code: 0, output: JSON.stringify({ access_token: newTok, refresh_token: 'r-new' }) };
            }
            return { code: 0, output: '' };
        });
        const r = await shenma.readAuthJson('10.0.0.9', 'pw');
        expect(r.path).toBe('/root/.costrict/share/auth.json');
        expect(r.data.refresh_token).toBe('r-new');
    });

    test('只有一份时用它', async () => {
        execCommand.mockImplementation(async (ip, user, pw, cmd) => (cmd.includes('/config/')
            ? { code: 0, output: JSON.stringify({ access_token: makeTokenWithExp(1) }) }
            : { code: 1, output: '' }));
        const r = await shenma.readAuthJson('10.0.0.9', 'pw');
        expect(r.path).toBe('/config/.costrict/share/auth.json');
    });

    test('都没有时返回空', async () => {
        execCommand.mockResolvedValue({ code: 1, output: '' });
        const r = await shenma.readAuthJson('10.0.0.9', 'pw');
        expect(r).toEqual({ data: null, path: null });
    });
});
