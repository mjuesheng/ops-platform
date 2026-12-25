import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  envOpsSave,
  envOpsStart,
  envOpsSyncGc,
  envOpsTasks,
  type EnvOpsTask,
} from './envOps';

const STORAGE_KEY = 'env_ops_tasks_v1';

function makeStoredTask(overrides: Partial<EnvOpsTask>): EnvOpsTask {
  return {
    id: 'remote-task',
    kind: 'gc',
    label: '存储垃圾处理',
    product: 'hci',
    target: '10.0.0.1',
    status: 'running',
    message: '执行中',
    done: 0,
    total: 0,
    taskId: null,
    items: null,
    startedAt: Date.now(),
    finishedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  envOpsTasks.value = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  envOpsTasks.value = [];
  localStorage.clear();
});

describe('envOps 多标签页与任务同步', () => {
  it('保存时合并其它标签页新增的 running 任务，不回填已结束任务', () => {
    const local = envOpsStart('gc', '10.0.0.1', {
      taskId: 'local-gc',
      product: 'hci',
    });
    const remoteRunning = makeStoredTask({
      id: 'remote-running',
      startedAt: Date.now() + 1000,
    });
    const remoteFinished = makeStoredTask({
      id: 'remote-finished',
      status: 'success',
      finishedAt: Date.now() - 1000,
      startedAt: Date.now() - 2000,
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify([remoteFinished, remoteRunning]));

    envOpsSave();

    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]') as EnvOpsTask[];
    expect(stored.map((task) => task.id)).toContain(local.id);
    expect(stored.map((task) => task.id)).toContain('remote-running');
    expect(stored.map((task) => task.id)).not.toContain('remote-finished');
    expect(envOpsTasks.value.map((task) => task.id)).toContain('remote-running');
  });

  it('同一集群存在多个 running GC 任务时，进度写入传入的任务', () => {
    const first = envOpsStart('gc', '10.0.0.1', {
      taskId: 't-first',
      product: 'hci',
      total: 3,
    });
    const second = envOpsStart('gc', '10.0.0.1', {
      taskId: 't-second',
      product: 'hci',
      total: 2,
    });
    envOpsTasks.value = [first, second];

    envOpsSyncGc('10.0.0.1', second, {
      items: [{ id: 's1', step: 'done' }],
      done: false,
    });

    expect(first.message).toBe('已下发，等待执行');
    expect(first.total).toBe(3);
    expect(second.done).toBe(1);
    expect(second.total).toBe(1);
    expect(second.message).toBe('已处理 1/1');
  });
});
