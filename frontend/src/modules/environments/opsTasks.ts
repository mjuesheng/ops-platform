/**
 * 环境页「运维动作」任务条状态（持久化到 localStorage env_ops_tasks_v1）。
 * 环境管理页内的存储垃圾处理、日志服务器部署、资源池注册共用。
 */
import { computed, reactive } from 'vue';

export const OPS_TASKS_KEY = 'env_ops_tasks_v1';
export const OPS_TASKS_KEEP = 12;
/** running 但无 taskId 超过该时长视为页面中断。 */
const STALE_RUNNING_MS = 10 * 60 * 1000;

export type OpsTaskStatus = 'running' | 'success' | 'failed';

export interface OpsTaskItem {
  id?: string | number;
  name?: string;
  [key: string]: unknown;
}

export interface OpsTask {
  id: string;
  kind: string;
  label: string;
  product: string;
  target: string;
  status: OpsTaskStatus;
  message: string;
  done: number;
  total: number;
  taskId: string | null;
  items: OpsTaskItem[] | null;
  startedAt: number;
  finishedAt: number | null;
}

const state = reactive<{ tasks: OpsTask[]; loaded: boolean }>({ tasks: [], loaded: false });

/** 当前产品（PlatformProduct 只在切换时整页刷新，页面生命周期内固定）。 */
export function opsProduct(): string {
  const product = window.PlatformProduct?.current?.();
  return String(product || 'hci').toLowerCase();
}

/** 动作类型 → 展示标签。 */
export function opsLabel(kind: string): string {
  if (kind === 'gc') return '存储垃圾处理';
  if (kind === 'log_server') return '部署日志服务器';
  if (kind === 'rp_register') return '注册资源池';
  return kind;
}

function coerceTask(raw: unknown): OpsTask | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (!record.product) return null;
  const status = record.status === 'success' || record.status === 'failed' ? record.status : 'running';
  const task: OpsTask = {
    id: String(record.id || ''),
    kind: String(record.kind || ''),
    label: String(record.label || opsLabel(String(record.kind || ''))),
    product: String(record.product),
    target: String(record.target || '-'),
    status,
    message: String(record.message || ''),
    done: Number(record.done) || 0,
    total: Number(record.total) || 0,
    taskId: record.taskId ? String(record.taskId) : null,
    items: Array.isArray(record.items) ? (record.items as OpsTaskItem[]) : null,
    startedAt: Number(record.startedAt) || Date.now(),
    finishedAt: typeof record.finishedAt === 'number' ? record.finishedAt : null,
  };
  if (!task.id) return null;
  return task;
}

/** 读取并清洗 localStorage 中的任务（running 且无 taskId 超过 10 分钟判失败）。 */
export function loadOpsTasks(now: number = Date.now()): OpsTask[] {
  let raw: unknown = null;
  try {
    raw = JSON.parse(window.localStorage.getItem(OPS_TASKS_KEY) || '[]');
  } catch {
    raw = [];
  }
  const list = Array.isArray(raw) ? raw : [];
  const tasks: OpsTask[] = [];
  for (const item of list) {
    const task = coerceTask(item);
    if (!task) continue;
    if (task.status === 'running' && !task.taskId && now - task.startedAt > STALE_RUNNING_MS) {
      task.status = 'failed';
      task.message = '页面刷新或连接中断，执行结果未知，请到环境上核对';
      task.finishedAt = now;
    }
    tasks.push(task);
  }
  return tasks.slice(0, OPS_TASKS_KEEP);
}

function persist(): void {
  try {
    window.localStorage.setItem(OPS_TASKS_KEY, JSON.stringify(state.tasks.slice(0, OPS_TASKS_KEEP)));
  } catch {
    // localStorage 不可用时仅保留内存态
  }
}

function ensureLoaded(): void {
  if (state.loaded) return;
  state.tasks = loadOpsTasks();
  state.loaded = true;
}

/** 开始一个运维动作，返回任务 id。 */
export function startOpsTask(
  kind: string,
  target: string,
  extra?: { total?: number; taskId?: string | null; items?: OpsTaskItem[] | null },
): string {
  ensureLoaded();
  const id = `op-${Date.now()}-${Math.floor(Math.random() * 9000 + 1000)}`;
  state.tasks.unshift({
    id,
    kind,
    label: opsLabel(kind),
    product: opsProduct(),
    target: target || '-',
    status: 'running',
    message: '已下发，等待执行',
    done: 0,
    total: extra?.total || 0,
    taskId: extra?.taskId || null,
    items: extra?.items || null,
    startedAt: Date.now(),
    finishedAt: null,
  });
  state.tasks = state.tasks.slice(0, OPS_TASKS_KEEP);
  persist();
  return id;
}

/** 只更新字段，不弹 toast。 */
export function updateOpsTask(id: string, patch: Partial<OpsTask>): void {
  ensureLoaded();
  const task = state.tasks.find((item) => item.id === id);
  if (!task) return;
  Object.assign(task, patch);
  persist();
}

/** 收尾：写状态 + toast。 */
export function finishOpsTask(id: string, status: 'success' | 'failed', message?: string): void {
  ensureLoaded();
  const task = state.tasks.find((item) => item.id === id);
  if (!task) return;
  task.status = status;
  task.message = message || (status === 'success' ? '已完成' : '执行失败');
  task.finishedAt = Date.now();
  persist();
  window.showToast?.(`${task.label}${status === 'success' ? '完成：' : '失败：'}${task.message}`, status === 'success' ? 'success' : 'error');
}

/** 清除当前产品下已完成的任务。 */
export function clearFinishedOpsTasks(): void {
  ensureLoaded();
  const product = opsProduct();
  state.tasks = state.tasks.filter((task) => !(task.product === product && task.status !== 'running'));
  persist();
}

/** 当前产品的任务列表（供任务条 / GC 弹窗恢复使用）。 */
export const productOpsTasks = computed<OpsTask[]>(() => {
  ensureLoaded();
  const product = opsProduct();
  return state.tasks.filter((task) => task.product === product);
});

export function useOpsTasks() {
  ensureLoaded();
  return {
    tasks: productOpsTasks,
    start: startOpsTask,
    update: updateOpsTask,
    finish: finishOpsTask,
    clearFinished: clearFinishedOpsTasks,
  };
}
