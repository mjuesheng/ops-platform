/**
 * 统一异步请求状态（loading / error / 防竞态 / 卸载中止）。
 *
 * 供新迁移页面与 useServerPage 使用：同一时刻只保留最新一次请求的结果，
 * 过期响应与主动取消的请求不会写回状态；组件作用域销毁时自动中止在途请求。
 */
import {
  getCurrentScope,
  onScopeDispose,
  ref,
  type Ref,
} from 'vue';

export interface UseApiRequestOptions<T> {
  onSuccess?: (data: T) => void;
  onError?: (message: string) => void;
}

export interface UseApiRequestReturn<T> {
  loading: Ref<boolean>;
  error: Ref<string>;
  /** 发起请求：成功返回数据，失败返回 undefined（错误写入 error） */
  run: (task: (signal: AbortSignal) => Promise<T>) => Promise<T | undefined>;
  /** 取消当前请求（在途请求的结果不再写回状态） */
  cancel: () => void;
}

export function useApiRequest<T>(
  options: UseApiRequestOptions<T> = {},
): UseApiRequestReturn<T> {
  const loading = ref(false);
  const error = ref('');
  let sequence = 0;
  let controller: AbortController | undefined;

  function cancel(): void {
    sequence++;
    controller?.abort();
    controller = undefined;
    loading.value = false;
  }

  async function run(task: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    controller?.abort();
    const current = new AbortController();
    controller = current;
    const version = ++sequence;
    loading.value = true;
    error.value = '';
    try {
      const data = await task(current.signal);
      if (version !== sequence || current.signal.aborted) return undefined;
      options.onSuccess?.(data);
      return data;
    } catch (e) {
      if (version !== sequence || current.signal.aborted) return undefined;
      const message = e instanceof Error ? e.message : String(e);
      error.value = message;
      options.onError?.(message);
      return undefined;
    } finally {
      if (version === sequence && controller === current) {
        controller = undefined;
        loading.value = false;
      }
    }
  }

  if (getCurrentScope()) onScopeDispose(cancel);
  return { loading, error, run, cancel };
}
