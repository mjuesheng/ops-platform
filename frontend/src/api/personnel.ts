/**
 * 人员管理域接口。
 *
 * 默认取数语义与旧 defaultFetcher 一致：失败不抛（记 console.error）返回 null，
 * 页面以空列表兜底；测试可通过组件 fetcher prop 注入替身。
 * 维护环境列关联运维总览的 maintainerCoverage（overview-stats），
 * 不再请求未被使用的 /api/envs 与 /api/gitlab/repos（避免无关接口拖慢取数）。
 */
import { apiJson } from './client';

export const PERSONNEL_ENDPOINTS = {
  pipelines: '/api/pipelines?limit=1000',
  overviewStats: '/api/ops/overview-stats',
} as const;

/** 单次取数超时：接口挂起时页面也要能结束加载并给出空表，不无限转圈 */
export const PERSONNEL_TIMEOUT_MS = 15000;

export async function fetchPersonnelResource(endpoint: string): Promise<unknown> {
  try {
    return await apiJson<unknown>(endpoint, {
      timeoutMs: PERSONNEL_TIMEOUT_MS,
      validate: (_body, ok, status) => (ok ? null : `HTTP ${status}`),
    });
  } catch (error) {
    console.error('[personnel] API Error:', error);
    return null;
  }
}
