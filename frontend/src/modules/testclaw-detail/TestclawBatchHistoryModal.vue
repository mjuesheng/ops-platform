<script setup lang="ts">
/**
 * TestclawBatchHistoryModal.vue — 「历次下发」批次历史弹窗
 *
 * 职责：打开时按旧 tcShowBatchHistory / tcRenderBatchHistory / tcToggleBatchDetail / tcJumpToProblem 口径
 *       拉取批次列表渲染历史行，支持展开批次下发明细、重投失败批次、点击问题定位（emit open-anomaly）；
 *       initialBatchId 提供时自动展开并滚动到对应批次（旧 tcOpenBatchFromUrl 行为）。
 * 数据来源：GET /api/testclaw/results/:id/batches、GET /api/testclaw/batches/:id、
 *           GET /api/testclaw/actions（动作标签目录）、POST /api/testclaw/batches/:id/redispatch。
 * 口径：批次状态/settled/行数据/明细视图全部在 testclawBatchModel。
 */
import { computed, nextTick, reactive, ref, shallowRef, watch } from 'vue';
import { NButton } from 'naive-ui';
import { tcRequest } from '../../api/testclaw';
import { asRec, asRecArray, asStr } from './tcTypes';
import type { TcRec } from './tcTypes';
import {
  tcBatchDetailPath,
  tcBatchDetailView,
  tcBatchHistoryRow,
  tcBatchesPath,
  tcRedispatchNotice,
  tcRedispatchPath,
  type TcBatchDetailView,
  type TcBatchHistoryRow,
} from './testclawBatchModel';

const props = defineProps<{
  show: boolean;
  resultId: string | number;
  initialBatchId?: string | null;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'changed'): void;
  (e: 'open-anomaly', anomalyId: string | number): void;
}>();

interface TcBatchDetailState {
  loading: boolean;
  error: string;
  view: TcBatchDetailView | null;
}

const batches = shallowRef<TcRec[]>([]);
const catalogRef = shallowRef<TcRec | null>(null);
const loading = ref(false);
const errorText = ref('');
const expandedId = ref('');
const highlightId = ref('');
const busyId = ref('');
const detailStates = reactive<Record<string, TcBatchDetailState>>({});
let loadSeq = 0;
let detailGen = 0;

function toast(text: string, type: string): void {
  window.showToast?.(text, type);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const rows = computed<TcBatchHistoryRow[]>(() => batches.value.map(b => tcBatchHistoryRow(b)));

function rowById(id: string): TcRec | undefined {
  return batches.value.find(b => asStr(b.id) === id);
}

function detailState(id: string): TcBatchDetailState | null {
  return detailStates[id] || null;
}

function detailView(id: string): TcBatchDetailView | null {
  return detailStates[id]?.view || null;
}

async function ensureCatalog(): Promise<void> {
  if (catalogRef.value) return;
  try {
    const res = await tcRequest('GET', '/api/testclaw/actions');
    if (res.ok) catalogRef.value = asRec(res.data);
  } catch {
    // 目录拉不到时动作标签退回内置兜底（tcActionLabel 自带 fallback）
    catalogRef.value = null;
  }
}

async function loadBatches(): Promise<boolean> {
  const seq = ++loadSeq;
  const gen = ++detailGen;
  loading.value = true;
  errorText.value = '';
  batches.value = [];
  expandedId.value = '';
  highlightId.value = '';
  for (const key of Object.keys(detailStates)) delete detailStates[key];
  try {
    const res = await tcRequest('GET', tcBatchesPath(props.resultId));
    if (seq !== loadSeq || gen !== detailGen) return false;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = asRec(res.data);
    batches.value = Array.isArray(data.batches) ? asRecArray(data.batches) : [];
    return true;
  } catch (e) {
    if (seq !== loadSeq || gen !== detailGen) return false;
    errorText.value = `加载失败：${errMsg(e)}`;
    return true;
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function loadDetail(batchId: string): Promise<void> {
  const gen = detailGen;
  const state = reactive<TcBatchDetailState>({ loading: true, error: '', view: null });
  detailStates[batchId] = state;
  await ensureCatalog();
  try {
    const res = await tcRequest('GET', tcBatchDetailPath(batchId));
    if (gen !== detailGen || detailStates[batchId] !== state) return;
    const data = asRec(res.data);
    state.loading = false;
    if (!res.ok || !data.success) {
      const rawMsg = data.message;
      state.error = `加载失败：${(typeof rawMsg === 'string' && rawMsg) || `HTTP ${res.status}`}`;
      return;
    }
    state.view = tcBatchDetailView(res.data, catalogRef.value);
  } catch (e) {
    if (gen !== detailGen || detailStates[batchId] !== state) return;
    state.loading = false;
    state.error = `加载失败：${errMsg(e)}`;
  }
}

async function toggleDetail(row: TcBatchHistoryRow): Promise<void> {
  if (expandedId.value === row.id) {
    expandedId.value = '';
    return;
  }
  expandedId.value = row.id;
  if (detailStates[row.id]) return;
  await loadDetail(row.id);
}

async function open(): Promise<void> {
  const [current] = await Promise.all([loadBatches(), ensureCatalog()]);
  if (!current) return;
  const initId = props.initialBatchId ? String(props.initialBatchId) : '';
  if (initId && rowById(initId)) {
    highlightId.value = initId;
    expandedId.value = initId;
    await loadDetail(initId);
    await nextTick();
    document.getElementById(`tc-batch-row-${initId}`)?.scrollIntoView({ block: 'center' });
  }
}

watch(
  [() => props.show, () => props.resultId],
  ([show]) => {
    if (show) void open();
    else {
      loadSeq += 1;
      detailGen += 1;
      loading.value = false;
      expandedId.value = '';
    }
  },
  { immediate: true },
);

async function redispatch(row: TcBatchHistoryRow): Promise<void> {
  if (busyId.value) return;
  busyId.value = row.id;
  try {
    const res = await tcRequest('POST', tcRedispatchPath(row.id));
    const notice = tcRedispatchNotice(res.data);
    toast(notice.text, notice.type);
    busyId.value = '';
    await loadBatches();
    emit('changed');
    emit('close');
  } catch (e) {
    toast(`重投异常：${errMsg(e)}`, 'error');
    busyId.value = '';
  }
}

function jumpToProblem(anomalyId: string): void {
  if (!anomalyId) return;
  emit('close');
  emit('open-anomaly', anomalyId);
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="show"
      id="tc-batch-history"
      class="tc-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="历次下发"
      @click.self="emit('close')"
    >
      <div class="tc-modal tc-history-box">
        <div class="tc-modal-header">
          <h2><span class="icon">🗂</span> 历次下发（{{ batches.length }}）</h2>
          <button type="button" class="tc-modal-close" title="关闭" aria-label="关闭" @click="emit('close')">×</button>
        </div>
        <div class="tc-modal-body">
          <div v-if="loading" class="tc-history-empty">加载中…</div>
          <div v-else-if="errorText" class="tc-history-empty tc-history-error">{{ errorText }}</div>
          <div v-else-if="!rows.length" class="tc-history-empty">还没有下发记录</div>
          <div v-else class="tc-history-table" role="table" aria-label="历次下发记录">
            <div class="tc-history-row tc-history-head" role="row">
              <span role="columnheader">批次</span>
              <span role="columnheader">次序</span>
              <span role="columnheader">状态</span>
              <span role="columnheader">完成</span>
              <span role="columnheader">下发时间</span>
              <span role="columnheader">操作</span>
            </div>
            <template v-for="row in rows" :key="row.id">
              <div
                :id="row.rowId"
                class="tc-history-row tc-history-data-row"
                :class="{ 'tc-history-row-active': highlightId === row.id }"
                role="row"
              >
                <span>#{{ row.id }}</span>
                <span>{{ row.orderText }}</span>
                <span :style="{ color: row.statusColor }">{{ row.statusText }}</span>
                <span>{{ row.progressText }}</span>
                <span class="tc-history-time">{{ row.createTime }}</span>
                <span class="tc-history-ops">
                  <NButton size="tiny" @click="toggleDetail(row)">
                    {{ expandedId === row.id ? '收起' : row.detailText }}
                  </NButton>
                  <NButton
                    v-if="row.canRedispatch"
                    size="tiny"
                    :loading="busyId === row.id"
                    :disabled="!!busyId"
                    @click="redispatch(row)"
                  >
                    {{ row.redispatchText }}
                  </NButton>
                </span>
              </div>
              <div
                v-if="expandedId === row.id"
                :id="`tc-batch-detail-${row.id}`"
                class="tc-batch-detail"
                role="row"
              >
                <div v-if="detailState(row.id)?.loading" class="tc-detail-loading">加载中…</div>
                <div v-else-if="detailState(row.id)?.error" class="tc-detail-error">
                  {{ detailState(row.id)?.error }}
                </div>
                <template v-else-if="detailView(row.id)">
                  <template v-if="detailView(row.id)?.kind === 'actions'">
                    <div class="tc-detail-table" role="table" aria-label="批次下发明细">
                      <div class="tc-detail-row tc-detail-head" role="row">
                        <span role="columnheader">问题ID</span>
                        <span role="columnheader">下发的动作</span>
                        <span role="columnheader">补充说明</span>
                        <span role="columnheader">状态</span>
                        <span role="columnheader">失败/不符原因</span>
                      </div>
                      <div
                        v-for="a in detailView(row.id)?.actions || []"
                        :key="a.key"
                        class="tc-detail-row"
                        :class="{ 'tc-detail-row-failed': a.failed }"
                        role="row"
                        :data-anomaly-id="a.anomalyId"
                      >
                        <span class="tc-detail-anomaly">
                          <button
                            type="button"
                            class="tc-anomaly-link"
                            :disabled="!a.hasAnomaly"
                            @click="jumpToProblem(a.anomalyId)"
                          >
                            {{ a.anomalyLabel }}
                          </button>
                          <NButton
                            v-if="a.hasAnomaly"
                            size="tiny"
                            @click="jumpToProblem(a.anomalyId)"
                          >
                            {{ a.jumpText }}
                          </NButton>
                        </span>
                        <span>{{ a.actionLabel }}</span>
                        <span class="tc-detail-note" :title="a.hasNote ? a.note : ''">{{ a.note }}</span>
                        <span :style="{ color: a.stateColor }">{{ a.stateLabel }}</span>
                        <span class="tc-detail-why">{{ a.errorText }}</span>
                      </div>
                    </div>
                  </template>
                  <template v-else-if="detailView(row.id)?.kind === 'legacy'">
                    <div
                      v-for="it in detailView(row.id)?.legacy || []"
                      :key="it.key"
                      class="tc-detail-legacy-row"
                      :data-anomaly-id="it.anomalyId"
                    >
                      问题 <b>#{{ it.anomalyId || '?' }}</b> · {{ it.state }}
                      <span v-if="it.errorText" class="tc-detail-why"> · {{ it.errorText }}</span>
                    </div>
                  </template>
                  <div v-else class="tc-detail-loading">
                    {{ detailView(row.id)?.emptyText }}
                  </div>
                </template>
              </div>
            </template>
          </div>
        </div>
        <div class="tc-modal-footer">
          <NButton size="small" @click="emit('close')">关闭</NButton>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tc-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--overlay);
}
.tc-modal {
  display: flex;
  flex-direction: column;
  max-height: 88vh;
  overflow: hidden;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 8px);
  background: var(--surface-solid, var(--surface-2));
  box-shadow: 0 12px 32px var(--shadow);
}
.tc-history-box {
  width: 760px;
  max-width: 100%;
}
.tc-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--bd);
}
.tc-modal-header h2 {
  margin: 0;
  color: var(--t);
  font-size: var(--fs-15, 15px);
  font-weight: var(--fw-600, 600);
}
.tc-modal-close {
  border: 0;
  background: var(--surface-2);
  color: var(--t2);
  font-size: var(--fs-16, 16px);
  line-height: 1;
  cursor: pointer;
}
.tc-modal-body {
  padding: 14px 16px;
  overflow: auto;
}
.tc-modal-footer {
  display: flex;
  justify-content: flex-end;
  padding: 12px 16px;
  border-top: 1px solid var(--bd);
}
.tc-history-empty {
  padding: 12px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  text-align: center;
}
.tc-history-error {
  color: var(--r);
}
.tc-history-table {
  width: 100%;
  font-size: var(--fs-12, 12px);
}
.tc-history-row {
  display: grid;
  grid-template-columns: 64px 76px 86px 1fr 150px 120px;
  gap: 8px;
  align-items: center;
  padding: 6px 8px;
  border-bottom: 1px solid var(--bd);
}
.tc-history-head {
  background: var(--surface-2);
  color: var(--t2);
  font-weight: var(--fw-500, 500);
}
.tc-history-data-row {
  color: var(--t);
}
.tc-history-row-active {
  background: var(--surface-hover, var(--surface-2));
}
.tc-history-time {
  color: var(--t2);
}
.tc-history-ops {
  display: flex;
  flex-wrap: nowrap;
  gap: 4px;
}
.tc-batch-detail {
  padding: 10px 12px;
  border-bottom: 1px solid var(--bd);
  background: var(--surface-2);
  color: var(--t2);
}
.tc-detail-loading {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}
.tc-detail-error {
  color: var(--r);
  font-size: var(--fs-12, 12px);
}
.tc-detail-table {
  width: 100%;
  font-size: var(--fs-12, 12px);
}
.tc-detail-row {
  display: grid;
  grid-template-columns: 120px 1fr 1.2fr 80px 1.2fr;
  gap: 6px;
  align-items: center;
  padding: 4px 6px;
}
.tc-detail-head {
  color: var(--t2);
  font-weight: var(--fw-500, 500);
}
.tc-detail-row-failed {
  border-left: 2px solid var(--r);
}
.tc-detail-anomaly {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.tc-anomaly-link {
  padding: 0 4px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 4px);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--fs-11, 11px);
  cursor: pointer;
}
.tc-anomaly-link:disabled {
  cursor: default;
}
.tc-detail-note {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tc-detail-why {
  color: var(--r);
}
.tc-detail-legacy-row {
  padding: 3px 0;
  color: var(--t);
  font-size: var(--fs-12, 12px);
}
</style>
