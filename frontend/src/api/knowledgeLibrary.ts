/**
 * 知识库（运维经验库）域接口（/api/testclaw/experience-library）。
 *
 * 只读：files / file / ids / search / stats / commits。行为与迁移前一致：
 *  - files / search / stats / commits 以 success 字段判断，错误码经 describeElError 翻译；
 *  - 单文件读取错误直接取 error 字段，缺省「读取失败」；
 *  - ids 索引接口不因 success=false 抛错，失败由页面回退全文搜索兜底。
 */
import { apiJson, fieldText } from './client';
import type {
  ExperienceCommit,
  ExperienceFileTree,
  ExperienceSearchResponse,
  ExperienceStats,
} from '../modules/knowledge-library/knowledgeLibraryModel';

export const KL_API = '/api/testclaw/experience-library';

/** 把经验库接口错误码翻成使用者能看懂的话（原来在 knowledgeLibraryModel，随请求层迁入）。 */
export function describeElError(code: string | undefined): string {
  const map: Record<string, string> = {
    UNAUTHENTICATED: '未登录，请先登录后再操作',
    REVIEW_AUTH_NOT_READY: '人工审核入口已被关闭，暂时不能在这里改经验',
    REVIEW_AUTH_BYPASS_MOCK: '当前是内网免登录白名单的临时身份，不能代表真实操作人。请从 IDTrust 正式登录后再操作',
    EDITOR_NOT_AUTHORIZED: '你没有经验库维护权限，请联系管理员把你的工号加入 config/roles.yaml 的 experience_library_editor',
    REPO_NOT_CONFIGURED: '平台还没配置经验仓库（config/experience_git.yaml）',
    CLONE_FAILED: '平台克隆经验仓库失败，请检查仓库地址与凭证',
    FETCH_FAILED: '平台拉取经验仓库失败，检查网络与凭证',
    REPO_UNAVAILABLE: '经验仓库暂不可用',
  };
  return map[code || ''] || code || '未知错误';
}

export interface ExperienceFileResponse extends ExperienceFileTree {
  success?: boolean;
  error?: string;
}

export interface ExperienceFileContentResponse {
  success?: boolean;
  content?: string;
  error?: string;
}

export interface ExperienceIdsResponse {
  success?: boolean;
  ids?: Record<string, string>;
}

export interface ExperienceCommitsResponse {
  success?: boolean;
  commits?: ExperienceCommit[];
  limit?: number | string;
  repo_url?: string;
  error?: string;
}

/** 统计响应在原字段外沿用 stale/sync_warning/head（同步失败提示），保留给调用方。 */
export type ExperienceStatsResponse = ExperienceStats & {
  stale?: boolean;
  sync_warning?: string;
  head?: string;
};

function describeEnvelope(body: unknown): string {
  const record = body && typeof body === 'object' ? (body as { error?: string }) : {};
  return describeElError(record.error);
}

function successValidate(body: unknown): string | null {
  const record = body && typeof body === 'object' ? (body as { success?: boolean }) : {};
  return record.success ? null : describeEnvelope(body);
}

export function getExperienceFiles(): Promise<ExperienceFileResponse> {
  return apiJson<ExperienceFileResponse>(`${KL_API}/files`, { validate: successValidate });
}

export function getExperienceFile(path: string): Promise<ExperienceFileContentResponse> {
  const encoded = encodeURIComponent(path).replace(/%2F/g, '/');
  return apiJson<ExperienceFileContentResponse>(`${KL_API}/files/${encoded}`, {
    validate: (body) => {
      const record = body && typeof body === 'object' ? (body as { success?: boolean }) : {};
      if (record.success) return null;
      return fieldText(body, ['error']) || '读取失败';
    },
  });
}

export async function getExperienceIds(): Promise<Record<string, string>> {
  // 与旧实现一致：该接口只看 success/ids，HTTP 状态不作为错误（由调用方 catch 兜底）
  const body = await apiJson<ExperienceIdsResponse>(`${KL_API}/ids`, { validate: () => null });
  return body && body.success && body.ids ? body.ids : {};
}

export function searchExperience(q: string, limit?: number): Promise<ExperienceSearchResponse> {
  const suffix = limit === undefined ? '' : `&limit=${encodeURIComponent(String(limit))}`;
  return apiJson<ExperienceSearchResponse>(
    `${KL_API}/search?q=${encodeURIComponent(q)}${suffix}`,
    { validate: successValidate },
  );
}

export function getExperienceStats(): Promise<ExperienceStatsResponse> {
  return apiJson<ExperienceStatsResponse>(`${KL_API}/stats`, { validate: successValidate });
}

export function getExperienceCommits(): Promise<ExperienceCommitsResponse> {
  return apiJson<ExperienceCommitsResponse>(`${KL_API}/commits?limit=20`, {
    validate: successValidate,
  });
}
