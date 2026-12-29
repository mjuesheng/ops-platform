<script setup lang="ts">
/**
 * TestclawPendingModal.vue — 「待审核异常」弹窗
 *
 * 职责：按旧 openPendingList / tcPendingLists / tcPendingRowList 口径渲染待办分组
 *       （待审核、已裁决但未送达执行机）、计数、条目 chips 与右栏详情；
 *       底部批次栏复刻旧 tcRenderBatchBar（处理中计数、进行中批次进度、
 *       历次下发入口、重投 / 下发整批处理）。弹窗内可执行重投批次、重投裁决、
 *       撤回已选动作、打开下发预览与历次下发，成功后 emit changed 让父页面重载。
 * 数据来源：GET /api/testclaw/results/:id（全量异常，失败回退 props.anomalies）、
 *           GET /api/testclaw/actions（catalog 为空时加载）、
 *           GET /api/testclaw/results/:id/batches（批次栏）、
 *           GET /api/testclaw/results/:id/review-session（审核会话栏）、
 *           POST /api/testclaw/batches/:id/redispatch、POST /api/testclaw/reviews/:id/redeliver、
 *           DELETE /api/testclaw/items/:id/actions/:groupId 或 POST items/:id/actions/rescind。
 * 口径：待办分组、待办行、批次栏数据全部来自 testclawBatchModel / testclawDetailModel。
 */
import { computed, ref, shallowRef, watch } from 'vue';
import type { CSSProperties } from 'vue';
import { NButton } from 'naive-ui';
import { tcRequest } from '../../api/testclaw';
import { asRec, asRecArray, asStr } from './tcTypes';
import type { TcRec } from './tcTypes';
import {
  TC_CORRECTION_STATUS_COLORS,
  TC_CORRECTION_STATUS_LABELS,
  TC_DISPOSITION_LABELS,
  TC_REVIEW_STATUS_COLORS,
  TC_REVIEW_STATUS_LABELS,
  getAnomalyType,
  tcAnomalyBrief,
  tcCorrectionOf,
  tcDescribeActions,
  tcReviewCounts,
  tcReviewOf,
} from './testclawDetailModel';
import {
  tcBatchHistoryEntries,
  tcBatchProgressView,
  tcBatchesPath,
  tcDeliveryBadgeView,
  tcDispositionInfo,
  tcDispatchTotal,
  tcFailedV2Batch,
  tcPendingGroups,
  tcPendingRowView,
  tcProcessView,
  tcQueuedV2Count,
  tcRedeliverPath,
  tcRedispatchNotice,
  tcRedispatchPath,
} from './testclawBatchModel';
import { tcSessionView } from './testclawReviewModel';
import type { TcSessionView } from './testclawReviewModel';
import TestclawDispatchModal from './TestclawDispatchModal.vue';
import TestclawBatchHistoryModal from './TestclawBatchHistoryModal.vue';
import TestclawReviewSide from './TestclawReviewSide.vue';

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
  (e: 'changed'): void;
  (e: 'open-anomaly', anomalyId: string | number): void;
}>();

const anomalies = shallowRef<TcRec[]>([]);
const batches = shallowRef<TcRec[]>([]);
const catalogRef = shallowRef<TcRec | null>(null);
const ready = ref(false);
const busy = ref(false);
const selectedId = ref('');
const showDispatch = ref(false);
const showHistory = ref(false);
let loadSeq = 0;

function toast(text: string, type: string): void {
  window.showToast?.(text, type);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function pillStyle(color: string): CSSProperties {
  return { background: `color-mix(in srgb, ${color} 13%, transparent)`, color };
}

const groups = computed(() =>
  tcPendingGroups(anomalies.value, props.reviews || {}, props.corrections || {}),
);

const pendingRows = computed(() =>
  groups.value.pending.map(a => tcPendingRowView(a, tcReviewOf(a.id, props.reviews || {}), false)),
);
const undeliveredRows = computed(() =>
  groups.value.undelivered.map(a =>
    tcPendingRowView(a, tcReviewOf(a.id, props.reviews || {}), true),
  ),
);

const counts = computed(() =>
  tcReviewCounts(
    anomalies.value,
    props.reviews || {},
    props.corrections || {},
    tcQueuedV2Count(anomalies.value),
  ),
);
const dispatchTotal = computed(() =>
  tcDispatchTotal(anomalies.value, props.reviews || {}, props.corrections || {}),
);
const failedBatch = computed<TcRec | null>(() => tcFailedV2Batch(batches.value));
const hist = computed(() => tcBatchHistoryEntries(batches.value));
const liveProgress = computed(() =>
  hist.value.live ? tcBatchProgressView(hist.value.live, dispatchTotal.value) : null,
);
const hasHist = computed(() => hist.value.showLive || hist.value.showLink);

const selectedItem = computed<TcRec | null>(() => {
  const id = selectedId.value;
  if (!id) return null;
  const all = groups.value.pending.concat(groups.value.undelivered);
  return all.find(a => asStr(a.id) === id) || null;
});
const selectedReview = computed<TcRec | null>(() =>
  selectedItem.value ? tcReviewOf(selectedItem.value.id, props.reviews || {}) : null,
);
const selectedCorrection = computed<TcRec | null>(() =>
  selectedItem.value ? tcCorrectionOf(selectedItem.value.id, props.corrections || {}) : null,
);
const selectedIsPending = computed<boolean>(
  () => !!selectedReview.value && asStr(selectedReview.value.status) === 'pending',
);
const selectedDisposition = computed(() =>
  selectedItem.value ? tcDispositionInfo(selectedItem.value, selectedReview.value) : null,
);
const selectedHasDisposition = computed<boolean>(
  () => !!selectedDisposition.value && selectedDisposition.value.hasDisposition,
);
const listEmpty = computed<boolean>(
  () => !groups.value.pending.length && !groups.value.undelivered.length,
);
const missingDispositionNote = computed<string>(() => {
  const info = selectedDisposition.value;
  if (!info) return '';
  if (info.isPendingVerdict) {
    return '这条判定是「待确认」，但报告里没有带 AI 的定性趋向，进不了审核队列（审核要求有趋向）。它没有做过现场诊断——经验匹配给不出结论就直接落成"待确认"。想拿到趋向，可以要求补查。';
  }
  return '这条异常没有进过诊断层，判定只依据经验库里的相似案例，没有采集过现场证据。结论可疑时可以要求补查——执行机会实际去采证，而不是复述现有结论。';
});
const showPendingCorrection = computed<boolean>(
  () =>
    !!selectedItem.value &&
    selectedIsPending.value &&
    !selectedHasDisposition.value &&
    !!selectedCorrection.value,
);
const selectedType = computed<string>(() =>
  selectedItem.value ? getAnomalyType(selectedItem.value) || '-' : '-',
);
const selectedBrief = computed<string>(() =>
  selectedItem.value ? tcAnomalyBrief(selectedItem.value, 120) : '',
);
const selectedReviewLabel = computed<string>(() => {
  const status = selectedReview.value ? asStr(selectedReview.value.status) : '';
  return TC_REVIEW_STATUS_LABELS[status] || status;
});
const selectedReviewColor = computed<string>(() => {
  const status = selectedReview.value ? asStr(selectedReview.value.status) : '';
  return TC_REVIEW_STATUS_COLORS[status] || 'var(--t2)';
});
const selectedDispositionLabel = computed<string>(() => {
  const d = selectedReview.value ? asStr(selectedReview.value.disposition) : '';
  return TC_DISPOSITION_LABELS[d] || d || '-';
});
const reviewNote = computed<string>(() =>
  selectedReview.value ? asStr(selectedReview.value.decision_note) || '（无）' : '（无）',
);
const selectedNextAction = computed<string>(() => {
  const rv = selectedReview.value;
  if (!rv || asStr(rv.status) !== 'rejected' || !rv.next_action) return '';
  return tcDescribeActions(rv.next_action, catalogRef.value);
});
const nextActionNote = computed<string>(() =>
  selectedReview.value ? asStr(selectedReview.value.next_action_note) : '',
);
const selectedDelivery = computed(() => tcDeliveryBadgeView(selectedReview.value));
const selectedProcess = computed(() => tcProcessView(selectedReview.value));
const selectedCorrectionLabel = computed<string>(() => {
  const status = selectedCorrection.value ? asStr(selectedCorrection.value.status) : '';
  return TC_CORRECTION_STATUS_LABELS[status] || status;
});
const selectedCorrectionColor = computed<string>(() => {
  const status = selectedCorrection.value ? asStr(selectedCorrection.value.status) : '';
  return TC_CORRECTION_STATUS_COLORS[status] || 'var(--t2)';
});
const selectedCorrectionPending = computed<boolean>(
  () => !!selectedCorrection.value && asStr(selectedCorrection.value.status) === 'pending',
);
const selectedCorrectionVerdict = computed<string>(() =>
  selectedCorrection.value ? asStr(selectedCorrection.value.verdict_snapshot) || '-' : '-',
);
const selectedCorrectionReason = computed<string>(() =>
  selectedCorrection.value ? asStr(selectedCorrection.value.reason) || '（未填）' : '',
);
const selectedCorrectionAction = computed<string>(() =>
  selectedCorrection.value
    ? tcDescribeActions(selectedCorrection.value.next_action, catalogRef.value)
    : '',
);
const selectedCorrectionActionNote = computed<string>(() =>
  selectedCorrection.value ? asStr(selectedCorrection.value.next_action_note) : '',
);
const session = shallowRef<TcSessionView | null>(null);
const sessionError = ref('');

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

async function fetchBatches(): Promise<TcRec[]> {
  try {
    const res = await tcRequest('GET', tcBatchesPath(props.resultId));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = asRec(res.data);
    return Array.isArray(data.batches) ? asRecArray(data.batches) : [];
  } catch (e) {
    toast(`加载批次失败：${errMsg(e)}`, 'warning');
    return [];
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

async function fetchSession(): Promise<{ session: TcSessionView | null; error: string }> {
  try {
    const res = await tcRequest(
      'GET',
      `/api/testclaw/results/${encodeURIComponent(String(props.resultId))}/review-session`,
      undefined,
      { query: { t: Date.now() } },
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = asRec(res.data);
    if (data.success === false) throw new Error(asStr(data.message) || '解析审核会话失败');
    return { session: tcSessionView(data), error: '' };
  } catch (e) {
    return { session: null, error: errMsg(e) || '解析审核会话失败' };
  }
}

function ensureSelection(): void {
  const ids = groups.value.pending.concat(groups.value.undelivered).map(a => asStr(a.id));
  if (ids.includes(selectedId.value)) return;
  selectedId.value = ids[0] || '';
}

async function open(): Promise<void> {
  const seq = ++loadSeq;
  ready.value = false;
  showDispatch.value = false;
  showHistory.value = false;
  selectedId.value = '';
  anomalies.value = props.anomalies || [];
  batches.value = [];
  catalogRef.value = props.catalog;
  session.value = null;
  sessionError.value = '';
  const [list, batchList, sess] = await Promise.all([fetchAll(), fetchBatches(), fetchSession()]);
  if (seq !== loadSeq) return;
  const merged = list === null ? props.anomalies || [] : list;
  if (list === null && (!props.anomalies || !props.anomalies.length)) {
    emit('close');
    return;
  }
  anomalies.value = merged;
  batches.value = batchList;
  session.value = sess.session;
  sessionError.value = sess.error;
  await ensureCatalog();
  if (seq !== loadSeq) return;
  if (!groups.value.pending.length && !groups.value.undelivered.length) {
    toast('没有待审核的异常', 'warning');
    emit('close');
    return;
  }
  ready.value = true;
  ensureSelection();
}

async function refreshData(): Promise<void> {
  const seq = ++loadSeq;
  const [list, batchList, sess] = await Promise.all([fetchAll(), fetchBatches(), fetchSession()]);
  if (seq !== loadSeq) return;
  if (list !== null) anomalies.value = list;
  batches.value = batchList;
  session.value = sess.session;
  sessionError.value = sess.error;
  ensureSelection();
}

function selectItem(id: string): void {
  selectedId.value = id;
}

function close(): void {
  showDispatch.value = false;
  showHistory.value = false;
  emit('close');
}

async function redispatch(batchId: string): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    const res = await tcRequest('POST', tcRedispatchPath(batchId));
    const notice = tcRedispatchNotice(res.data);
    toast(notice.text, notice.type);
    await refreshData();
    emit('changed');
  } catch (e) {
    toast(`重投异常：${errMsg(e)}`, 'error');
  } finally {
    busy.value = false;
  }
}

async function redeliverById(reviewId: string): Promise<void> {
  if (!reviewId) return;
  if (busy.value) return;
  busy.value = true;
  try {
    const res = await tcRequest('POST', tcRedeliverPath(reviewId), {});
    const data = asRec(res.data);
    if (!res.ok || data.success === false) {
      const raw = data.message;
      throw new Error(
        (typeof raw === 'string' && raw) || asStr(data.code) || `HTTP ${res.status}`,
      );
    }
    toast('已重新投递到执行机会话', 'success');
    await refreshData();
    emit('changed');
  } catch (e) {
    toast(`重投失败: ${errMsg(e)}`, 'error');
  } finally {
    busy.value = false;
  }
}

async function redeliverSelected(): Promise<void> {
  const rv = selectedReview.value;
  if (!rv || busy.value) return;
  await redeliverById(asStr(rv.id));
}

function onReviewRedeliver(reviewId: string | number): void {
  void redeliverById(asStr(reviewId));
}

async function onReviewRefresh(): Promise<void> {
  await refreshData();
  emit('changed');
}

function openDispatch(): void {
  showDispatch.value = true;
}

function openAnomalyDetail(): void {
  const id = selectedId.value;
  if (!id) return;
  showDispatch.value = false;
  showHistory.value = false;
  emit('close');
  emit('open-anomaly', id);
}

async function onChildChanged(): Promise<void> {
  await refreshData();
  emit('changed');
}

function onOpenAnomaly(anomalyId: string | number): void {
  showHistory.value = false;
  emit('close');
  emit('open-anomaly', anomalyId);
}

watch(
  [() => props.show, () => props.resultId],
  ([show]) => {
    if (show) void open();
    else {
      loadSeq += 1;
      ready.value = false;
      busy.value = false;
      showDispatch.value = false;
      showHistory.value = false;
    }
  },
  { immediate: true },
);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="show && ready"
      id="tc-pending-modal"
      class="tc-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="待审核异常"
      @click.self="close"
    >
      <div class="tc-modal tc-pending-box">
        <div class="mh tc-modal-header">
          <h2>
            <span class="icon">🧭</span> 待审核异常（{{ groups.pending.length }}）
            <span v-if="groups.undelivered.length" class="tc-undelivered-head" style="color: var(--r)">未送达 {{ groups.undelivered.length }}</span>
          </h2>
          <button type="button" class="tc-modal-close" title="关闭" aria-label="关闭" @click="close">
            <svg
              class="console-line-icon"
              width="14"
              height="14"
              aria-hidden="true"
              focusable="false"
            >
              <use :href="'common/nav-icons.svg#x'"></use>
            </svg>
          </button>
        </div>
        <div class="tc-review-split">
          <div class="tc-review-list">
            <div class="tc-review-group-title">待审核（{{ groups.pending.length }}）</div>
            <div
              v-for="row in pendingRows"
              :key="row.id"
              class="tc-review-list-item"
              :class="{ active: selectedId === row.id }"
              :data-anomaly-id="row.id"
              role="button"
              tabindex="0"
              :aria-label="`选择异常 #${row.id}`"
              @click="selectItem(row.id)"
              @keydown.enter="selectItem(row.id)"
            >
              <div class="tc-review-item-head">
                <span class="tc-review-id">#{{ row.id }}</span>
                <span class="tc-pill" :style="pillStyle(row.badgeColor)">{{ row.badgeLabel }}</span>
              </div>
              <div class="tc-review-desc">{{ row.desc }}</div>
            </div>
            <template v-if="groups.undelivered.length">
              <div class="tc-review-group-title">
                已裁决但未送达执行机（{{ groups.undelivered.length }}）
              </div>
              <div
                v-for="row in undeliveredRows"
                :key="row.id"
                class="tc-review-list-item"
                :class="{ active: selectedId === row.id }"
                :data-anomaly-id="row.id"
                role="button"
                tabindex="0"
                :aria-label="`选择异常 #${row.id}`"
                @click="selectItem(row.id)"
                @keydown.enter="selectItem(row.id)"
              >
                <div class="tc-review-item-head">
                  <span class="tc-review-id">#{{ row.id }}</span>
                  <span class="tc-pill" :style="pillStyle(row.badgeColor)">{{ row.badgeLabel }}</span>
                  <span v-if="row.showUndelivered" class="tc-undelivered-note" style="color: var(--r)">{{ row.undeliveredText }}</span>
                </div>
                <div class="tc-review-desc">{{ row.desc }}</div>
              </div>
            </template>
          </div>
          <div id="tc-pending-pane" class="tc-review-pane">
            <div v-if="!selectedItem" class="tc-review-empty">
              {{ listEmpty ? '没有待审核的异常了' : '← 从左侧选一条查看' }}
            </div>
            <div v-else class="tc-pane-inner">
              <div class="tc-pane-head">
                <span class="tc-pane-id">#{{ selectedId }}</span>
                <span class="tc-pane-type">{{ selectedType }}</span>
                <span class="tc-pane-brief">{{ selectedBrief }}</span>
              </div>
              <template v-if="selectedReview && selectedIsPending && selectedHasDisposition && selectedItem">
                <TestclawReviewSide
                  :key="selectedId"
                  :item="selectedItem"
                  :result-id="props.resultId"
                  :review="selectedReview"
                  :correction="selectedCorrection"
                  :catalog="catalogRef"
                  :reviews="props.reviews || {}"
                  :session="session"
                  :session-error="sessionError"
                  @refresh="onReviewRefresh"
                  @redeliver="onReviewRedeliver"
                />
              </template>
              <template v-else-if="selectedReview && selectedIsPending">
                <div v-if="selectedDisposition" class="tc-pane-block tc-pending-missing-disp">
                  <div class="tc-pane-row">
                    <b class="tc-pane-title">{{ selectedDisposition.title }}</b>
                    <span class="tc-pill" :style="pillStyle(selectedDisposition.color)">
                      {{ selectedDisposition.label }}
                    </span>
                  </div>
                  <div class="tc-pane-line">{{ missingDispositionNote }}</div>
                </div>
              </template>
              <template v-else-if="selectedReview">
                <div class="tc-pane-block">
                  <div class="tc-pane-row">
                    <span class="tc-pill" :style="pillStyle(selectedReviewColor)">
                      审核：{{ selectedReviewLabel }}
                    </span>
                    <span class="tc-pane-line">趋向：{{ selectedDispositionLabel }}</span>
                    <span
                      class="tc-delivery"
                      :style="{ color: selectedDelivery.color }"
                      :title="selectedDelivery.title"
                    >
                      {{ selectedDelivery.text }}
                    </span>
                    <NButton
                      v-if="selectedDelivery.canRedeliver"
                      size="tiny"
                      @click="redeliverSelected"
                    >
                      重投
                    </NButton>
                  </div>
                  <template v-if="selectedProcess.visible">
                    <div class="tc-process-head">
                      <span class="tc-process-label" :style="{ color: selectedProcess.color }">
                        ● {{ selectedProcess.label }}
                      </span>
                      <span v-if="selectedProcess.processedAt" class="tc-text-muted">
                        {{ selectedProcess.processedAt }}
                      </span>
                    </div>
                    <div v-if="selectedProcess.mode === 'failed'" class="tc-process-failed">
                      {{ selectedProcess.text }}
                    </div>
                    <div v-else-if="selectedProcess.mode === 'done'" class="tc-process-done" :class="{ 'tc-pre-wrap': selectedProcess.isMarkdown }">
                      {{ selectedProcess.text }}
                    </div>
                    <div v-else class="tc-pane-line">{{ selectedProcess.text }}</div>
                  </template>
                  <div class="tc-pane-line">审核意见：{{ reviewNote }}</div>
                  <div v-if="selectedNextAction" class="tc-pane-line">
                    要求动作：<span class="tc-strong">{{ selectedNextAction }}</span>
                    <span v-if="nextActionNote">（{{ nextActionNote }}）</span>
                  </div>
                </div>
              </template>
              <div v-else class="tc-pane-line">没有审核记录</div>
              <div v-if="showPendingCorrection" class="tc-pane-block tc-correction-block">
                <div class="tc-pane-row">
                  <b class="tc-pane-title">✋ 人工纠正</b>
                  <span class="tc-pill" :style="pillStyle(selectedCorrectionColor)">
                    {{ selectedCorrectionLabel }}
                  </span>
                  <span class="tc-pane-line">原判定：{{ selectedCorrectionVerdict }}</span>
                </div>
                <div v-if="selectedCorrectionPending" class="tc-correction-note">
                  尚未下发：点页面上方「🚀 下发整批处理」时，会跟审核条目一起送进执行机
                </div>
                <div class="tc-pane-line">
                  理由：<span class="tc-strong">{{ selectedCorrectionReason }}</span>
                </div>
                <div class="tc-pane-line">
                  要求动作：<span class="tc-strong">{{ selectedCorrectionAction }}</span>
                  <span v-if="selectedCorrectionActionNote">（{{ selectedCorrectionActionNote }}）</span>
                </div>
              </div>
              <div class="tc-pane-actions">
                <NButton size="small" @click="openAnomalyDetail">查看完整详情</NButton>
              </div>
            </div>
          </div>
        </div>
        <div class="mf tc-modal-footer tc-pending-footer">
          <div id="tc-batch-bar" class="tc-batch-bar">
            <template v-if="counts.processing">
              <span class="tc-processing-text" style="color: var(--c)">⏳ {{ counts.processing }} 条在 AI 手中</span>
              <span v-if="hasHist" class="tc-batch-sep">|</span>
            </template>
            <template v-if="hist.showLive && liveProgress">
              <span
                class="tc-batch-progress"
                :title="liveProgress.title"
                :style="{ color: liveProgress.statusColor }"
              >
                {{ liveProgress.progressText }}
                <NButton
                  v-if="liveProgress.showRedispatch"
                  size="tiny"
                  @click="redispatch(liveProgress.id)"
                >
                  {{ liveProgress.redispatchText }}
                </NButton>
              </span>
            </template>
            <template v-if="hist.showLink">
              <button
                type="button"
                class="tc-link-btn"
                title="查看本结果历次下发记录"
                @click="showHistory = true"
              >
                {{ hist.linkText }}
              </button>
            </template>
            <template v-if="hasHist">
              <span class="tc-batch-sep">|</span>
            </template>
            <template v-if="failedBatch">
              <NButton type="primary" size="tiny" @click="redispatch(String(failedBatch.id))">
                🔁 重投{{ dispatchTotal ? `（合并新增 ${dispatchTotal}）` : '' }}
              </NButton>
            </template>
            <template v-else-if="dispatchTotal">
              <NButton type="primary" size="tiny" @click="openDispatch">
                🚀 下发整批处理（{{ dispatchTotal }}）
              </NButton>
            </template>
            <template v-else-if="!counts.processing">
              <span>已裁决的都已处理，没有待下发的</span>
            </template>
          </div>
          <div class="tc-pending-footer-actions">
            <NButton size="small" @click="close">关闭</NButton>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
  <TestclawDispatchModal
    :show="showDispatch"
    :result-id="props.resultId"
    :anomalies="anomalies"
    :reviews="props.reviews"
    :corrections="props.corrections"
    :catalog="catalogRef"
    @close="showDispatch = false"
    @dispatched="onChildChanged"
  />
  <TestclawBatchHistoryModal
    :show="showHistory"
    :result-id="props.resultId"
    @close="showHistory = false"
    @changed="onChildChanged"
    @open-anomaly="onOpenAnomaly"
  />
</template>

<style scoped>
.tc-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 1900;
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
.tc-pending-box {
  width: 1080px;
  max-width: 100%;
  height: 76vh;
  min-height: 420px;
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
.tc-undelivered-head {
  margin-left: 8px;
  font-size: var(--fs-13, 13px);
}
.tc-modal-close {
  border: 0;
  background: var(--surface-2);
  color: var(--t2);
  font-size: var(--fs-16, 16px);
  line-height: 1;
  cursor: pointer;
}
.tc-review-split {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
}
.tc-review-list {
  overflow-y: auto;
  min-height: 0;
  padding: 12px 14px;
  border-right: 1px solid var(--bd);
}
.tc-review-group-title {
  margin-bottom: 6px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  font-weight: var(--fw-600, 600);
}
.tc-review-group-title:not(:first-child) {
  margin-top: 12px;
}
.tc-review-list-item {
  margin-bottom: 6px;
  padding: 8px 10px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 6px);
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s;
}
.tc-review-list-item:hover {
  background: var(--hover-bg);
}
.tc-review-list-item.active {
  border-color: var(--c);
  background: var(--surface-2);
  box-shadow: inset 3px 0 0 var(--c);
}
.tc-review-item-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 4px;
}
.tc-review-id {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}
.tc-pill {
  display: inline-block;
  padding: 1px 6px;
  border-radius: var(--radius-sm, 4px);
  font-size: var(--fs-11, 11px);
}
.tc-undelivered-note {
  font-size: var(--fs-11, 11px);
}
.tc-review-desc {
  color: var(--t);
  font-size: var(--fs-12, 12px);
  line-height: 1.5;
  word-break: break-all;
}
.tc-review-pane {
  overflow-y: auto;
  min-width: 0;
  min-height: 0;
}
.tc-review-empty {
  padding: 40px 20px;
  color: var(--t2);
  font-size: var(--fs-13, 13px);
  text-align: center;
}
.tc-pane-inner {
  padding: 14px 16px;
}
.tc-pane-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.tc-pane-id {
  color: var(--t2);
  font-size: var(--fs-13, 13px);
}
.tc-pane-type,
.tc-pane-brief {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}
.tc-pane-block {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--bd);
}
.tc-pane-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.tc-pane-title {
  color: var(--t);
  font-size: var(--fs-13, 13px);
}
.tc-pane-line {
  margin-bottom: 6px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}
.tc-strong {
  color: var(--t);
}
.tc-text-muted {
  color: var(--t2);
}
.tc-evidence-list {
  margin: 0 0 6px;
  padding-left: 18px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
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
.tc-delivery {
  font-size: var(--fs-11, 11px);
  cursor: help;
}
.tc-process-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0 6px;
}
.tc-process-label {
  font-size: var(--fs-11, 11px);
  font-weight: var(--fw-600, 600);
}
.tc-process-failed {
  padding: 8px;
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
  color: var(--r);
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}
.tc-process-done {
  max-height: 280px;
  overflow: auto;
  padding: 10px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--fs-12, 12px);
  line-height: 1.7;
}
.tc-pre-wrap {
  white-space: pre-wrap;
}
.tc-correction-block {
  margin-top: 12px;
}
.tc-correction-note {
  margin-bottom: 4px;
  color: var(--c);
  font-size: var(--fs-12, 12px);
}
.tc-pane-actions {
  display: flex;
  margin-top: 10px;
}
.tc-modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--bd);
}
.tc-pending-footer {
  justify-content: space-between;
  align-items: center;
}
.tc-pending-footer-actions {
  display: flex;
  gap: 8px;
}
.tc-batch-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}
.tc-batch-sep {
  color: var(--bd);
}
.tc-batch-progress {
  font-size: var(--fs-12, 12px);
}
.tc-processing-text {
  font-size: var(--fs-12, 12px);
}
.tc-link-btn {
  border: 0;
  background: transparent;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  cursor: pointer;
  text-decoration: underline;
}
@media (max-width: 720px) {
  .tc-review-split {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(0, 40%) minmax(0, 1fr);
  }
  .tc-review-list {
    border-right: 0;
    border-bottom: 1px solid var(--bd);
  }
}
</style>
