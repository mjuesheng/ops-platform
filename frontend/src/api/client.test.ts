/**
 * 统一请求层核心测试：base path、查询串、请求体、凭据、校验、解析、超时与外部中止。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  TIMEOUT_MESSAGE,
  apiBase,
  apiFetch,
  apiJson,
  apiUrl,
  fieldText,
} from './client';

type JsonResponse = { ok: boolean; status: number; json: () => Promise<unknown> };

function response(body: unknown, ok = true, status = 200): JsonResponse {
  return { ok, status, json: async () => body };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  delete window.__OPS_BASE__;
  fetchMock = vi.fn(() => Promise.resolve(response({ ok: true })));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete window.__OPS_BASE__;
});

describe('apiBase / apiUrl', () => {
  it('本地与单测环境不加前缀，保留原始路径', () => {
    expect(apiBase()).toBe('');
    expect(apiUrl('/api/testclaw/items')).toBe('/api/testclaw/items');
  });

  it('部署在子路径时自动补 base path，不重复补、不影响非业务路径', () => {
    window.__OPS_BASE__ = '/test/';
    expect(apiBase()).toBe('/test');
    expect(apiUrl('/api/items')).toBe('/test/api/items');
    expect(apiUrl('/test/api/items')).toBe('/test/api/items');
    expect(apiUrl('/reports/a.csv')).toBe('/test/reports/a.csv');
    expect(apiUrl('/static/logo.png')).toBe('/static/logo.png');
    expect(apiUrl('/apiary')).toBe('/apiary');
  });

  it('查询参数按插入顺序拼接并跳过 null/undefined', () => {
    expect(apiUrl('/api/x', { page: 2, limit: 20, search: undefined, empty: '', off: false })).toBe(
      '/api/x?page=2&limit=20&empty=&off=false',
    );
    expect(apiUrl('/api/x?limit=6', { page: 1 })).toBe('/api/x?limit=6&page=1');
    expect(apiUrl('/api/x', new URLSearchParams({ a: '1', b: '2' }))).toBe('/api/x?a=1&b=2');
    expect(apiUrl('/api/x', {})).toBe('/api/x');
  });

  it('fieldText 按顺序取第一个非空字符串字段', () => {
    expect(fieldText({ a: ' ', b: 'boom', c: 'x' }, ['a', 'b', 'c'])).toBe('boom');
    expect(fieldText({ a: 1 }, ['a'])).toBeNull();
    expect(fieldText(null, ['a'])).toBeNull();
    expect(fieldText([{ a: 'x' }], ['a'])).toBeNull();
  });
});

describe('apiJson · 请求构建', () => {
  it('GET 默认只带 same-origin 凭据，返回解析后的 JSON', async () => {
    fetchMock.mockReturnValueOnce(Promise.resolve(response({ success: true, n: 1 })));
    const body = await apiJson<{ success: boolean; n: number }>('/api/x', { query: { q: 'a' } });

    expect(body).toEqual({ success: true, n: 1 });
    expect(fetchMock).toHaveBeenCalledWith('/api/x?q=a', { credentials: 'same-origin' });
  });

  it('POST 普通对象自动 JSON 序列化并补 Content-Type，保留调用方 headers', async () => {
    await apiJson('/api/x', { method: 'POST', body: { a: 1 }, headers: { 'X-Trace': 't' } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

    expect(url).toBe('/api/x');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.headers).toEqual({ 'X-Trace': 't', 'Content-Type': 'application/json' });
    expect(init.body).toBe('{"a":1}');
  });

  it('调用方已带 Content-Type 时不覆盖，数组同样 JSON 序列化', async () => {
    await apiJson('/api/x', {
      method: 'PUT',
      body: [{ a: 1 }],
      headers: { 'content-type': 'application/merge-patch+json' },
    });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.headers).toEqual({ 'content-type': 'application/merge-patch+json' });
    expect(init.body).toBe('[{"a":1}]');
  });

  it('FormData 原样传递且不自动加 Content-Type（浏览器自行生成 boundary）', async () => {
    const form = new FormData();
    form.append('version', '7.0.0');
    await apiJson('/api/upload', { method: 'POST', body: form, headers: { 'x-platform-product': 'acg' } });
    const init = fetchMock.mock.calls[0][1] as RequestInit;

    expect(init.body).toBe(form);
    expect(init.headers).toEqual({ 'x-platform-product': 'acg' });
  });

  it('透传外部 AbortSignal', async () => {
    const controller = new AbortController();
    await apiJson('/api/x', { signal: controller.signal });
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal).toBe(controller.signal);
  });
});

describe('apiJson · 校验与错误', () => {
  it('validate 收到 (body, ok, status)，返回文案时抛 ApiError 并携带状态与响应体', async () => {
    fetchMock.mockReturnValueOnce(Promise.resolve(response({ error: '业务失败' }, true, 200)));
    const validate = vi.fn((body: unknown, ok: boolean, status: number) => {
      expect(ok).toBe(true);
      expect(status).toBe(200);
      return (body as { error?: string }).error ?? null;
    });

    await expect(apiJson('/api/x', { validate })).rejects.toMatchObject({
      name: 'ApiError',
      message: '业务失败',
      status: 200,
      payload: { error: '业务失败' },
    });
    expect(validate).toHaveBeenCalledTimes(1);
  });

  it('validate 返回 null 时正常返回 body（即使 HTTP 非 2xx）', async () => {
    fetchMock.mockReturnValueOnce(Promise.resolve(response({ detail: 'x' }, false, 404)));
    await expect(apiJson('/api/x', { validate: () => null })).resolves.toEqual({ detail: 'x' });
  });

  it('未传 validate 时按 HTTP 状态判错：优先取服务端错误字段，否则 HTTP <status>', async () => {
    fetchMock.mockReturnValueOnce(Promise.resolve(response({ message: 'm', error: 'e' }, false, 500)));
    await expect(apiJson('/api/x')).rejects.toMatchObject({ message: 'm', status: 500 });

    fetchMock.mockReturnValueOnce(Promise.resolve(response({ detail: 'd' }, false, 503)));
    await expect(apiJson('/api/x')).rejects.toMatchObject({ message: 'd', status: 503 });

    fetchMock.mockReturnValueOnce(Promise.resolve(response({}, false, 502)));
    const error = await apiJson('/api/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ message: 'HTTP 502', status: 502 });
  });

  it('未传 validate 且 HTTP 2xx 时不做业务 success 判断（保持旧行为）', async () => {
    fetchMock.mockReturnValueOnce(Promise.resolve(response({ success: false, error: 'x' })));
    await expect(apiJson('/api/x')).resolves.toEqual({ success: false, error: 'x' });
  });

  it('parse=json-safe 时 JSON 解析失败回退 {}；默认严格解析会抛错', async () => {
    const badJson = { ok: true, status: 200, json: () => Promise.reject(new SyntaxError('bad json')) };
    fetchMock.mockReturnValueOnce(Promise.resolve(badJson));
    await expect(apiJson('/api/x', { parse: 'json-safe' })).resolves.toEqual({});

    fetchMock.mockReturnValueOnce(Promise.resolve(badJson));
    await expect(apiJson('/api/x')).rejects.toThrow('bad json');
  });
});

describe('apiJson · 超时与中止', () => {
  it('timeoutMs 到期中止请求并抛 ApiError（请求超时）', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      });
    }));

    const promise = apiJson('/api/slow', { timeoutMs: 50 });
    const assertion = expect(promise).rejects.toMatchObject({
      name: 'ApiError',
      message: TIMEOUT_MESSAGE,
      status: 0,
    });
    await vi.advanceTimersByTimeAsync(60);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('外部 signal 中止时原样抛出 AbortError（不误报超时）', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      });
    }));

    const promise = apiJson('/api/slow', { signal: controller.signal, timeoutMs: 1000 });
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('请求结束后清理超时定时器', async () => {
    vi.useFakeTimers();
    fetchMock.mockReturnValueOnce(Promise.resolve(response({ ok: true })));
    await apiJson('/api/x', { timeoutMs: 1000 });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('apiFetch · 原始响应', () => {
  it('返回原始 Response，不解析 JSON、不做业务校验', async () => {
    const raw = response({ error: 'x' }, false, 500);
    fetchMock.mockReturnValueOnce(Promise.resolve(raw));
    const result = await apiFetch('/api/ai/chat/stream');
    expect(result).toBe(raw);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('拼接 base path 与查询串，透传方法、请求头、JSON 请求体与凭据', async () => {
    window.__OPS_BASE__ = '/test';
    fetchMock.mockReturnValueOnce(Promise.resolve(response({})));
    await apiFetch('/api/ai/sessions/events', {
      method: 'POST',
      query: { session_id: 'cid-1', platform_product: 'hci' },
      body: { parts: [{ type: 'text', text: 'hi' }] },
      headers: { 'X-Custom': '1' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/test/api/ai/sessions/events?session_id=cid-1&platform_product=hci');
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Custom': '1', 'Content-Type': 'application/json' },
    });
    expect(init.body).toBe(JSON.stringify({ parts: [{ type: 'text', text: 'hi' }] }));
  });
});
