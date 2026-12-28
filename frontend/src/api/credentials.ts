/**
 * GitLab 凭据（Token）接口层。
 *
 * 职责：封装 POST /api/credentials（保存）与 GET /api/credentials/resolve（按地址解析）：
 * 供 Issue 弹窗、流水线页面与设置页统一调用；凭据保存在服务端，按当前登录人隔离。
 * 约定：
 *  - host 传完整地址（保留协议/端口/路径），由后端 normHost 归一化，前端不截成 hostname；
 *  - 解析接口 404/失败返回 null；
 *  - 保存接口只有 HTTP 2xx 且 success===true 才算成功，否则抛出响应里的中文提示。
 */
import { apiJson, fieldText } from './client';

export interface CredentialResponse {
  success?: boolean;
  error?: string;
  message?: string;
  [key: string]: unknown;
}

export interface ResolveCredentialResult {
  secret?: string;
  [key: string]: unknown;
}

/**
 * 凭据地址：保留协议/端口/路径，后端 normHost 会统一归一化；
 * 纯域名保存时由后端返回 NO_SCHEME 提示，不能在前端截成 hostname。
 */
function credentialHost(baseUrl: string): string {
  return baseUrl.trim();
}

/** 解析服务端保存的凭据 GET /api/credentials/resolve?host=... */
export async function resolveCredentialFromServer(baseUrl: string): Promise<string | null> {
  const host = credentialHost(baseUrl);
  try {
    const result = await apiJson<ResolveCredentialResult>(
      '/api/credentials/resolve',
      { method: 'GET', query: { host }, parse: 'json-safe', validate: () => null },
    );
    return result && result.secret ? String(result.secret) : null;
  } catch {
    return null;
  }
}

/** 保存凭据到服务端 POST /api/credentials */
export async function saveCredentialToServer(baseUrl: string, secret: string): Promise<void> {
  await apiJson<CredentialResponse>('/api/credentials', {
    method: 'POST',
    body: { provider: 'gitlab', host: credentialHost(baseUrl), secret, label: 'default', scope: 'read', is_default: true },
    parse: 'json-safe',
    validate: (body, ok, status) => {
      const data = body as CredentialResponse | null;
      if (ok && data && data.success === true) return null;
      return fieldText(body, ['message', 'error', 'msg', 'detail']) || `保存失败（HTTP ${status}）`;
    },
  });
}
