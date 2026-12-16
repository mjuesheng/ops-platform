/**
 * 模型库域接口（/api/testclaw/model-library）。
 *
 * 约定：GET 目录 / GET spec?id=；响应以 success 字段判断，错误文案 message || `HTTP <status>`；
 * 目录结构不完整时沿用原提示「服务返回的模型目录不完整，请刷新重试。」。
 */
import { apiJson, fieldText } from './client';
import type { MlCatalog, MlSpec } from '../modules/model-library/modelLibraryModel';

export const ML_API = '/api/testclaw/model-library';

interface ModelEnvelope {
  success?: boolean;
  message?: string;
}

function validate(body: unknown, ok: boolean, status: number): string | null {
  const record = body && typeof body === 'object' ? (body as ModelEnvelope) : {};
  if (ok && record.success) return null;
  return fieldText(body, ['message']) || `HTTP ${status}`;
}

export async function getModelCatalog(signal?: AbortSignal): Promise<MlCatalog> {
  const body = await apiJson<{ data?: MlCatalog }>(ML_API, {
    headers: { Accept: 'application/json' },
    signal,
    validate,
  });
  if (!body.data?.summary || !Array.isArray(body.data.models)) {
    throw new Error('服务返回的模型目录不完整，请刷新重试。');
  }
  return body.data;
}

export async function getModelSpec(id: string, signal?: AbortSignal): Promise<MlSpec | undefined> {
  const body = await apiJson<{ data?: MlSpec }>(`${ML_API}/spec?id=${encodeURIComponent(id)}`, {
    headers: { Accept: 'application/json' },
    signal,
    validate,
  });
  return body.data;
}
