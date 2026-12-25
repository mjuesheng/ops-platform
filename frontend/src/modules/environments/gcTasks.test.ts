import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { fetchGcStatus } from '../../api/environments';
import { envOpsStart, envOpsTasks } from './envOps';
import type { EnvOpsTask } from './envOps';
import {
  gcProgressStates,
  getGcProgress,
  resumeGcPollingForCurrentProduct,
  startGcPolling,
  stopAllGcPolling,
  stopGcPolling,
} from './gcTasks';

vi.mock('../../api/environments', () => ({ fetchGcStatus: vi.fn() }));

const fetchGcStatusMock = vi.mocked(fetchGcStatus);
let showToast: ReturnType<typeof vi.fn>;

function seedTask(clusterIp: string, taskId: string, product = 'hci'): EnvOpsTask {
  return envOpsStart('gc', clusterIp, {
    taskId,
    product,
    total: 1,
    items: [{ id: 's1', name: '存储A', step: 'pending' }],
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  fetchGcStatusMock.mockReset();
  envOpsTasks.value = [];
  gcProgressStates.value = {};
  localStorage.clear();
  showToast = vi.fn();
  (window as unknown as { showToast?: (message: string, type?: string) => void }).showToast =
    showToast;
  window.PlatformProduct = {
    current: () => 'hci',
    select: vi.fn(),
    catalog: vi.fn(),
    authenticate: vi.fn(),
  } as unknown as Window['PlatformProduct'];
});

afterEach(() => {
  stopAllGcPolling(true);
  envOpsTasks.value = [];
  localStorage.clear();
  vi.useRealTimers();
  delete (window as unknown as { showToast?: unknown }).showToast;
  delete (window as unknown as { PlatformProduct?: unknown }).PlatformProduct;
  vi.restoreAllMocks();
});

describe('gcTasks 后台轮询', () => {
  it('立即拉取状态并每 2 秒轮询，done 后停止并更新 envOps 任务', async () => {
    fetchGcStatusMock
      .mockResolvedValueOnce({
        code: 0,
        data: { done: false, items: [{ id: 's1', name: '存储A', step: 'scanning' }] },
      })
      .mockResolvedValueOnce({
        code: 0,
        data: {
          done: true,
          items: [{ id: 's1', name: '存储A', step: 'done', cleaned: 2, freedMB: 4 }],
        },
      });
    const task = seedTask('192.0.2.31', 't1');

    startGcPolling('192.0.2.31', 't1', task.items ?? [], task);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);
    expect(getGcProgress('t1')?.done).toBe(false);
    expect(getGcProgress('t1')?.items).toHaveLength(1);
    expect(envOpsTasks.value[0].status).toBe('running');
    expect(envOpsTasks.value[0].done).toBe(0);
    expect(envOpsTasks.value[0].message).toBe('已处理 0/1');

    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(2);
    expect(getGcProgress('t1')?.done).toBe(true);
    expect(envOpsTasks.value[0].status).toBe('success');
    expect(envOpsTasks.value[0].done).toBe(1);
    expect(envOpsTasks.value[0].message).toBe('清理 2 个文件，释放 4 MB');
    expect(showToast).toHaveBeenCalledWith('存储垃圾处理完成：清理 2 个文件，释放 4 MB', 'success');

    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(2);
  });

  it('同一任务重复启动复用已有轮询器，不重复请求', async () => {
    fetchGcStatusMock.mockResolvedValue({ code: 0, data: { done: false, items: [] } });
    const task = seedTask('192.0.2.31', 't1');

    startGcPolling('192.0.2.31', 't1', task.items ?? [], task);
    startGcPolling('192.0.2.31', 't1', task.items ?? [], task);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(2);
  });

  it('状态接口返回 code!==0 时停止轮询、标记任务失败并 toast', async () => {
    fetchGcStatusMock.mockResolvedValue({ code: 1, msg: '任务不存在' });
    const task = seedTask('192.0.2.31', 't1');

    startGcPolling('192.0.2.31', 't1', task.items ?? [], task);
    await flushPromises();
    expect(getGcProgress('t1')?.error).toBe('GC 任务状态获取失败：任务不存在');
    expect(showToast).toHaveBeenCalledWith('任务不存在', 'error');
    expect(envOpsTasks.value[0].status).toBe('failed');
    expect(envOpsTasks.value[0].message).toBe('GC 任务状态获取失败：任务不存在');

    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);
  });

  it('单项失败时汇总完成数量与失败状态', async () => {
    fetchGcStatusMock.mockResolvedValue({
      code: 0,
      data: {
        done: true,
        items: [
          { id: 's1', name: '存储A', step: 'done' },
          { id: 's2', name: '存储B', step: 'error', error: '权限不足' },
        ],
      },
    });
    const task = seedTask('192.0.2.31', 't1');

    startGcPolling('192.0.2.31', 't1', task.items ?? [], task);
    await flushPromises();
    expect(envOpsTasks.value[0].done).toBe(2);
    expect(envOpsTasks.value[0].status).toBe('failed');
    expect(envOpsTasks.value[0].message).toBe('完成，1 个存储处理失败');
  });

  it('网络异常时保持轮询，下一次请求恢复', async () => {
    fetchGcStatusMock
      .mockRejectedValueOnce(new Error('网络错误'))
      .mockResolvedValue({ code: 0, data: { done: false, items: [] } });
    const task = seedTask('192.0.2.31', 't1');

    startGcPolling('192.0.2.31', 't1', task.items ?? [], task);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);
    expect(getGcProgress('t1')?.error).toBe('');

    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(2);
  });

  it('stopGcPolling 只停止指定任务，stopAllGcPolling 清理全部轮询与进度', async () => {
    fetchGcStatusMock.mockResolvedValue({ code: 0, data: { done: false, items: [] } });
    const task1 = seedTask('192.0.2.31', 't1');
    const task2 = seedTask('192.0.2.32', 't2');

    startGcPolling('192.0.2.31', 't1', task1.items ?? [], task1);
    startGcPolling('192.0.2.32', 't2', task2.items ?? [], task2);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(2);

    stopGcPolling('t1');
    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(3);
    expect(fetchGcStatusMock).toHaveBeenLastCalledWith('t2');

    stopAllGcPolling(true);
    expect(gcProgressStates.value).toEqual({});
    vi.advanceTimersByTime(4000);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(3);
  });

  it('resumeGcPollingForCurrentProduct 仅恢复当前产品运行中且有 taskId 的 GC 任务', async () => {
    fetchGcStatusMock.mockResolvedValue({ code: 0, data: { done: false, items: [] } });
    seedTask('192.0.2.31', 't-hci', 'hci');
    seedTask('192.0.2.32', 't-acg', 'acg');
    envOpsStart('gc', '192.0.2.33', { taskId: null, product: 'hci' });
    envOpsStart('log_server', '192.0.2.34', { taskId: 't-log', product: 'hci' });

    resumeGcPollingForCurrentProduct();
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);
    expect(fetchGcStatusMock).toHaveBeenCalledWith('t-hci');
  });

  it('进度状态超过上限时淘汰最早的非轮询任务', async () => {
    fetchGcStatusMock.mockResolvedValue({ code: 0, data: { done: true, items: [] } });
    for (let i = 1; i <= 25; i += 1) {
      startGcPolling('192.0.2.31', `t${i}`);
      await flushPromises();
    }

    const ids = Object.keys(gcProgressStates.value);
    expect(ids).toHaveLength(20);
    expect(ids).toContain('t25');
    expect(ids).toContain('t6');
    expect(ids).not.toContain('t1');
    expect(ids).not.toContain('t5');
  });

  it('上一次轮询未返回时跳过下一轮，避免并发响应乱序覆盖', async () => {
    let resolveFirst: (value: Awaited<ReturnType<typeof fetchGcStatus>>) => void = () => undefined;
    fetchGcStatusMock
      .mockImplementationOnce(
        () =>
          new Promise<Awaited<ReturnType<typeof fetchGcStatus>>>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({
        code: 0,
        data: { done: false, items: [{ id: 's1', name: '存储A', step: 'done' }] },
      });
    const task = seedTask('192.0.2.31', 't1');

    startGcPolling('192.0.2.31', 't1', task.items ?? [], task);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);

    resolveFirst({
      code: 0,
      data: { done: false, items: [{ id: 's1', name: '存储A', step: 'scanning' }] },
    });
    await flushPromises();
    expect(getGcProgress('t1')?.items[0]).toMatchObject({ step: 'scanning' });

    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(2);
    expect(getGcProgress('t1')?.items[0]).toMatchObject({ step: 'done' });
  });

  it('同一集群存在多个 running GC 任务时，进度只写入传入的任务', async () => {
    fetchGcStatusMock.mockResolvedValue({
      code: 0,
      data: { done: false, items: [{ id: 's1', name: '存储A', step: 'scanning' }] },
    });
    const oldTask = envOpsStart('gc', '192.0.2.31', {
      taskId: 't-old',
      product: 'hci',
      total: 5,
      items: [],
    });
    const newTask = envOpsStart('gc', '192.0.2.31', {
      taskId: 't-new',
      product: 'hci',
      total: 2,
      items: [],
    });
    envOpsTasks.value = [oldTask, newTask];

    startGcPolling('192.0.2.31', 't-new', newTask.items ?? [], newTask);
    await flushPromises();

    expect(oldTask.message).toBe('已下发，等待执行');
    expect(oldTask.total).toBe(5);
    expect(newTask.message).toBe('已处理 0/1');
    expect(newTask.total).toBe(1);
  });
});
