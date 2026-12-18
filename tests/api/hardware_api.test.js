'use strict';

jest.mock('../../config', () => ({
  loadHardwareApiConfig: jest.fn(() => ({
    base_url: 'http://api.test:80',
    username: 'admin',
    password: 'pwd',
    timeout_ms: 1000,
    cache_ttl_ms: 60000,
    page_size: 2
  }))
}));

const hardwareApi = require('../../Service/export_service/hardware_api');
const config = require('../../config');

function makeJwt(expSeconds) {
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString('base64url');
  return `header.${payload}.sig`;
}

function jsonResponse(data, status = 200) {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  return { ok: status >= 200 && status < 300, status, text: async () => body };
}

function parseUrl(input) {
  return input instanceof URL ? input : new URL(String(input));
}

const TOKEN = makeJwt(Math.floor(Date.now() / 1000) + 3600);

describe('硬件 API 客户端', () => {
  let fetchMock;

  beforeEach(() => {
    hardwareApi.resetCache();
    config.loadHardwareApiConfig.mockReturnValue({
      base_url: 'http://api.test:80',
      username: 'admin',
      password: 'pwd',
      timeout_ms: 1000,
      cache_ttl_ms: 60000,
      page_size: 2
    });
    fetchMock = jest.fn(async (input, options = {}) => {
      const url = parseUrl(input);
      if (url.pathname === '/api/v1/auth/login') {
        return jsonResponse({ access_token: TOKEN, token_type: 'bearer' });
      }
      return jsonResponse({ items: [], total: 0 });
    });
    global.fetch = fetchMock;
  });

  afterAll(() => {
    delete global.fetch;
  });

  function callsTo(pathname) {
    return fetchMock.mock.calls.filter(([input]) => parseUrl(input).pathname === pathname);
  }

  async function flushMicrotasks() {
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
  }

  test('登录一次并缓存 token，数据集请求携带 Bearer 并复用缓存', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = parseUrl(input);
      if (url.pathname === '/api/v1/auth/login') return jsonResponse({ access_token: TOKEN });
      if (url.pathname === '/api/v1/environments') return jsonResponse({ items: [{ id: 1 }], total: 1 });
      return jsonResponse({ items: [], total: 0 });
    });

    const first = await hardwareApi.loadDatasets();
    const second = await hardwareApi.loadDatasets();

    expect(first.environments).toEqual([{ id: 1 }]);
    expect(second.environments).toEqual([{ id: 1 }]);
    expect(callsTo('/api/v1/auth/login')).toHaveLength(1);
    expect(callsTo('/api/v1/environments')).toHaveLength(1);

    const loginCall = callsTo('/api/v1/auth/login')[0];
    expect(loginCall[1].method).toBe('POST');
    expect(loginCall[1].headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(loginCall[1].body).toBe('username=admin&password=pwd');

    const envCall = callsTo('/api/v1/environments')[0];
    expect(envCall[1].headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  test('列表接口按 page_size 分页拉取全部数据', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = parseUrl(input);
      if (url.pathname === '/api/v1/auth/login') return jsonResponse({ access_token: TOKEN });
      if (url.pathname === '/api/v1/environments') {
        const page = url.searchParams.get('page');
        if (page === '1') return jsonResponse({ items: [{ id: 1 }, { id: 2 }], total: 3 });
        return jsonResponse({ items: [{ id: 3 }], total: 3 });
      }
      return jsonResponse({ items: [], total: 0 });
    });

    const datasets = await hardwareApi.loadDatasets();

    expect(datasets.environments.map((e) => e.id)).toEqual([1, 2, 3]);
    const envCalls = callsTo('/api/v1/environments');
    expect(envCalls).toHaveLength(2);
    expect(parseUrl(envCalls[0][0]).searchParams.get('page_size')).toBe('2');
    expect(parseUrl(envCalls[1][0]).searchParams.get('page')).toBe('2');
  });

  test('数据集缓存过期后先返回旧数据并在后台刷新', async () => {
    config.loadHardwareApiConfig.mockReturnValue({
      base_url: 'http://api.test:80',
      username: 'admin',
      password: 'pwd',
      timeout_ms: 1000,
      cache_ttl_ms: 20,
      page_size: 2
    });
    jest.useFakeTimers();
    try {
      let version = 1;
      fetchMock.mockImplementation(async (input) => {
        const url = parseUrl(input);
        if (url.pathname === '/api/v1/auth/login') return jsonResponse({ access_token: TOKEN });
        if (url.pathname === '/api/v1/environments') {
          return jsonResponse({ items: [{ id: version }], total: 1 });
        }
        return jsonResponse({ items: [], total: 0 });
      });

      const first = await hardwareApi.loadDatasets();
      expect(first.environments).toEqual([{ id: 1 }]);

      version = 2;
      jest.advanceTimersByTime(25);
      const second = await hardwareApi.loadDatasets();
      expect(second.environments).toEqual([{ id: 1 }]);

      await flushMicrotasks();
      const third = await hardwareApi.loadDatasets();
      expect(third.environments).toEqual([{ id: 2 }]);
      expect(callsTo('/api/v1/environments')).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });

  test('数据集后台刷新失败时保留旧缓存并在下次请求重试', async () => {
    config.loadHardwareApiConfig.mockReturnValue({
      base_url: 'http://api.test:80',
      username: 'admin',
      password: 'pwd',
      timeout_ms: 1000,
      cache_ttl_ms: 20,
      page_size: 2
    });
    jest.useFakeTimers();
    try {
      let version = 1;
      let failNext = false;
      fetchMock.mockImplementation(async (input) => {
        const url = parseUrl(input);
        if (url.pathname === '/api/v1/auth/login') return jsonResponse({ access_token: TOKEN });
        if (url.pathname === '/api/v1/environments') {
          if (failNext) return jsonResponse({ detail: '刷新失败' }, 500);
          return jsonResponse({ items: [{ id: version }], total: 1 });
        }
        return jsonResponse({ items: [], total: 0 });
      });

      const first = await hardwareApi.loadDatasets();
      expect(first.environments).toEqual([{ id: 1 }]);

      version = 2;
      failNext = true;
      jest.advanceTimersByTime(25);
      const second = await hardwareApi.loadDatasets();
      expect(second.environments).toEqual([{ id: 1 }]);
      await jest.advanceTimersByTimeAsync(2000);
      await flushMicrotasks();

      failNext = false;
      const third = await hardwareApi.loadDatasets();
      expect(third.environments).toEqual([{ id: 1 }]);
      await flushMicrotasks();

      const fourth = await hardwareApi.loadDatasets();
      expect(fourth.environments).toEqual([{ id: 2 }]);
      expect(callsTo('/api/v1/environments')).toHaveLength(5);
    } finally {
      jest.useRealTimers();
    }
  });

  test('401 时清除 token 重新登录并重试一次', async () => {
    let envAttempts = 0;
    const secondToken = makeJwt(Math.floor(Date.now() / 1000) + 7200);
    fetchMock.mockImplementation(async (input) => {
      const url = parseUrl(input);
      if (url.pathname === '/api/v1/auth/login') {
        return jsonResponse({ access_token: envAttempts === 0 ? TOKEN : secondToken });
      }
      if (url.pathname === '/api/v1/environments') {
        envAttempts += 1;
        if (envAttempts === 1) return jsonResponse({ detail: 'token expired' }, 401);
        return jsonResponse({ items: [{ id: 9 }], total: 1 });
      }
      return jsonResponse({ items: [], total: 0 });
    });

    const datasets = await hardwareApi.loadDatasets();

    expect(datasets.environments).toEqual([{ id: 9 }]);
    expect(callsTo('/api/v1/auth/login')).toHaveLength(2);
    expect(callsTo('/api/v1/environments')).toHaveLength(2);
  });

  test('接口失败抛出含 HTTP 状态与 detail 的错误', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = parseUrl(input);
      if (url.pathname === '/api/v1/auth/login') return jsonResponse({ access_token: TOKEN });
      if (url.pathname === '/api/v1/external-storages') return jsonResponse({ detail: 'boom' }, 500);
      return jsonResponse({ items: [], total: 0 });
    });

    await expect(hardwareApi.fetchExternalStorages()).rejects.toThrow(/HTTP 500/);
    await expect(hardwareApi.fetchExternalStorages()).rejects.toThrow(/boom/);
  });

  test('登录响应缺少 access_token 时报错', async () => {
    fetchMock.mockImplementation(async () => jsonResponse({}));

    await expect(hardwareApi.fetchExternalStorages()).rejects.toThrow(/缺少 access_token/);
  });

  test('请求超时转换为中文超时错误', async () => {
    fetchMock.mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }));

    await expect(hardwareApi.fetchExternalStorages()).rejects.toThrow(/请求超时/);
  });

  test('响应体读取超时同样转换为中文超时错误', async () => {
    fetchMock.mockImplementation(async (input, options = {}) => {
      const url = parseUrl(input);
      if (url.pathname === '/api/v1/auth/login') return jsonResponse({ access_token: TOKEN });
      return {
        ok: true,
        status: 200,
        text: () => new Promise((_, reject) => {
          options.signal.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        })
      };
    });

    await expect(hardwareApi.fetchExternalStorages()).rejects.toThrow(/请求超时/);
  });

  test('服务器组件按字段裁剪并在缓存期内复用', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = parseUrl(input);
      if (url.pathname === '/api/v1/auth/login') return jsonResponse({ access_token: TOKEN });
      if (url.pathname === '/api/v1/servers/201/components') {
        return jsonResponse({ server_id: 201, components: { cpu: [{ id: 1 }], nic: 'bad', disk: [{ id: 2 }] } });
      }
      return jsonResponse({ items: [], total: 0 });
    });

    const first = await hardwareApi.fetchServerComponents(201);
    const second = await hardwareApi.fetchServerComponents('201');

    expect(first).toEqual({
      cpu: [{ id: 1 }],
      memory: [],
      disk: [{ id: 2 }],
      nic: [],
      gpu: [],
      hba: [],
      power: [],
      raid: [],
      ex_storage: []
    });
    expect(second).toBe(first);
    expect(callsTo('/api/v1/servers/201/components')).toHaveLength(1);
  });

  test('updateEnvironment 发送 PATCH JSON 并清空数据集缓存', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = parseUrl(input);
      if (url.pathname === '/api/v1/auth/login') return jsonResponse({ access_token: TOKEN });
      if (url.pathname === '/api/v1/environments') return jsonResponse({ items: [{ id: 1 }], total: 1 });
      if (url.pathname === '/api/v1/environments/7') return jsonResponse({ id: 7, purpose: 'x' });
      return jsonResponse({ items: [], total: 0 });
    });

    await hardwareApi.loadDatasets();
    const result = await hardwareApi.updateEnvironment(7, { purpose: 'x' });
    await hardwareApi.loadDatasets();

    expect(result).toEqual({ id: 7, purpose: 'x' });
    const patchCall = callsTo('/api/v1/environments/7')[0];
    expect(patchCall[1].method).toBe('PATCH');
    expect(patchCall[1].headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(patchCall[1].body)).toEqual({ purpose: 'x' });
    expect(callsTo('/api/v1/environments')).toHaveLength(2);
    expect(callsTo('/api/v1/auth/login')).toHaveLength(1);
  });

  test('resetCache 后重新登录', async () => {
    await hardwareApi.fetchExternalStorages();
    hardwareApi.resetCache();
    await hardwareApi.fetchExternalStorages();

    expect(callsTo('/api/v1/auth/login')).toHaveLength(2);
  });

  test('外部存储接口分页拉取', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = parseUrl(input);
      if (url.pathname === '/api/v1/auth/login') return jsonResponse({ access_token: TOKEN });
      if (url.pathname === '/api/v1/external-storages') {
        const page = url.searchParams.get('page');
        if (page === '1') return jsonResponse({ items: [{ id: 1 }, { id: 2 }], total: 3 });
        return jsonResponse({ items: [{ id: 3 }], total: 3 });
      }
      return jsonResponse({ items: [], total: 0 });
    });

    const items = await hardwareApi.fetchExternalStorages();
    expect(items.map((s) => s.id)).toEqual([1, 2, 3]);
  });
});
