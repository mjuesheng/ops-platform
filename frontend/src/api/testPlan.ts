/**
 * DFX计划（整体表格）域接口（/api/test-plan/grid）。
 *
 * 约定：GET ?year= / PUT 保存；响应以 success === false 或 HTTP 状态判错，
 * 错误文案 detail || error || `HTTP <status>`（与迁移前 readJson/describeError 一致）；
 * JSON 解析失败按原实现回退为空对象 {}。
 */
import { apiJson, fieldText } from './client';

export const PLAN_GRID_API = '/api/test-plan/grid';

export interface PlanGridPayload {
  success?: boolean;
  grid?: unknown;
  year?: number;
  updated_at?: string | null;
  updated_by?: string | null;
  error?: string;
  detail?: string;
  corrupt?: boolean;
}

function validate(body: unknown, ok: boolean, status: number): string | null {
  const record = body && typeof body === 'object' ? (body as PlanGridPayload) : {};
  if (ok && record.success !== false) return null;
  return fieldText(body, ['detail', 'error']) || `HTTP ${status}`;
}

export function getPlanGrid(targetYear: number): Promise<PlanGridPayload> {
  return apiJson<PlanGridPayload>(
    `${PLAN_GRID_API}?year=${encodeURIComponent(String(targetYear))}`,
    {
      headers: { Accept: 'application/json' },
      parse: 'json-safe',
      validate,
    },
  );
}

export function savePlanGrid(year: number, grid: unknown): Promise<PlanGridPayload> {
  return apiJson<PlanGridPayload>(PLAN_GRID_API, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: { year, grid },
    parse: 'json-safe',
    validate,
  });
}
