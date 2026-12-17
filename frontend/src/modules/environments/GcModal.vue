<script setup lang="ts">
/**
 * GC 存储垃圾处理弹窗（旧 Web_UI/pages/environments.js openGcModal 等逻辑）。
 * 选择阶段加载存储列表，开始扫描后进入进度阶段并每 2 秒轮询；
 * GC 进度同步到 envOps 运维动作条（envOpsStart / envOpsSyncGc）。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { NButton, NCheckbox, NEmpty, NProgress } from 'naive-ui';
import { Check, Circle, LoaderCircle, X } from 'lucide-vue-next';
import EnvDialog from './EnvDialog.vue';
import { fetchGcList, fetchGcStatus, startGcScan } from '../../api/environments';
import type { GcStorageItem } from '../../api/environments';
import { envOpsStart, envOpsSyncGc, envOpsTasks } from './envOps';
import type { EnvOpsTask } from './envOps';

const props = withDefaults(
  defineProps<{
    open: boolean;
    clusterIp: string;
    initialProgress?: { taskId: string; items?: unknown[] } | null;
  }>(),
  { initialProgress: null },
);
const emit = defineEmits<{ close: [] }>();

const POLL_MS = 2000;

type Phase = 'select' | 'progress';
type StepKey = 'pending' | 'scanning' | 'querying' | 'deleting' | 'done' | 'error';
type SummaryTone = 'ok' | 'error' | 'muted';

interface ProgressRow {
  key: string;
  name: string;
  step: StepKey;
  statusText: string;
  message: string;
  cleaned: number;
  freedMB: number;
  error: string;
}

const STEP_LABEL: Record<StepKey, string> = {
  pending: '待处理',
  scanning: '扫描中',
  querying: '查询中',
  deleting: '删除中',
  done: '完成',
  error: '失败',
};

const phase = ref<Phase>('select');
const loading = ref(false);
const scanning = ref(false);
const listError = ref('');
const storages = ref<GcStorageItem[]>([]);
const selectedIds = ref<string[]>([]);
const progressItems = ref<unknown[]>([]);
const statusSummary = ref<Record<string, unknown> | null>(null);
const activeTask = ref<EnvOpsTask | null>(null);
const done = ref(false);
const summaryError = ref('');
let pollTimer: number | undefined;
let pollToken = 0;
let loadToken = 0;

function toast(message: string, type = 'info'): void {
  window.showToast?.(message, type);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  return String(value);
}

function numberOf(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function storageId(item: GcStorageItem): string {
  const raw = item.id ?? item.storage_id;
  return raw === undefined || raw === null ? '' : String(raw);
}

function storageName(item: GcStorageItem): string {
  return item.name || storageId(item) || '未命名存储';
}

function storageTypeLabel(item: GcStorageItem): string {
  return item.type === 'volume' ? '虚拟卷' : '存储';
}

const allSelected = computed(
  () => storages.value.length > 0 && selectedIds.value.length === storages.value.length,
);
const someSelected = computed(() => selectedIds.value.length > 0 && !allSelected.value);

function isSelected(id: string): boolean {
  return selectedIds.value.includes(id);
}

function setSelected(id: string, checked: boolean): void {
  const set = new Set(selectedIds.value);
  if (checked) set.add(id);
  else set.delete(id);
  selectedIds.value = [...set];
}

function toggleAll(checked: boolean): void {
  selectedIds.value = checked ? storages.value.map(storageId).filter((id) => id !== '') : [];
}

const canScan = computed(
  () => selectedIds.value.length > 0 && !scanning.value && !loading.value,
);

function stopPolling(): void {
  pollToken += 1;
  if (pollTimer !== undefined) {
    window.clearInterval(pollTimer);
    pollTimer = undefined;
  }
}

function resetState(): void {
  loadToken += 1;
  stopPolling();
  phase.value = 'select';
  loading.value = false;
  scanning.value = false;
  listError.value = '';
  storages.value = [];
  selectedIds.value = [];
  progressItems.value = [];
  statusSummary.value = null;
  activeTask.value = null;
  done.value = false;
  summaryError.value = '';
}

function requestClose(): void {
  stopPolling();
  emit('close');
}

function findRunningTask(): EnvOpsTask | null {
  return (
    envOpsTasks.value.find(
      (task) => task.kind === 'gc' && task.target === props.clusterIp && task.status === 'running',
    ) ?? null
  );
}

async function loadStorages(token: number): Promise<void> {
  loading.value = true;
  listError.value = '';
  try {
    const data = await fetchGcList(props.clusterIp);
    if (token !== loadToken) return;
    if (data.code !== 0) {
      listError.value = `获取存储列表失败: ${data.msg}`;
      toast(`获取存储列表失败: ${data.msg}`, 'error');
      return;
    }
    const items = Array.isArray(data.data) ? data.data : [];
    storages.value = items;
    selectedIds.value = items.map(storageId).filter((id) => id !== '');
    if (items.length === 0) {
      toast('该集群没有可用存储', 'warn');
    }
  } catch (err) {
    if (token !== loadToken) return;
    const message = err instanceof Error ? err.message : String(err);
    listError.value = `获取存储列表失败: ${message}`;
    toast(`获取存储列表失败: ${message}`, 'error');
  } finally {
    if (token === loadToken) loading.value = false;
  }
}

function stepOf(item: Record<string, unknown>): StepKey {
  const raw = textOf(item.step) || textOf(item.status);
  if (!raw && item.error) return 'error';
  if (raw === 'done' || raw === 'success' || raw === 'completed') return 'done';
  if (raw === 'error' || raw === 'failed' || raw === 'fail') return 'error';
  if (raw === 'scanning' || raw === 'querying' || raw === 'deleting') return raw;
  if (raw === 'pending' || raw === 'waiting') return 'pending';
  return raw ? 'scanning' : 'pending';
}

const progressRows = computed<ProgressRow[]>(() =>
  progressItems.value.map((raw, index) => {
    const item = asRecord(raw);
    const id = textOf(item.id) || textOf(item.storage_id) || textOf(item.name) || String(index);
    const step = stepOf(item);
    return {
      key: `${id}-${index}`,
      name: textOf(item.name) || textOf(item.id) || `存储 ${index + 1}`,
      step,
      statusText: STEP_LABEL[step],
      message: textOf(item.message),
      cleaned: numberOf(item.cleaned),
      freedMB: numberOf(item.freedMB ?? item.freed_mb),
      error: textOf(item.error),
    };
  }),
);

const finishedCount = computed(
  () => progressRows.value.filter((row) => row.step === 'done' || row.step === 'error').length,
);

const progressPercent = computed(() => {
  if (done.value) return 100;
  const total = progressRows.value.length;
  if (!total) return 0;
  return Math.round((finishedCount.value / total) * 100);
});

const progressCountText = computed(
  () => `已处理 ${finishedCount.value}/${progressRows.value.length}`,
);

function summaryTotals(): { total: number; cleaned: number; freedMB: number; failed: number } {
  const rows = progressRows.value;
  const summary = statusSummary.value ?? {};
  const failed = rows.filter((row) => row.step === 'error').length;
  const cleaned =
    summary.cleaned !== undefined
      ? numberOf(summary.cleaned)
      : rows.reduce((sum, row) => sum + row.cleaned, 0);
  const freedMB =
    summary.freedMB !== undefined
      ? numberOf(summary.freedMB)
      : rows.reduce((sum, row) => sum + row.freedMB, 0);
  const total = numberOf(summary.total) || rows.length;
  return { total, cleaned, freedMB, failed };
}

const summaryText = computed(() => {
  if (summaryError.value) return summaryError.value;
  if (!done.value) return '';
  const { total, cleaned, freedMB, failed } = summaryTotals();
  if (failed > 0) return `完成：共处理 ${total} 个存储，${failed} 个存储处理失败`;
  if (cleaned > 0) return `完成：共处理 ${total} 个存储，清理 ${cleaned} 个文件，释放 ${freedMB} MB`;
  return `完成：共处理 ${total} 个存储，未发现垃圾文件`;
});

const summaryTone = computed<SummaryTone>(() => {
  if (summaryError.value) return 'error';
  if (!done.value) return 'muted';
  const { cleaned, failed } = summaryTotals();
  if (failed > 0) return 'error';
  return cleaned > 0 ? 'ok' : 'muted';
});

function startPolling(taskId: string): void {
  stopPolling();
  const token = pollToken;

  const tick = async (): Promise<void> => {
    try {
      const data = await fetchGcStatus(taskId);
      if (token !== pollToken) return;
      if (data.code !== 0) {
        const message = data.msg || '未知错误';
        stopPolling();
        summaryError.value = `GC 任务状态获取失败：${message}`;
        toast(message, 'error');
        return;
      }
      const body = data.data;
      if (!body) return;
      const statusItems = Array.isArray(body.items) ? body.items : [];
      if (statusItems.length) progressItems.value = statusItems;
      const bodyRecord = asRecord(body);
      statusSummary.value = bodyRecord.summary ? asRecord(bodyRecord.summary) : null;
      const isDone = !!body.done;
      const task =
        activeTask.value ??
        findRunningTask() ??
        envOpsStart('gc', props.clusterIp, {
          taskId,
          total: progressItems.value.length,
          items: progressItems.value,
        });
      activeTask.value = task;
      const syncItems = statusItems.length ? statusItems : progressItems.value;
      envOpsSyncGc(props.clusterIp, task, { items: syncItems, done: isDone });
      if (isDone) {
        done.value = true;
        stopPolling();
      }
    } catch {
      /* 网络异常时保持轮询（旧实现同样忽略单次失败） */
    }
  };

  void tick();
  pollTimer = window.setInterval(() => {
    void tick();
  }, POLL_MS);
}

function enterProgress(taskId: string, items: unknown[], task: EnvOpsTask | null): void {
  phase.value = 'progress';
  progressItems.value = items;
  statusSummary.value = null;
  activeTask.value = task;
  done.value = false;
  summaryError.value = '';
  startPolling(taskId);
}

async function startScan(): Promise<void> {
  if (scanning.value) return;
  const ids = storages.value
    .map(storageId)
    .filter((id) => id !== '' && selectedIds.value.includes(id));
  if (ids.length === 0) {
    toast('请至少选择一个存储', 'warn');
    return;
  }
  scanning.value = true;
  try {
    const data = await startGcScan(props.clusterIp, ids);
    if (data.code !== 0) {
      toast(`启动失败: ${data.msg}`, 'error');
      return;
    }
    const taskId = data.data?.taskId;
    if (!taskId) {
      toast('启动失败: 未返回任务 ID', 'error');
      return;
    }
    const selected = storages.value
      .filter((item) => ids.includes(storageId(item)))
      .map((item) => ({ id: storageId(item), name: storageName(item) }));
    const task = envOpsStart('gc', props.clusterIp, {
      taskId,
      total: selected.length,
      items: selected,
    });
    enterProgress(taskId, selected, task);
  } catch (err) {
    toast(`请求失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    scanning.value = false;
  }
}

function activate(): void {
  resetState();
  const initial = props.initialProgress;
  if (initial && initial.taskId) {
    const running = findRunningTask();
    const items = Array.isArray(initial.items)
      ? initial.items
      : Array.isArray(running?.items)
        ? running.items
        : [];
    const task =
      running ??
      envOpsStart('gc', props.clusterIp, {
        taskId: initial.taskId,
        total: items.length,
        items,
      });
    enterProgress(initial.taskId, items, task);
    return;
  }
  const token = loadToken;
  void loadStorages(token);
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) activate();
    else resetState();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  loadToken += 1;
  stopPolling();
});
</script>

<template>
  <EnvDialog
    :open="open"
    title="存储垃圾处理"
    width="min(700px, calc(100vw - 32px))"
    @close="requestClose"
  >
    <div class="gc-body">
      <div class="gc-cluster">集群: {{ clusterIp }}</div>

      <template v-if="phase === 'select'">
        <div class="gc-hint">选择要处理的存储（默认全部）</div>
        <div v-if="loading" class="gc-state">正在加载存储列表…</div>
        <div v-else-if="listError" id="gc-list-error" class="gc-state gc-state-error">
          {{ listError }}
        </div>
        <template v-else-if="storages.length">
          <div class="gc-select-all">
            <NCheckbox
              :checked="allSelected"
              :indeterminate="someSelected"
              :disabled="scanning"
              @update:checked="toggleAll"
            >
              全选（{{ selectedIds.length }}/{{ storages.length }}）
            </NCheckbox>
          </div>
          <div id="gc-storage-list" class="gc-list">
            <NCheckbox
              v-for="item in storages"
              :key="storageId(item)"
              class="gc-row"
              :class="{ 'gc-row-off': !isSelected(storageId(item)) }"
              :checked="isSelected(storageId(item))"
              :disabled="scanning"
              @update:checked="(checked) => setSelected(storageId(item), checked)"
            >
              <span class="gc-row-name">{{ storageName(item) }}</span>
              <span class="gc-row-type">{{ storageTypeLabel(item) }}</span>
            </NCheckbox>
          </div>
        </template>
        <NEmpty v-else description="该集群没有可用存储" class="gc-empty" />
      </template>

      <template v-else>
        <div id="gc-storage-list" class="gc-list">
          <div
            v-for="row in progressRows"
            :key="row.key"
            class="gc-progress-row"
            :class="`gc-progress-row--${row.step}`"
          >
            <span class="gc-progress-icon">
              <Check v-if="row.step === 'done'" :size="14" aria-hidden="true" />
              <X v-else-if="row.step === 'error'" :size="14" aria-hidden="true" />
              <Circle v-else-if="row.step === 'pending'" :size="12" aria-hidden="true" />
              <LoaderCircle v-else :size="14" class="gc-spin" aria-hidden="true" />
            </span>
            <span class="gc-progress-name">{{ row.name }}</span>
            <span class="gc-progress-status">{{ row.statusText }}</span>
            <span class="gc-progress-detail">
              <span v-if="row.cleaned > 0">清理 {{ row.cleaned }} 个文件</span>
              <span v-if="row.freedMB > 0">释放 {{ row.freedMB }} MB</span>
              <span v-if="row.error" class="gc-progress-error">错误：{{ row.error }}</span>
              <span v-if="row.message">{{ row.message }}</span>
            </span>
          </div>
        </div>
        <div v-if="!progressRows.length" class="gc-state">等待任务状态…</div>
        <div class="gc-progress-bar">
          <NProgress
            type="line"
            :percentage="progressPercent"
            :height="6"
            :show-indicator="false"
          />
          <div class="gc-progress-count">{{ progressCountText }} · {{ progressPercent }}%</div>
        </div>
        <div
          v-if="summaryText"
          id="gc-summary"
          class="gc-summary"
          :class="`gc-summary--${summaryTone}`"
        >
          {{ summaryText }}
        </div>
      </template>
    </div>

    <template #footer>
      <template v-if="phase === 'select'">
        <NButton :disabled="scanning" @click="requestClose">关闭</NButton>
        <NButton
          id="gc-start-btn"
          type="primary"
          :loading="scanning"
          :disabled="!canScan"
          @click="startScan"
        >
          开始扫描
        </NButton>
      </template>
      <NButton v-else @click="requestClose">结束</NButton>
    </template>
  </EnvDialog>
</template>

<style scoped>
.gc-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gc-cluster {
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
}
.gc-hint {
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
}
.gc-state {
  padding: 12px 0;
  color: var(--t2);
  font-size: var(--env-body-font, 13px);
}
.gc-state-error {
  color: var(--r);
}
.gc-select-all {
  padding: 2px 0;
  font-size: var(--env-body-font, 13px);
}
.gc-list {
  display: flex;
  flex-direction: column;
  max-height: 300px;
  padding: 0 12px;
  overflow-y: auto;
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm, 8px);
  background: var(--surface-3);
}
.gc-row {
  display: flex;
  width: 100%;
  align-items: center;
  padding: 10px 0;
  border-bottom: 1px solid var(--row-border);
}
.gc-row-off {
  opacity: 0.4;
}
.gc-row :deep(.n-checkbox__label) {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 10px;
}
.gc-row-name {
  flex: 1;
  color: var(--t);
  font-size: var(--env-body-font, 13px);
}
.gc-row-type {
  color: var(--t2);
  font-size: var(--env-small-font, 11px);
}
.gc-empty {
  padding: 16px 0;
}
.gc-progress-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 1px solid var(--row-border);
}
.gc-progress-icon {
  display: inline-flex;
  width: 18px;
  justify-content: center;
  color: var(--t2);
}
.gc-progress-row--done .gc-progress-icon {
  color: var(--g);
}
.gc-progress-row--error .gc-progress-icon {
  color: var(--r);
}
.gc-progress-row--scanning .gc-progress-icon,
.gc-progress-row--querying .gc-progress-icon,
.gc-progress-row--deleting .gc-progress-icon {
  color: var(--c);
}
.gc-progress-name {
  flex: 1;
  color: var(--t);
  font-size: var(--env-body-font, 13px);
}
.gc-progress-status {
  color: var(--t2);
  font-size: var(--env-small-font, 11px);
}
.gc-progress-detail {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--t2);
  font-size: var(--env-small-font, 11px);
}
.gc-progress-error {
  color: var(--r);
}
.gc-spin {
  animation: gc-spin 1s linear infinite;
}
@keyframes gc-spin {
  to {
    transform: rotate(360deg);
  }
}
.gc-progress-bar {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.gc-progress-count {
  color: var(--t2);
  font-size: var(--env-small-font, 11px);
  text-align: right;
}
.gc-summary {
  padding: 10px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 8px);
  background: var(--surface-3);
  font-size: var(--env-body-font, 13px);
}
.gc-summary--ok {
  border-color: var(--g);
  color: var(--g);
}
.gc-summary--error {
  border-color: var(--r);
  color: var(--r);
}
.gc-summary--muted {
  color: var(--t2);
}
</style>
