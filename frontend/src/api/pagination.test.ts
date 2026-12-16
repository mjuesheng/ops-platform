/**
 * 服务端分页契约辅助测试：参数提取、查询串口径（与旧 thLoadServerPage 一致）、响应归一。
 */
import { describe, expect, it } from 'vitest';
import { createTableState, type TableState } from '../composables/tableState';
import { serverPageParams, serverPageQuery, serverPageResult } from './pagination';

function stateWith(overrides: Partial<TableState> = {}): TableState {
  const state = createTableState({
    columns: [
      { key: 'id', label: '序号', sortable: true },
      { key: 'env', label: '环境', filterable: true },
    ],
    pageSize: 20,
    serverSide: true,
  });
  Object.assign(state, overrides);
  return state;
}

describe('serverPageParams', () => {
  it('从表格状态取当前页/页长/搜索/排序/筛选，排序空值转空串', () => {
    const state = stateWith({
      currentPage: 3,
      pageSize: 50,
      textSearch: '节点',
      sortColumn: 'id',
      sortDirection: 'desc',
      columnFilters: { env: ['HCI', 'SCP'] },
    });
    expect(serverPageParams(state)).toEqual({
      page: 3,
      limit: 50,
      search: '节点',
      sortColumn: 'id',
      sortDirection: 'desc',
      filters: { env: ['HCI', 'SCP'] },
    });
    expect(serverPageParams(state).filters).not.toBe(state.columnFilters);
  });

  it('未设置搜索/排序时输出空串，筛选为空对象', () => {
    const state = stateWith();
    expect(serverPageParams(state)).toEqual({
      page: 1,
      limit: 20,
      search: '',
      sortColumn: '',
      sortDirection: '',
      filters: {},
    });
  });
});

describe('serverPageQuery', () => {
  it('只带 page/limit 的最小查询串', () => {
    const qs = serverPageQuery({ page: 1, limit: 20, search: '', sortColumn: '', sortDirection: '', filters: {} });
    expect(qs.toString()).toBe('page=1&limit=20');
  });

  it('按旧口径顺序附加 search/sortColumn/sortDirection/filters', () => {
    const qs = serverPageQuery({
      page: 2,
      limit: 50,
      search: 'abc',
      sortColumn: 'report_time',
      sortDirection: 'desc',
      filters: { env: ['SCP'], status: ['failed'] },
    });
    expect(qs.toString()).toBe(
      'page=2&limit=50&search=abc&sortColumn=report_time&sortDirection=desc'
      + `&filters=${encodeURIComponent(JSON.stringify({ env: ['SCP'], status: ['failed'] }))}`,
    );
    expect(qs.get('filters')).toBe('{"env":["SCP"],"status":["failed"]}');
  });

  it('有排序键但方向为空时按 asc 处理；page/limit 为 0 时回退默认值 1/20', () => {
    const qs = serverPageQuery({
      page: 0,
      limit: 0,
      search: '',
      sortColumn: 'id',
      sortDirection: '',
      filters: {},
    });
    expect(qs.toString()).toBe('page=1&limit=20&sortColumn=id&sortDirection=asc');
  });
});

describe('serverPageResult', () => {
  it('归一 {data,total}（兼容外层 success 等字段与字符串 total）', () => {
    expect(serverPageResult({ success: true, data: [{ id: 1 }], total: '12' })).toEqual({
      data: [{ id: 1 }],
      total: 12,
    });
  });

  it('非对象/缺字段/非法 total 回退为空列表与 0', () => {
    expect(serverPageResult(null)).toEqual({ data: [], total: 0 });
    expect(serverPageResult([1, 2])).toEqual({ data: [], total: 0 });
    expect(serverPageResult({ data: 'x', total: 'bad' })).toEqual({ data: [], total: 0 });
    expect(serverPageResult({ total: 5 })).toEqual({ data: [], total: 5 });
  });
});
