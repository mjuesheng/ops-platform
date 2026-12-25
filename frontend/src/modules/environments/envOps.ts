/**
 * 运维动作状态条共享状态（旧 envOps* 逻辑）。
 * 数据存放在 localStorage('env_ops_tasks_v1')，最多保留 12 条，供 GC/日志服务器/资源池注册的进度条使用。
 */
import { ref } from 'vue';
import { currentProduct } from './environmentsModel';

export type EnvOpsKind = 'gc' | 'log_server' | 'rp_register' | string;
export type EnvOpsStatus = 'running' | 'success' | 'failed';

export interface EnvOpsTask {
  id: string;
  kind: EnvOpsKind;
  label: string;
  product: string;
  target: string;
  status: EnvOpsStatus;
  message: string;
  done: number;
  total: number;
  taskId: string | null;
  items: unknown[] | null;
  startedAt: number;
  finishedAt: number | null;
}

const STORAGE_KEY = 'env_ops_tasks_v1';
const KEEP = 12;
const STALE_MS = 10 * 60 * 1000;

export const envOpsTasks = ref<EnvOpsTask[]>([]);

const kindLabels: Record<string, string> = {
  gc: '存储垃圾处理',
  log_server: '部署日志服务器',
  rp_register: '注册资源池',
};

export function envOpsLabel(kind: string): string {
  return kindLabels[kind] || kind;
}

function isTask(value: unknown): value is EnvOpsTask {
  if (!value || typeof value !== 'object') return false;
  const task = value as Partial<EnvOpsTask>;
  return typeof task.id === 'string' && typeof task.kind === 'string' && typeof task.status === 'string';
}

/** 读取并清洗本地任务列表（丢弃无 product 的旧记录、把超时的 running 标为 failed）。 */
export function envOpsLoad(): void {
  let raw: unknown;
  try {
    raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
  } catch {
    raw = [];
  }
  const now = Date.now();
  const list: EnvOpsTask[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!isTask(item) || !item.product) continue;
    const task = { ...item };
    if (
      task.status === 'running' &&
      !task.taskId &&
      now - Number(task.startedAt || 0) > STALE_MS
    ) {
      task.status = 'failed';
      task.message = '页面刷新或连接中断，执行结果未知，请到环境上核对';
      task.finishedAt = now;
    }
    list.push(task);
  }
  envOpsTasks.value = list.slice(0, KEEP);
  envOpsSave();
}

export function envOpsSave(): void {
  try {
    const merged = new Map<string, EnvOpsTask>();
    for (const task of envOpsTasks.value) merged.set(task.id, task);
    let stored: unknown;
    try {
      stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    } catch {
      stored = [];
    }
    for (const item of Array.isArray(stored) ? stored : []) {
      if (isTask(item) && item.status === 'running' && !merged.has(item.id)) {
        merged.set(item.id, item);
      }
    }
    const list = [...merged.values()]
      .sort((a, b) => (Number(b.startedAt) || 0) - (Number(a.startedAt) || 0))
      .slice(0, KEEP);
    envOpsTasks.value = list;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* 存储不可用时忽略 */
  }
}

export function envOpsStart(
  kind: EnvOpsKind,
  target: string,
  extra: { total?: number; taskId?: string | null; items?: unknown[] | null; product?: string } = {},
): EnvOpsTask {
  const task: EnvOpsTask = {
    id: `op-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    kind,
    label: envOpsLabel(kind),
    product: extra.product || currentProduct(),
    target: target || '-',
    status: 'running',
    message: '已下发，等待执行',
    done: 0,
    total: extra.total || 0,
    taskId: extra.taskId ?? null,
    items: extra.items ?? null,
    startedAt: Date.now(),
    finishedAt: null,
  };
  envOpsTasks.value = [task, ...envOpsTasks.value].slice(0, KEEP);
  envOpsSave();
  return task;
}

export function envOpsFinish(
  id: string,
  status: Exclude<EnvOpsStatus, 'running'>,
  message?: string,
): void {
  const task = envOpsTasks.value.find((item) => item.id === id);
  if (!task) return;
  task.status = status;
  task.message = message || (status === 'success' ? '已完成' : '执行失败');
  task.finishedAt = Date.now();
  envOpsSave();
  window.showToast?.(`${task.label}${status === 'success' ? '完成：' : '失败：'}${task.message}`, status === 'success' ? 'success' : 'error');
}

/** 更新指定 gc 任务进度；完成时写入汇总文案并结束任务。 */
export function envOpsSyncGc(clusterIp: string, task: EnvOpsTask, data: { items?: unknown[]; done?: boolean }): void {
  const items = Array.isArray(data.items) ? data.items : [];
  const active =
    envOpsTasks.value.find((item) => item.id === task.id) ??
    envOpsTasks.value.find(
      (item) =>
        item.kind === 'gc' &&
        item.target === clusterIp &&
        item.taskId === task.taskId &&
        item.status === 'running',
    );
  if (!active) return;
  if (items.length) {
    active.items = items;
    active.total = items.length;
    let cleaned = 0;
    let freedMB = 0;
    let failed = 0;
    let completed = 0;
    for (const raw of items) {
      const item = raw as Record<string, unknown>;
      const step = String(item.step ?? item.status ?? '');
      const itemFailed = !!item.error || step === 'failed' || step === 'fail' || step === 'error';
      if (itemFailed) failed += 1;
      if (itemFailed || step === 'done' || step === 'success' || step === 'completed') completed += 1;
      cleaned += Number(item.cleaned) || 0;
      freedMB += Number(item.freedMB ?? item.freed_mb) || 0;
    }
    active.done = completed;
    if (data.done) {
      let message: string;
      if (failed) message = `完成，${failed} 个存储处理失败`;
      else if (cleaned > 0) message = `清理 ${cleaned} 个文件，释放 ${freedMB} MB`;
      else message = '未发现垃圾文件';
      envOpsFinish(active.id, failed ? 'failed' : 'success', message);
      return;
    }
    active.message = `已处理 ${active.done}/${active.total}`;
    envOpsSave();
    return;
  }
  if (data.done) envOpsFinish(active.id, 'success', '未发现垃圾文件');
}

/** 已运行时长文案（旧 envOpsElapsed）。 */
export function envOpsElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m${totalSeconds % 60}s`;
  const hours = Math.floor(totalMinutes / 60);
  return `${hours}h${totalMinutes % 60}m`;
}

/** 当前产品下的任务（最新在前）。 */
export function currentProductTasks(): EnvOpsTask[] {
  const product = currentProduct();
  return envOpsTasks.value.filter((task) => task.product === product);
}

/** 清理当前产品下已结束的任务。 */
export function envOpsClearFinished(): void {
  const product = currentProduct();
  envOpsTasks.value = envOpsTasks.value.filter(
    (task) => task.product !== product || task.status === 'running',
  );
  envOpsSave();
}
