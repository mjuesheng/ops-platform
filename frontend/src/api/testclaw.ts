/**
 * AI 运维详情页（testclaw-detail）接口层。
 *
 * 职责：为详情页的异常列表、审核/纠正/下发、会话与产物等接口提供统一请求入口，
 * 统一走 api/client 的 apiFetch（自动补 base path、序列化、同源凭据）。
 * 口径：与旧 Web_UI/pages/testclaw-detail.js 一致，不做自动重试/自动抛错，
 * 由调用方按 `ok`/`status`/`data` 判定并保留原有错误提示与 304 等分支。
 */
import { apiFetch, type ApiBody, type ApiQuery, type ApiRequestOptions } from './client';

export interface TcApiResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  data: T;
}

export type TcMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface TcRequestOptions {
  signal?: AbortSignal;
  query?: ApiQuery;
  headers?: Record<string, string>;
}

export async function tcRequest<T = Record<string, unknown>>(
  method: TcMethod,
  path: string,
  body?: unknown,
  options: TcRequestOptions = {},
): Promise<TcApiResult<T>> {
  const init: ApiRequestOptions = {
    method,
    signal: options.signal,
    query: options.query,
    headers: options.headers,
  };
  if (body !== undefined) init.body = body as ApiBody;
  const res = await apiFetch(path, init);
  const raw: unknown = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data: (raw ?? {}) as T };
}

/** 详情页记录 ID 统一转字符串（兼容数字/字符串/空值）。 */
export function tcResultPath(resultId: number | string, suffix = ''): string {
  return `/api/testclaw/results/${encodeURIComponent(String(resultId))}${suffix}`;
}
