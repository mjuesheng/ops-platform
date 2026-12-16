/**
 * 人员管理域接口。
 *
 * 默认取数语义与旧 defaultFetcher 一致：失败不抛（记 console.error）返回 null，
 * 页面以空列表兜底；测试可通过组件 fetcher prop 注入替身。
 */
import { apiJson } from './client';

export const PERSONNEL_ENDPOINTS = {
  pipelines: '/api/pipelines?limit=1000',
  envs: '/api/envs',
  repos: '/api/gitlab/repos',
} as const;

export async function fetchPersonnelResource(endpoint: string): Promise<unknown> {
  try {
    return await apiJson<unknown>(endpoint, {
      validate: (_body, ok, status) => (ok ? null : `HTTP ${status}`),
    });
  } catch (error) {
    console.error('[personnel] API Error:', error);
    return null;
  }
}
