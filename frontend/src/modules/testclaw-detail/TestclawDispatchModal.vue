<script setup lang="ts">
/**
 * TestclawDispatchModal.vue — 「下发前预览」弹窗
 *
 * 职责：打开时按旧 tcOpenDispatchPreview 口径拉全量异常构建预览（动作/纠正/审核三来源合并），
 *       展示裁决、将执行、意见与撤回入口；确认走旧 tcConfirmDispatch 两条路径
 *       （POST results/:id/batches 与 batches-v2）；撤回走旧 tcUndoActions。
 * 数据来源：GET /api/testclaw/results/:id（全量异常，失败时回退 props.anomalies）、
 *           GET /api/testclaw/actions（catalog 为空时加载）、POST batches / batches-v2、
 *           DELETE items/:id/actions/:groupId 或 POST items/:id/actions/rescind。
 * 口径：预览行与计数逻辑全部在 testclawBatchModel（与旧 tests/api/testclaw_dispatch_preview.test.js 一致）。
 */
import { computed, ref, shallowRef, watch } from 'vue';
import { NButton } from 'naive-ui';
import { tcRequest } from '../../api/testclaw';
import { asRec, asRecArray } from './tcTypes';
import type { TcRec } from './tcTypes';
import {
  tcDispatchBatchNotice,
  tcDispatchConfirmSteps,
  tcDispatchPreviewCounts,
  tcDispatchPreviewItems,
  tcDispatchPreviewRow,
  tcDispatchV2Notice,
  tcUndoActionsRequest,
  type TcDispatchPreviewItem,
  type TcDispatchPreviewRow,
} from './testclawBatchModel';

const props = defineProps<{
  show: boolean;
  resultId: string | number;
  anomalies: TcRec[];
  reviews: Record<string, TcRec>;
  corrections: Record<string, TcRec>;
  catalog: TcRec | null;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'dispatched'): void;
}>();

const allAnomalies = shallowRef<TcRec[]>([]);
const catalogRef = shallowRef<TcRec | null>(null);
const ready = ref(false);
const busy = ref(false);
let loadSeq = 0;

function toast(text: string, type: string): void {
  window.showToast?.(text, type);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const previewItems = computed<TcDispatchPreviewItem[]>(() =>
  tcDispatchPreviewItems(allAnomalies.value, props.reviews || {}, props.corrections || {}),
);
const rows = computed<TcDispatchPreviewRow[]>(() =>
  previewItems.value.map(item => tcDispatchPreviewRow(item, catalogRef.value)),
);
const counts = computed(() => tcDispatchPreviewCounts(previewItems.value));
const total = computed(() => previewItems.value.length);

async function fetchAll(): Promise<TcRec[] | null> {
  try {
    const res = await tcRequest(
      'GET',
      `/api/testclaw/results/${encodeURIComponent(String(props.resultId))}`,
      undefined,
      { query: { t: Date.now() } },
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = asRec(res.data);
    return Array.isArray(data.anomalies) ? asRecArray(data.anomalies) : [];
  } catch (e) {
    toast(`加载全部问题失败：${errMsg(e)}`, 'error');
    return null;
  }
}

async function ensureCatalog(): Promise<void> {
  if (props.catalog) {
    catalogRef.value = props.catalog;
    return;
  }
  if (catalogRef.value) return;
  try {
    const res = await tcRequest('GET', '/api/testclaw/actions');
    catalogRef.value = res.ok ? asRec(res.data) : null;
  } catch {
    // 动作目录拉不到时退回内置兜底标签（tcActionLabel 自带 fallback）
    catalogRef.value = null;
  }
}

async function open(): Promise<void> {
  const seq = ++loadSeq;
  ready.value = false;
  busy.value = false;
  allAnomalies.value = props.anomalies || [];
  catalogRef.value = props.catalog;
  const list = await fetchAll();
  if (seq !== loadSeq) return;
  if (list === null) {
    if (!props.anomalies || !props.anomalies.length) {
      emit('close');
      return;
    }
    allAnomalies.value = props.anomalies;
  } else {
    allAnomalies.value = list;
  }
  await ensureCatalog();
  if (seq !== loadSeq) return;
  if (!previewItems.value.length) {
    toast('没有可下发的审核记录、纠正或动作', 'warning');
    emit('close');
    return;
  }
  ready.value = true;
}

watch(
  [() => props.show, () => props.resultId],
  ([show]) => {
    if (show) void open();
    else {
      loadSeq += 1;
      ready.value = false;
      busy.value = false;
    }
  },
  { immediate: true },
);

async function confirmDispatch(): Promise<void> {
  if (busy.value) return;
  const steps = tcDispatchConfirmSteps(allAnomalies.value, props.reviews || {}, props.corrections || {});
  if (!steps.legacy && !steps.v2) {
    toast('没有可下发的审核记录或纠正', 'warning');
    emit('close');
    return;
  }
  busy.value = true;
  let ok = true;
  let changed = false;
  const id = encodeURIComponent(String(props.resultId));
  if (steps.legacy > 0) {
    try {
      const res = await tcRequest('POST', `/api/testclaw/results/${id}/batches`, {});
      const notice = tcDispatchBatchNotice(res.data);
      toast(notice.text, notice.type);
      if (notice.type === 'error') ok = false;
      else changed = true;
    } catch (e) {
      toast(`下发异常：${errMsg(e)}`, 'error');
      ok = false;
    }
  }
  if (steps.v2 > 0) {
    try {
      const res = await tcRequest('POST', `/api/testclaw/results/${id}/batches-v2`, {});
      const notice = tcDispatchV2Notice(res.data);
      toast(notice.text, notice.type);
      if (notice.type === 'error') ok = false;
      else changed = true;
    } catch (e) {
      toast(`动作下发异常：${errMsg(e)}`, 'error');
      ok = false;
    }
  }
  busy.value = false;
  emit('close');
  if (ok || changed) emit('dispatched');
}

async function undoItem(row: TcDispatchPreviewRow): Promise<void> {
  if (!row.rescind.visible || busy.value) return;
  const req = tcUndoActionsRequest(row.rescind.itemId, row.rescind.groupId);
  if (!window.confirm(req.confirmText)) return;
  busy.value = true;
  try {
    const res = await tcRequest(req.method, req.path, req.body);
    const data = asRec(res.data);
    const rawMsg = data.message;
    const msg = typeof rawMsg === 'string' && rawMsg ? rawMsg : '撤回失败';
    if (!res.ok || data.success === false) {
      toast(msg, 'error');
      busy.value = false;
      emit('close');
      return;
    }
    toast('已撤回，回到选动作之前', 'success');
    busy.value = false;
    emit('close');
    emit('dispatched');
  } catch (e) {
    toast(errMsg(e) || '撤回失败', 'error');
    busy.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="show && ready"
      id="tc-dispatch-modal"
      class="tc-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="下发前预览"
      @click.self="emit('close')"
    >
      <div class="tc-modal tc-dispatch-box">
        <div class="tc-modal-header">
          <h2><span class="icon">🚀</span> 下发前预览（{{ total }} 条）</h2>
          <button type="button" class="tc-modal-close" title="关闭" aria-label="关闭" @click="emit('close')">×</button>
        </div>
        <div class="tc-modal-body">
          <div class="tc-dispatch-info">
            下发后由执行机在同一个会话里连续处理，环境状态变为「AI 处理中」，完成后自动回到「已完成」。
            <br>本批 {{ total }} 条：<b class="tc-text-warn">提 issue {{ counts.issue }}</b> ·
            <b class="tc-text-ok">沉淀经验 {{ counts.experience }}</b> ·
            <b class="tc-text-danger">驳回/重查 {{ counts.rediagnose }}</b>
            <br>要改某条的做法，在「操作」列点撤回；撤回只影响这一条，不影响整批。
          </div>
          <div class="tc-table-scroll">
            <div class="tc-preview-table" role="table" aria-label="下发前预览明细">
              <div class="tc-preview-row tc-preview-head" role="row">
                <span role="columnheader">异常</span>
                <span role="columnheader">类型</span>
                <span role="columnheader">裁决</span>
                <span role="columnheader">将执行</span>
                <span role="columnheader">意见 / 理由</span>
                <span role="columnheader">操作</span>
              </div>
              <div v-for="row in rows" :key="row.anomalyId" class="tc-preview-row" role="row">
                <span class="tc-pv-nowrap">#{{ row.anomalyId }}</span>
                <span class="tc-pv-ellipsis" :title="row.typeTitle">{{ row.type }}</span>
                <span class="tc-pv-nowrap" :style="{ color: row.verdict.color }">{{ row.verdict.text }}</span>
                <span class="tc-pv-exec">
                  <template v-for="(part, idx) in row.execParts" :key="`${row.anomalyId}-${idx}`">
                    <span v-if="part.kind === 'chip'" class="tc-chip">{{ part.text }}</span>
                    <span v-else-if="part.kind === 'correction'" class="tc-pv-correction">{{ part.text }}</span>
                    <span v-else>{{ part.text }}</span>
                  </template>
                  <span v-if="!row.execParts.length" class="tc-text-muted">—</span>
                </span>
                <span class="tc-pv-ellipsis tc-text-muted" :title="row.noteTitle">{{ row.note }}</span>
                <span class="tc-pv-nowrap">
                  <NButton
                    v-if="row.rescind.visible"
                    size="tiny"
                    :title="row.rescind.title"
                    :disabled="busy"
                    @click="undoItem(row)"
                  >
                    撤回
                  </NButton>
                </span>
              </div>
            </div>
          </div>
        </div>
        <div class="tc-modal-footer tc-dispatch-footer">
          <NButton size="small" :disabled="busy" @click="emit('close')">取消</NButton>
          <NButton size="small" type="primary" :loading="busy" @click="confirmDispatch">
            确认下发 {{ total }} 条
          </NButton>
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
.tc-dispatch-box {
  width: 920px;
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
.tc-dispatch-info {
  margin-bottom: 10px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  line-height: 1.7;
}
.tc-text-warn {
  color: var(--y);
}
.tc-text-ok {
  color: var(--g);
}
.tc-text-danger {
  color: var(--r);
}
.tc-text-muted {
  color: var(--t2);
}
.tc-table-scroll {
  max-height: 46vh;
  overflow: auto;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 8px);
}
.tc-preview-table {
  width: 100%;
  font-size: var(--fs-12, 12px);
}
.tc-preview-row {
  display: grid;
  grid-template-columns: 72px minmax(80px, 1fr) 96px minmax(140px, 1.3fr) minmax(120px, 1.1fr) 76px;
  gap: 8px;
  align-items: center;
  padding: 6px 8px;
  border-bottom: 1px solid var(--bd);
}
.tc-preview-row:last-child {
  border-bottom: 0;
}
.tc-preview-head {
  background: var(--surface-2);
  color: var(--t2);
  font-weight: var(--fw-500, 500);
}
.tc-preview-row > span {
  min-width: 0;
}
.tc-pv-nowrap {
  color: var(--t2);
  white-space: nowrap;
}
.tc-pv-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tc-pv-exec {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  color: var(--t2);
}
.tc-pv-correction {
  color: var(--c);
}
.tc-chip {
  display: inline-block;
  margin: 1px 3px 1px 0;
  padding: 1px 6px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 4px);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--fs-11, 11px);
}
.tc-modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--bd);
}
.tc-dispatch-footer {
  justify-content: flex-end;
}
</style>
