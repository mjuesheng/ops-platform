/**
 * 前端统一请求层核心。
 *
 * 职责：统一处理 base path（window.__OPS_BASE__，部署在 /test 等子路径时自动加前缀）、
 * 查询串、JSON/FormData 请求体、凭据、响应解析、业务校验（validate 返回错误文案）、
 * 超时（timeoutMs）与外部 AbortSignal。各业务域 API 放在 frontend/src/api/<domain>.ts，
 * 页面只调用域函数，禁止再直接写裸 fetch。
 *
 * 行为约定（与迁移前各页面保持一致）：
 *  - 凭据默认 same-origin；
 *  - 响应默认严格 JSON 解析；旧代码用 `.json().catch(() => ({}))` 的地方显式传 parse: 'json-safe'；
 *  - timeoutMs 仅在 >0 时生效（默认不限时）；
 *  - validate 返回非空字符串表示失败，抛 ApiError（message 即该文案，status/payload 携带响应信息）；
 *    不传 validate 时按 HTTP 状态判断，错误文案取 message/error/msg/detail 或 `HTTP <status>`。
 */

export type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type ApiQueryValue = string | number | boolean | null | undefined;
export type ApiQuery = Record<string, ApiQueryValue> | URLSearchParams;
export type ApiBody = Record<string, unknown> | unknown[] | FormData | URLSearchParams | Blob | string;
export type ApiParseMode = 'json' | 'json-safe';

export interface ApiRequestOptions {
  method?: ApiMethod;
  query?: ApiQuery;
  body?: ApiBody;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** 请求超时毫秒数；仅 >0 时生效，默认不限时（与迁移前行为一致） */
  timeoutMs?: number;
  /** 响应解析：json 解析失败会抛错；json-safe 解析失败回退为 {} */
  parse?: ApiParseMode;
  /** 业务校验：返回错误文案字符串表示失败，返回 null 表示成功；不传时按 HTTP 状态判断 */
  validate?: (body: unknown, ok: boolean, status: number) => string | null;
}

export const TIMEOUT_MESSAGE = '请求超时，请稍后重试';

export class ApiError extends Error {
  readonly status: number;
  readonly payload: unknown;

  constructor(message: string, status: number, payload?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

/** 从响应体对象中按顺序取第一个非空字符串字段。 */
export function fieldText(body: unknown, fields: readonly string[]): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  for (const field of fields) {
    const value = record[field];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

/** 部署前缀（base-path.js 写入 window.__OPS_BASE__；本地/单测为空）。 */
export function apiBase(): string {
  const base = window.__OPS_BASE__;
  return typeof base === 'string' ? base.replace(/\/+$/, '') : '';
}

/** 拼接请求地址：本地业务接口自动补 base path，再追加非空查询参数。 */
export function apiUrl(path: string, query?: ApiQuery): string {
  let url = path;
  const base = apiBase();
  if (base && /^\/(api|reports)(\/|$)/.test(url) && !url.startsWith(base + '/')) {
    url = base + url;
  }
  if (!query) return url;
  const params = query instanceof URLSearchParams ? query : toSearchParams(query);
  const text = params.toString();
  if (!text) return url;
  return url + (url.includes('?') ? '&' : '?') + text;
}

function toSearchParams(query: Record<string, ApiQueryValue>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    params.set(key, String(value));
  }
  return params;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function defaultErrorMessage(body: unknown, status: number): string {
  return fieldText(body, ['message', 'error', 'msg', 'detail']) || `HTTP ${status}`;
}

/** 构造请求地址与 init；apiJson 与 apiFetch 共用，保证序列化/凭据口径一致。 */
function buildRequest(
  path: string,
  options: ApiRequestOptions,
): { url: string; init: RequestInit } {
  const { method, query, body, headers = {}, signal } = options;
  const requestHeaders: Record<string, string> = { ...headers };
  let requestBody: BodyInit | undefined;
  if (body !== undefined) {
    if (isPlainObject(body) || Array.isArray(body)) {
      requestBody = JSON.stringify(body);
      if (!Object.keys(requestHeaders).some((key) => key.toLowerCase() === 'content-type')) {
        requestHeaders['Content-Type'] = 'application/json';
      }
    } else {
      requestBody = body as BodyInit;
    }
  }
  const init: RequestInit = { credentials: 'same-origin' };
  if (method) init.method = method;
  if (requestBody !== undefined) init.body = requestBody;
  if (Object.keys(requestHeaders).length) init.headers = requestHeaders;
  if (signal) init.signal = signal;
  return { url: apiUrl(path, query), init };
}

/**
 * 原始响应请求：供流式（SSE reader）等无法整体 JSON 解析的场景使用。
 * 不做业务校验与超时控制，由调用方判断 response.ok 并自行处理超时。
 */
export function apiFetch(path: string, options: ApiRequestOptions = {}): Promise<Response> {
  const { url, init } = buildRequest(path, options);
  return fetch(url, init);
}

export async function apiJson<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { query, signal, timeoutMs = 0, parse = 'json', validate } = options;

  let timeoutController: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let onExternalAbort: (() => void) | undefined;
  if (timeoutMs > 0) {
    const controller = new AbortController();
    timeoutController = controller;
    if (signal) {
      if (signal.aborted) controller.abort();
      else {
        onExternalAbort = () => controller.abort();
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const requestSignal = timeoutController ? timeoutController.signal : signal;
  const { init } = buildRequest(path, { ...options, signal: requestSignal });

  try {
    const response = await fetch(apiUrl(path, query), init);
    const parsed: unknown = parse === 'json-safe'
      ? await response.json().catch(() => ({}))
      : await response.json();
    const message = validate
      ? validate(parsed, response.ok, response.status)
      : (response.ok ? null : defaultErrorMessage(parsed, response.status));
    if (message) throw new ApiError(message, response.status, parsed);
    return parsed as T;
  } catch (error) {
    // 仅把超时触发的 AbortError 统一为 ApiError；校验/解析错误等不误报为超时（DOMException 不一定继承 Error）
    const aborted = typeof error === 'object' && error !== null
      && (error as { name?: unknown }).name === 'AbortError';
    if (timedOut && aborted) throw new ApiError(TIMEOUT_MESSAGE, 0);
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onExternalAbort) signal.removeEventListener('abort', onExternalAbort);
  }
}
