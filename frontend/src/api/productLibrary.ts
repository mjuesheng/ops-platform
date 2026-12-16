/**
 * 产品知识库域接口（/api/testclaw/product-library）。
 *
 * 约定：GET overview / cards / cards/:kid；响应以 HTTP 状态或 success === false 判错，
 * 错误文案 detail || error || `HTTP <status>`（与迁移前 fetchJson 完全一致）。
 */
import { apiJson, fieldText } from './client';
import type {
  ProductLibraryCard,
  ProductLibraryMeta,
} from '../modules/product-library/productLibraryModel';

export const PL_API = '/api/testclaw/product-library';

export interface ProductLibraryResponse extends ProductLibraryMeta {
  success?: boolean;
  data?: ProductLibraryCard[];
  total?: number;
  card?: ProductLibraryCard;
  error?: string;
  detail?: string;
  message?: string;
}

function validate(body: unknown, ok: boolean, status: number): string | null {
  const record = body && typeof body === 'object' ? (body as { success?: boolean }) : {};
  if (ok && record.success !== false) return null;
  return fieldText(body, ['detail', 'error']) || `HTTP ${status}`;
}

export function getProductLibraryOverview(): Promise<ProductLibraryResponse> {
  return apiJson<ProductLibraryResponse>(`${PL_API}/overview`, { parse: 'json-safe', validate });
}

export function getProductLibraryCards(query: URLSearchParams): Promise<ProductLibraryResponse> {
  return apiJson<ProductLibraryResponse>(`${PL_API}/cards?${query.toString()}`, {
    parse: 'json-safe',
    validate,
  });
}

export function getProductLibraryCard(kid: string): Promise<ProductLibraryResponse> {
  return apiJson<ProductLibraryResponse>(`${PL_API}/cards/${encodeURIComponent(kid)}`, {
    parse: 'json-safe',
    validate,
  });
}
