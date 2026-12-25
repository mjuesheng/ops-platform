/**
 * useServerPage：服务端分页参数传递、loading/error、结果写回 tableState、竞态与销毁中止。
 */
import { describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { createTableState, type TableState } from './tableState';
import { useServerPage, type ServerPageLoader } from './useServerPage';
import type { ServerPageParams, ServerPageRowResult } from '../api/pagination';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface RowData {
  id: string;
  [key: string]: unknown;
}

function makeState(overrides: Partial<TableState> = {}): TableState {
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

describe('useServerPage', () => {
  it('按当前表格状态调用 loader，成功后写入当前页行与服务端总数', async () => {
    const state = makeState({
      currentPage: 2,
      pageSize: 20,
      textSearch: '节点',
      sortColumn: 'id',
      sortDirection: 'desc',
      columnFilters: { env: ['HCI'] },
    });
    const pending = deferred<ServerPageRowResult<RowData>>();
    let received: ServerPageParams | undefined;
    const loader: ServerPageLoader<RowData> = vi.fn((params) => {
      received = params;
      return pending.promise;
    });
    const page = useServerPage(state, loader);

    const loading = page.load();
    expect(page.loading.value).toBe(true);
    expect(received).toEqual({
      page: 2,
      limit: 20,
      search: '节点',
      sortColumn: 'id',
      sortDirection: 'desc',
      filters: { env: ['HCI'] },
    });

    pending.resolve({ data: [{ id: 'SC-21' }, { id: 'SC-22' }], total: 46 });
    await loading;

    expect(state.data).toEqual([{ id: 'SC-21' }, { id: 'SC-22' }]);
    expect(state.serverTotal).toBe(46);
    expect(state.currentPage).toBe(2);
    expect(page.loading.value).toBe(false);
    expect(page.error.value).toBe('');
  });

  it('失败时保留已有数据，只写 error 并复位 loading', async () => {
    const state = makeState();
    state.data = [{ id: 'old' }];
    state.serverTotal = 1;
    const page = useServerPage(state, () => Promise.reject(new Error('加载失败')));

    await page.load();

    expect(page.error.value).toBe('加载失败');
    expect(page.loading.value).toBe(false);
    expect(state.data).toEqual([{ id: 'old' }]);
    expect(state.serverTotal).toBe(1);
  });

  it('竞态：后发起的请求生效，先发起的过期响应不覆盖数据', async () => {
    const state = makeState();
    const first = deferred<ServerPageRowResult<RowData>>();
    const second = deferred<ServerPageRowResult<RowData>>();
    let call = 0;
    const page = useServerPage(state, () => (++call === 1 ? first.promise : second.promise));

    const p1 = page.load();
    state.currentPage = 3;
    const p2 = page.load();

    second.resolve({ data: [{ id: 'new' }], total: 10 });
    await p2;
    first.resolve({ data: [{ id: 'old' }], total: 99 });
    await p1;

    expect(state.data).toEqual([{ id: 'new' }]);
    expect(state.serverTotal).toBe(10);
    expect(page.error.value).toBe('');
    expect(page.loading.value).toBe(false);
  });

  it('响应后页码越界（总条数变少）时自动归位并重新请求第 1 页', async () => {
    const state = makeState({ currentPage: 5, pageSize: 20 });
    const calls: ServerPageParams[] = [];
    const loader: ServerPageLoader<RowData> = vi.fn((params) => {
      calls.push(params);
      if (params.page === 5) return Promise.resolve({ data: [], total: 30 });
      return Promise.resolve({ data: [{ id: 'SC-1' }], total: 30 });
    });
    const page = useServerPage(state, loader);
    await page.load();
    expect(calls.map((c) => c.page)).toEqual([5, 1]);
    expect(state.currentPage).toBe(1);
    expect(state.data).toEqual([{ id: 'SC-1' }]);
    expect(state.serverTotal).toBe(30);
    expect(page.error.value).toBe('');
    expect(page.loading.value).toBe(false);
  });

  it('页码未越界时只请求一次，不额外刷新', async () => {
    const state = makeState({ currentPage: 2, pageSize: 20 });
    const calls: ServerPageParams[] = [];
    const loader: ServerPageLoader<RowData> = vi.fn((params) => {
      calls.push(params);
      return Promise.resolve({ data: [{ id: 'SC-21' }], total: 46 });
    });
    const page = useServerPage(state, loader);
    await page.load();
    expect(calls.map((c) => c.page)).toEqual([2]);
    expect(state.currentPage).toBe(2);
  });

  it('越界归位时同步落盘 currentPage=1', async () => {
    const state = makeState({ currentPage: 5, pageSize: 20, storageKey: 'sp-state', persistState: true });
    const loader: ServerPageLoader<RowData> = vi.fn((params) => {
      if (params.page === 5) return Promise.resolve({ data: [], total: 30 });
      return Promise.resolve({ data: [{ id: 'SC-1' }], total: 30 });
    });
    const page = useServerPage(state, loader);
    await page.load();
    expect(JSON.parse(localStorage.getItem('sp-state_state') as string).currentPage).toBe(1);
  });

  it('cancel 中止在途请求、复位 loading，迟到结果不写回', async () => {
    const state = makeState();
    const pending = deferred<ServerPageRowResult<RowData>>();
    let signal: AbortSignal | undefined;
    const page = useServerPage(state, (_params, abortSignal) => {
      signal = abortSignal;
      return pending.promise;
    });

    const running = page.load();
    page.cancel();
    expect(signal?.aborted).toBe(true);
    expect(page.loading.value).toBe(false);

    pending.resolve({ data: [{ id: 'late' }], total: 1 });
    await running;
    expect(state.data).toEqual([]);
    expect(state.serverTotal).toBe(0);
  });

  it('作用域销毁时自动中止在途请求（组件卸载安全）', async () => {
    const state = makeState();
    const scope = effectScope();
    const pending = deferred<ServerPageRowResult<RowData>>();
    let signal: AbortSignal | undefined;
    let pageLoading = false;
    let running: Promise<void> = Promise.resolve();

    scope.run(() => {
      const page = useServerPage(state, (_params, abortSignal) => {
        signal = abortSignal;
        return pending.promise;
      });
      running = page.load();
      pageLoading = page.loading.value;
    });
    expect(pageLoading).toBe(true);
    expect(signal?.aborted).toBe(false);

    scope.stop();
    expect(signal?.aborted).toBe(true);
    pending.resolve({ data: [{ id: 'late' }], total: 1 });
    await running;
    expect(state.data).toEqual([]);
  });
});
