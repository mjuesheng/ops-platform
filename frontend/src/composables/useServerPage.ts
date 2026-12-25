/**
 * 服务端分页组合式函数。
 *
 * 与旧 SmartTable serverSide 行为对齐：按 tableState 的当前页/页长/搜索/排序/筛选
 * 调 loader 取当前页，成功写入 setDataServerRows（当前页行 + 总条数），
 * 失败不覆盖已有行、只暴露 error；加载中 loading 为 true；竞态/取消/卸载由
 * useApiRequest 统一处理（过期响应不写回）。
 */
import type { Ref } from 'vue';
import { persistState, setDataServerRows, totalPages, type Row, type TableState } from './tableState';
import {
  serverPageParams,
  type ServerPageParams,
  type ServerPageRowResult,
} from '../api/pagination';
import { useApiRequest } from './useApiRequest';

export type ServerPageLoader<T extends Row = Row> = (
  params: ServerPageParams,
  signal: AbortSignal,
) => Promise<ServerPageRowResult<T>>;

export interface UseServerPageReturn {
  loading: Ref<boolean>;
  error: Ref<string>;
  /** 重新请求当前页（翻页/排序/筛选变化后由页面调用）；返回时数据已写回状态 */
  load: () => Promise<void>;
  /** 取消当前请求并复位 loading */
  cancel: () => void;
}

export function useServerPage<T extends Row = Row>(
  state: TableState,
  loader: ServerPageLoader<T>,
): UseServerPageReturn {
  const request = useApiRequest<ServerPageRowResult<T>>({
    onSuccess: (result) => {
      setDataServerRows(state, result.data || [], result.total || 0);
    },
  });

  async function load(): Promise<void> {
    const result = await request.run((signal) => loader(serverPageParams(state), signal));
    if (!result) return;
    // 响应写回后 serverTotal 已更新；越界页码归位并重新取第 1 页
    if (state.currentPage > totalPages(state)) {
      state.currentPage = 1;
      persistState(state);
      await request.run((signal) => loader(serverPageParams(state), signal));
    }
  }

  return {
    loading: request.loading,
    error: request.error,
    load,
    cancel: request.cancel,
  };
}
