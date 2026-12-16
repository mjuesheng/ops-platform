/**
 * useApiRequest：loading / error / 防竞态 / 取消与作用域销毁中止。
 */
import { describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { useApiRequest } from './useApiRequest';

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

describe('useApiRequest', () => {
  it('run 期间 loading 为 true；成功后写 loading/error 并触发 onSuccess', async () => {
    const onSuccess = vi.fn();
    const request = useApiRequest<string>({ onSuccess });
    const pending = deferred<string>();
    let receivedSignal: AbortSignal | undefined;

    const running = request.run((signal) => {
      receivedSignal = signal;
      return pending.promise;
    });
    expect(request.loading.value).toBe(true);
    expect(request.error.value).toBe('');

    pending.resolve('done');
    await expect(running).resolves.toBe('done');
    expect(receivedSignal).toBeInstanceOf(AbortSignal);
    expect(request.loading.value).toBe(false);
    expect(request.error.value).toBe('');
    expect(onSuccess).toHaveBeenCalledWith('done');
  });

  it('失败时写入 error 并触发 onError，run 返回 undefined', async () => {
    const onError = vi.fn();
    const request = useApiRequest<string>({ onError });

    await expect(request.run(() => Promise.reject(new Error('接口失败')))).resolves.toBeUndefined();
    expect(request.error.value).toBe('接口失败');
    expect(request.loading.value).toBe(false);
    expect(onError).toHaveBeenCalledWith('接口失败');
  });

  it('非 Error 抛出值转为字符串错误', async () => {
    const request = useApiRequest<string>();
    await request.run(() => Promise.reject('字符串错误'));
    expect(request.error.value).toBe('字符串错误');
  });

  it('竞态：只保留最新一次请求，过期响应不写回状态也不触发回调', async () => {
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const request = useApiRequest<string>({ onSuccess, onError });
    const first = deferred<string>();
    const second = deferred<string>();

    const p1 = request.run(() => first.promise);
    const p2 = request.run(() => second.promise);

    second.resolve('second');
    await expect(p2).resolves.toBe('second');
    first.resolve('first');
    await expect(p1).resolves.toBeUndefined();

    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith('second');
    expect(onError).not.toHaveBeenCalled();
    expect(request.error.value).toBe('');
    expect(request.loading.value).toBe(false);
  });

  it('旧请求的失败也会被丢弃，不污染新请求的 error', async () => {
    const onError = vi.fn();
    const request = useApiRequest<string>({ onError });
    const first = deferred<string>();
    const second = deferred<string>();

    const p1 = request.run(() => first.promise);
    const p2 = request.run(() => second.promise);

    first.reject(new Error('旧请求失败'));
    await expect(p1).resolves.toBeUndefined();
    expect(onError).not.toHaveBeenCalled();
    expect(request.error.value).toBe('');

    second.resolve('ok');
    await expect(p2).resolves.toBe('ok');
    expect(request.loading.value).toBe(false);
  });

  it('cancel 中止在途请求并复位 loading，之后到达的结果被丢弃', async () => {
    const request = useApiRequest<string>();
    const pending = deferred<string>();
    let signal: AbortSignal | undefined;

    const running = request.run((abortSignal) => {
      signal = abortSignal;
      return pending.promise;
    });
    request.cancel();
    expect(signal?.aborted).toBe(true);
    expect(request.loading.value).toBe(false);

    pending.resolve('late');
    await expect(running).resolves.toBeUndefined();
    expect(request.error.value).toBe('');
  });

  it('取消后再次 run 正常工作', async () => {
    const request = useApiRequest<number>();
    const first = deferred<number>();
    const p1 = request.run(() => first.promise);
    request.cancel();
    first.resolve(1);
    await expect(p1).resolves.toBeUndefined();

    await expect(request.run(() => Promise.resolve(2))).resolves.toBe(2);
    expect(request.loading.value).toBe(false);
  });

  it('组件作用域销毁时自动中止在途请求', async () => {
    const scope = effectScope();
    let signal: AbortSignal | undefined;
    const pending = deferred<string>();
    let running: Promise<string | undefined> = Promise.resolve(undefined);
    let loading = false;

    scope.run(() => {
      const request = useApiRequest<string>();
      loading = request.loading.value;
      running = request.run((abortSignal) => {
        signal = abortSignal;
        return pending.promise;
      });
    });
    expect(loading).toBe(false);
    expect(signal?.aborted).toBe(false);

    scope.stop();
    expect(signal?.aborted).toBe(true);
    pending.resolve('after-stop');
    await expect(running).resolves.toBeUndefined();
  });
});
