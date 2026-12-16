/**
 * 运维看板域接口：7 个统计接口路径集中在 DASHBOARD_SOURCES。
 *
 * 口径与旧实现一致：非 2xx → `HTTP <status>`；响应不是对象、带 error 或 success === false
 * 时统一报「读取统计失败」；单请求 10 秒超时（由统一请求层的 timeoutMs 处理）。
 */
import { apiJson } from './client';

export const DASHBOARD_SOURCES = [
  ['monitor', '监控覆盖', '/api/dashboard/monitor-summary'],
  ['health', '环境状态', '/api/dashboard/health-summary'],
  ['ops', '运维配置', '/api/dashboard/ops-summary'],
  ['pipelineStats', '测试套', '/api/dashboard/summary'],
  ['testclaw', '巡检记录', '/api/testclaw/stats'],
  ['anomalies', '近期异常', '/api/dashboard/anomalies?limit=6'],
  ['envStats', '巡检结果', '/api/testclaw/env-stats'],
] as const;

export const DASHBOARD_TIMEOUT_MS = 10_000;

export function getDashboardSource<T = unknown>(path: string, signal?: AbortSignal): Promise<T> {
  return apiJson<T>(path, {
    signal,
    timeoutMs: DASHBOARD_TIMEOUT_MS,
    validate: (body, ok, status) => {
      if (!ok) return `HTTP ${status}`;
      if (!body || typeof body !== 'object' || Array.isArray(body)) return '读取统计失败';
      const record = body as Record<string, unknown>;
      if (record.error || record.success === false) return '读取统计失败';
      return null;
    },
  });
}
