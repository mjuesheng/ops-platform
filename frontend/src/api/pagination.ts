/**
 * 服务端分页契约辅助（与旧 SmartTable._triggerServerLoad 的参数口径一致）。
 *
 * 请求参数固定为：page（页码）/ limit（每页条数）/ search / sortColumn /
 * sortDirection / filters（JSON 字符串），空值不带；响应约定 { data, total }。
 * 新页面统一通过 composables/useServerPage.ts 使用，不要自己拼分页参数或自己算页码。
 */
import type { Row, TableState } from '../composables/tableState';

export interface ServerPageParams {
  page: number;
  limit: number;
  search: string;
  sortColumn: string;
  sortDirection: string;
  filters: Record<string, unknown>;
}

export interface ServerPageRowResult<T = Row> {
  data: T[];
  total: number;
}

/** 从表格状态取出当前服务端分页请求参数（不改动状态）。 */
export function serverPageParams(state: TableState): ServerPageParams {
  return {
    page: state.currentPage,
    limit: state.pageSize,
    search: state.textSearch || '',
    sortColumn: state.sortColumn || '',
    sortDirection: state.sortDirection || '',
    filters: { ...state.columnFilters },
  };
}

/**
 * 把分页参数转成查询串：只带非空参数（与旧 thLoadServerPage 一致：
 * page / limit / search / sortColumn / sortDirection / filters(JSON)）。
 * 例：page=2&limit=20&search=x&sortColumn=id&sortDirection=desc&filters={"env":["HCI"]}
 * page/limit 为 0 时兜底 1/20（旧实现 page||1、limit||TESTCLAW_PAGE_SIZE=20）。
 */
export function serverPageQuery(params: ServerPageParams): URLSearchParams {
  const qs = new URLSearchParams({
    page: String(params.page || 1),
    limit: String(params.limit || 20),
  });
  if (params.search) qs.set('search', params.search);
  if (params.sortColumn) {
    qs.set('sortColumn', params.sortColumn);
    qs.set('sortDirection', params.sortDirection || 'asc');
  }
  if (params.filters && Object.keys(params.filters).length) {
    qs.set('filters', JSON.stringify(params.filters));
  }
  return qs;
}

/** 把服务端分页响应归一为 { data, total }（兼容带 success 等包装字段的响应）。 */
export function serverPageResult<T = Row>(body: unknown): ServerPageRowResult<T> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { data: [], total: 0 };
  const record = body as { data?: unknown; total?: unknown };
  return {
    data: Array.isArray(record.data) ? (record.data as T[]) : [],
    total: Number(record.total) || 0,
  };
}
