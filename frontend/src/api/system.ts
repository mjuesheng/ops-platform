/**
 * 外壳与平台归属接口：/api/system-info 与 /api/platform-products/*。
 *
 * 归属接口保持旧口径：只按 HTTP 状态判错，错误文案 error || 默认（请求失败）；
 * system-info 仅用于调试环境标记，不因非 2xx 中断（与旧实现一致）。
 */
import { apiJson, fieldText } from './client';

export interface SystemInfo {
  isProduction?: boolean;
  [key: string]: unknown;
}

export interface OwnershipAssignmentItem {
  id: number;
  env_key: string;
  cluster_ip: string | null;
  platform_product_code: string | null;
  [key: string]: unknown;
}

const PLATFORM_PRODUCTS_API = '/api/platform-products';

function ownershipValidate(body: unknown, ok: boolean): string | null {
  if (ok) return null;
  return fieldText(body, ['error']) || '请求失败';
}

export function getSystemInfo(): Promise<SystemInfo> {
  return apiJson<SystemInfo>('/api/system-info', { parse: 'json-safe', validate: () => null });
}

export function getOwnershipAssignments(): Promise<{ items: OwnershipAssignmentItem[] }> {
  return apiJson<{ items: OwnershipAssignmentItem[] }>(`${PLATFORM_PRODUCTS_API}/assignments`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' },
    validate: ownershipValidate,
  });
}

export function updateOwnershipAssignment(
  id: number,
  code: string | null,
  previous: string | null,
): Promise<{ code: string | null }> {
  return apiJson<{ code: string | null }>(`${PLATFORM_PRODUCTS_API}/assignments/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: { code, previous },
    validate: ownershipValidate,
  });
}

export function syncOwnershipAssignments(): Promise<{ assigned: number; remaining: number }> {
  return apiJson<{ assigned: number; remaining: number }>(`${PLATFORM_PRODUCTS_API}/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: {},
    validate: ownershipValidate,
  });
}
