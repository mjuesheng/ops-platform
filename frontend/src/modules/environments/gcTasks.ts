/**
 * GC 后台任务轮询管理：弹窗关闭后继续每 2 秒拉取进度并同步 envOps，
 * 供顶部运维动作条与列表操作列状态共用；环境页失活时停表，重新进入后恢复。
 * 数据来源：GET /api/gc/status/:taskId；状态写入 envOpsTasks（localStorage）。
 */
import { ref } from 'vue';
import { fetchGcStatus } from '../../api/environments';
import { currentProduct } from './environmentsModel';
import { envOpsFinish, envOpsStart, envOpsSyncGc, envOpsTasks } from './envOps';
import type { EnvOpsTask } from './envOps';

const POLL_MS = 2000;
const MAX_PROGRESS_STATES = 20;

export interface GcProgressState {
  taskId: string;
  clusterIp: string;
  items: unknown[];
  summary: Record<string, unknown> | null;
  done: boolean;
  error: string;
}

export const gcProgressStates = ref<Record<string, GcProgressState>>({});

interface Poller {
  timer: number;
  token: number;
  inFlight: boolean;
}

const pollers = new Map<string, Poller>();

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function toast(message: string, type = 'info'): void {
  window.showToast?.(message, type);
}

function setState(taskId: string, patch: Partial<GcProgressState>): GcProgressState {
  const current = gcProgressStates.value[taskId];
  const base: GcProgressState = current ?? {
    taskId,
    clusterIp: '',
    items: [],
    summary: null,
    done: false,
    error: '',
  };
  const next = { ...base, ...patch };
  const all: Record<string, GcProgressState> = { ...gcProgressStates.value, [taskId]: next };
  const ids = Object.keys(all);
  if (ids.length > MAX_PROGRESS_STATES) {
    for (const stale of ids.slice(0, ids.length - MAX_PROGRESS_STATES)) {
      if (!pollers.has(stale)) delete all[stale];
    }
  }
  gcProgressStates.value = all;
  return next;
}

export function getGcProgress(taskId: string): GcProgressState | null {
  return gcProgressStates.value[taskId] ?? null;
}

function findGcTask(clusterIp: string, taskId: string): EnvOpsTask | null {
  return (
    envOpsTasks.value.find(
      (task) => task.kind === 'gc' && task.target === clusterIp && task.taskId === taskId,
    ) ?? null
  );
}

/**
 * 启动（或复用）某个 GC 任务的后台轮询。
 * 立即拉取一次状态，之后每 2 秒拉取一次，直到后台任务 done 或轮询报错。
 */
export function startGcPolling(
  clusterIp: string,
  taskId: string,
  items: unknown[] = [],
  existingTask: EnvOpsTask | null = null,
): GcProgressState {
  if (pollers.has(taskId)) return gcProgressStates.value[taskId];
  const seedItems =
    items.length > 0
      ? items
      : Array.isArray(existingTask?.items)
        ? existingTask.items
        : [];
  setState(taskId, {
    taskId,
    clusterIp,
    items: seedItems,
    summary: null,
    done: false,
    error: '',
  });

  const entry: Poller = { timer: 0, token: 0, inFlight: false };
  pollers.set(taskId, entry);

  const stop = (): void => {
    entry.token += 1;
    if (entry.timer) {
      window.clearInterval(entry.timer);
      entry.timer = 0;
    }
    pollers.delete(taskId);
  };

  const tick = async (): Promise<void> => {
    if (entry.inFlight) return;
    entry.inFlight = true;
    const token = entry.token;
    try {
      const data = await fetchGcStatus(taskId);
      if (entry.token !== token) return;
      if (data.code !== 0) {
        stop();
        const message = data.msg || '未知错误';
        const text = `GC 任务状态获取失败：${message}`;
        setState(taskId, { error: text });
        const task = existingTask ?? findGcTask(clusterIp, taskId);
        if (task) envOpsFinish(task.id, 'failed', text);
        toast(message, 'error');
        return;
      }
      const body = asRecord(data.data);
      if (!body || Object.keys(body).length === 0) return;
      const statusItems = Array.isArray(body.items) ? body.items : [];
      const previous = gcProgressStates.value[taskId];
      const syncItems = statusItems.length ? statusItems : previous?.items ?? seedItems;
      setState(taskId, {
        items: syncItems,
        summary: body.summary ? asRecord(body.summary) : null,
        done: !!body.done,
        error: '',
      });
      const task =
        existingTask ??
        findGcTask(clusterIp, taskId) ??
        envOpsStart('gc', clusterIp, {
          taskId,
          total: syncItems.length,
          items: syncItems,
        });
      envOpsSyncGc(clusterIp, task, { items: syncItems, done: !!body.done });
      if (body.done) stop();
    } catch {
      /* 网络异常时保持轮询（旧实现同样忽略单次失败） */
    } finally {
      entry.inFlight = false;
    }
  };

  void tick();
  entry.timer = window.setInterval(() => {
    void tick();
  }, POLL_MS);
  return gcProgressStates.value[taskId];
}

export function stopGcPolling(taskId: string): void {
  const entry = pollers.get(taskId);
  if (!entry) return;
  entry.token += 1;
  if (entry.timer) window.clearInterval(entry.timer);
  pollers.delete(taskId);
}

/** 页面失活或测试清理：停止所有轮询；clearProgress 为 true 时同时丢弃进度状态。 */
export function stopAllGcPolling(clearProgress = false): void {
  for (const taskId of [...pollers.keys()]) stopGcPolling(taskId);
  if (clearProgress) gcProgressStates.value = {};
}

/** 进入环境管理页或刷新后，按当前产品恢复运行中 GC 任务的后台轮询。 */
export function resumeGcPollingForCurrentProduct(): void {
  const product = currentProduct();
  for (const task of envOpsTasks.value) {
    if (
      task.kind === 'gc' &&
      task.status === 'running' &&
      task.taskId &&
      (!task.product || task.product === product)
    ) {
      startGcPolling(task.target, task.taskId, task.items ?? [], task);
    }
  }
}
