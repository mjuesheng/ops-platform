/**
 * 专项检查域接口（/api/testclaw/special-checks）。
 *
 * 约定：GET 列表 / POST sync / GET 单条；响应以 success 字段判断，
 * 错误文案 message || error || `HTTP <status>`（与迁移前 scFetch 完全一致）。
 */
import { apiJson, fieldText } from './client';
import type { CheckItem, SpecialCheckMeta } from '../modules/special-check/specialCheckModel';

export const SC_API = '/api/testclaw/special-checks';

export interface SpecialCheckListResponse extends SpecialCheckMeta {
  success?: boolean;
  items?: CheckItem[];
  error?: string;
  message?: string;
}

export interface SpecialCheckSyncResponse {
  success?: boolean;
  stale?: boolean;
  message?: string;
  revision?: string;
  count?: number;
  error?: string;
}

export interface SpecialCheckDetailResponse {
  success?: boolean;
  item?: CheckItem;
  error?: string;
  message?: string;
}

function validate(body: unknown, ok: boolean, status: number): string | null {
  const record = body && typeof body === 'object' ? (body as { success?: boolean }) : {};
  if (ok && record.success) return null;
  return fieldText(body, ['message', 'error']) || `HTTP ${status}`;
}

export function getSpecialChecks(): Promise<SpecialCheckListResponse> {
  return apiJson<SpecialCheckListResponse>(SC_API, { parse: 'json-safe', validate });
}

export function syncSpecialChecks(): Promise<SpecialCheckSyncResponse> {
  return apiJson<SpecialCheckSyncResponse>(`${SC_API}/sync`, {
    method: 'POST',
    parse: 'json-safe',
    validate,
  });
}

export function getSpecialCheckItem(id: string): Promise<SpecialCheckDetailResponse> {
  return apiJson<SpecialCheckDetailResponse>(`${SC_API}/${encodeURIComponent(id)}`, {
    parse: 'json-safe',
    validate,
  });
}
