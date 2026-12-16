/**
 * 环境升级域接口（/api/platform-upgrade）。
 *
 * HCI/SCP（UpgradePage）与 ACG（AcgUpgradePage）的响应结构同为 { code, data }，
 * 但错误文案的字段优先顺序/兜底不同，这里按调用方拆成两个入口以保持原口径：
 *  - upgradeApi：msg || error || 「升级请求失败」；
 *  - acgUpgradeApi：error || msg || 「请求失败（HTTP <status>）」；
 *  - uploadUpgradePackage：msg || error || 「上传失败」（JSON 解析失败回退 {}）。
 */
import { apiJson, fieldText, type ApiMethod } from './client';

const UPGRADE_API = '/api/platform-upgrade';

export interface UpgradeEnvelope<T> {
  code?: number | string;
  msg?: string;
  error?: string;
  data?: T;
}

function envelope(body: unknown): UpgradeEnvelope<unknown> {
  return body && typeof body === 'object' ? (body as UpgradeEnvelope<unknown>) : {};
}

function platformValidate(body: unknown, ok: boolean): string | null {
  if (ok && envelope(body).code === 0) return null;
  return fieldText(body, ['msg', 'error']) || '升级请求失败';
}

function acgValidate(body: unknown, ok: boolean, status: number): string | null {
  if (ok && envelope(body).code === 0) return null;
  return fieldText(body, ['error', 'msg']) || `请求失败（HTTP ${status}）`;
}

function uploadValidate(body: unknown, ok: boolean): string | null {
  if (ok && envelope(body).code === 0) return null;
  return fieldText(body, ['msg', 'error']) || '上传失败';
}

export async function upgradeApi<T>(
  product: string,
  path: string,
  method: ApiMethod = 'GET',
  body?: object,
): Promise<T> {
  const result = await apiJson<UpgradeEnvelope<T>>(`${UPGRADE_API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-platform-product': product },
    body: body as Record<string, unknown> | undefined,
    validate: platformValidate,
  });
  return result.data as T;
}

export async function acgUpgradeApi<T>(
  product: string,
  path: string,
  method: ApiMethod = 'GET',
  body?: object,
): Promise<T> {
  const result = await apiJson<UpgradeEnvelope<T>>(`${UPGRADE_API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-platform-product': product },
    body: body as Record<string, unknown> | undefined,
    parse: 'json-safe',
    validate: acgValidate,
  });
  return result.data as T;
}

export async function uploadUpgradePackage(
  product: string,
  file: File,
  version: string,
): Promise<void> {
  const body = new FormData();
  body.append('file', file);
  body.append('version', version);
  await apiJson<UpgradeEnvelope<unknown>>(`${UPGRADE_API}/packages/upload`, {
    method: 'POST',
    headers: { 'x-platform-product': product },
    body,
    parse: 'json-safe',
    validate: uploadValidate,
  });
}
