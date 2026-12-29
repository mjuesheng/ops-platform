<!--
  异常详情弹窗右侧：按阶段（stage）展示这条异常能做的操作。
  迁移自旧 Web_UI/pages/testclaw-detail.js 右栏全套：
  tcRenderDispSide / tcRenderUndiagnosedPane / tcRenderNoReviewPane / tcRenderClosedPane /
  tcRenderInFlightPane / tcRenderQueuedDrafts / tcRenderFailedDrafts / tcRenderActionResult /
  tcRenderRejectFixingPane / tcRenderNoReviewRow / tcRenderDispositionBlock 右栏版 /
  tcRenderReviewActions / tcFillReviewActionPanel / tcRenderRescindBar /
  tcReviewAct / tcReviewActBatch / tcReviewActDecide / tcOpenUserSubmit /
  tcOpenCorrection / tcEnterSupplement / tcReopenAnomaly / tcMarkManualHandled /
  tcUndoActions / tcContinueReviewInChat / tcOpenSpecialCheckModify。
  数据来源：props.item/resultId/review/correction/catalog/reviews/session；
           接口走 tcRequest（POST decide / items actions / corrections / reopen / dispatch /
           dismiss / requeue / bulk-close）。
  口径：纯计算来自 testclawReviewModel / testclawDetailModel；改动类操作成功后 emit refresh
        交给弹窗壳重载 reviews/corrections/session 并通知父页面刷新详情。
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { CSSProperties } from 'vue';
import { NButton } from 'naive-ui';
import { tcRequest } from '../../api/testclaw';
import { asRec, asRecArray, asStr } from './tcTypes';
import type { TcRec } from './tcTypes';
import {
  TC_ACTION_STATE_COLORS,
  TC_ACTION_STATE_LABELS,
  TC_CONFIDENCE_LABELS,
  TC_DIAG_LABELS,
  TC_DISPOSITION_COLORS,
  TC_DISPOSITION_LABELS,
  TC_DISPOSITION_PATH,
  TC_PROCESS_COLORS,
  TC_PROCESS_LABELS,
  TC_REVIEW_STATUS_COLORS,
  TC_REVIEW_STATUS_LABELS,
  TC_VERDICT_LABELS,
  parseRaw,
  tcActionLabel,
  tcCanCorrect,
  tcDescribeActions,
  tcEvidenceList,
  tcProcessTip,
} from './testclawDetailModel';
import { buildArgumentView, tcFormatDateTime } from './testclawArgumentModel';
import type { TcCorrectionAction } from './testclawArgumentModel';
import {
  TC_ARTIFACT_KIND_LABELS,
  TC_REVIEW_CHECKBOX_ACTIONS,
  tcActionChips,
  tcActionMeta,
  tcActionNeedsParam,
  tcActionParamTitle,
  tcActionStateLabel,
  tcBatchDecide,
  tcContinueChatUrl,
  tcDraftSelectState,
  tcFailedDrafts,
  tcNoReviewHint,
  tcNoReviewTitle,
  tcPanelPlan,
  tcQueuedDrafts,
  tcRescindInfo,
  tcReviewActDecide,
  tcReviewStageOf,
  tcSideBranch,
} from './testclawReviewModel';
import type { TcActionParamResult, TcDecidePayload, TcDraftPanePlan } from './testclawReviewModel';
import type { TcSessionView } from './testclawReviewModel';
import { tcUndoActionsRequest } from './testclawBatchModel';
import TestclawArgumentBlock from './TestclawArgumentBlock.vue';
import TestclawCorrectionBlock from './TestclawCorrectionBlock.vue';
import TestclawDraftPane from './TestclawDraftPane.vue';
import TestclawCorrectionModal from './TestclawCorrectionModal.vue';
import TestclawUserSubmitModal from './TestclawUserSubmitModal.vue';
import TestclawRescindBar from './TestclawRescindBar.vue';

const props = withDefaults(defineProps<{
  item: TcRec;
  resultId: string | number;
  review: TcRec | null;
  correction: TcRec | null;
  catalog: TcRec | null;
  reviews: Record<string, TcRec>;
  session: TcSessionView | null;
  sessionError?: string;
}>(), {
  sessionError: '',
});

const emit = defineEmits<{
  (e: 'refresh'): void;
  (e: 'redeliver', reviewId: string | number): void;
  (e: 'correction-action', action: TcCorrectionAction, correction: TcRec): void;
}>();

const busy = ref(false);

function toast(text: string, type: string): void {
  window.showToast?.(text, type);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function pillStyle(color: string): CSSProperties {
  return { background: `color-mix(in srgb, ${color} 13%, transparent)`, color };
}

function kindLabel(kind: unknown): string {
  const k = asStr(kind);
  return TC_ARTIFACT_KIND_LABELS[k] || k;
}

function idVal(v: unknown): string | number {
  return typeof v === 'number' ? v : asStr(v);
}

// ---------- 基础视图数据 ----------
const itObj = computed<TcRec>(() => asRec(props.item.item));
const stage = computed<string>(() => tcReviewStageOf(props.item));
const branch = computed(() => tcSideBranch(props.item));
const rv = computed<TcRec | null>(() => props.review);
const reviewPending = computed<boolean>(() => !!rv.value && asStr(rv.value.status) === 'pending');
const reviewStatus = computed<string>(() => asStr(rv.value && rv.value.status));
const reviewLabel = computed<string>(() => TC_REVIEW_STATUS_LABELS[reviewStatus.value] || reviewStatus.value);
const reviewColor = computed<string>(() => TC_REVIEW_STATUS_COLORS[reviewStatus.value] || 'var(--t2)');
const deliveryStatus = computed<string>(() => asStr(rv.value && rv.value.delivery_status));
const deliveryError = computed<string>(() => asStr(rv.value && rv.value.delivery_error) || '未知原因');
const deliveredTitle = computed<string>(() => {
  const at = asStr(rv.value && rv.value.delivered_at);
  return `结论已投递到执行机会话${at ? `\n送达时间：${at}` : ''}`;
});

const verdictKey = computed<string>(() => asStr(props.item.verdict));
const verdictLabel = computed<string>(() => {
  const direct = asStr(props.item.verdict_label);
  if (direct) return direct;
  return TC_VERDICT_LABELS[verdictKey.value] || verdictKey.value || '-';
});
const diagLabel = computed<string>(() => {
  const ds = asStr(itObj.value.diagnose_state);
  return TC_DIAG_LABELS[ds] || TC_DIAG_LABELS.none;
});

const dispKey = computed<string>(() => asStr(props.item.disposition));
const hasDisposition = computed<boolean>(() => Boolean(props.item.disposition));
const dispColor = computed<string>(() => TC_DISPOSITION_COLORS[dispKey.value] || 'var(--t2)');
const dispLabelOnly = computed<string>(() => TC_DISPOSITION_LABELS[dispKey.value] || dispKey.value);
const dispositionLabel = computed<string>(() => {
  const base = dispLabelOnly.value;
  const confRaw = asStr(props.item.disposition_confidence);
  if (!confRaw) return base;
  return `${base} · ${TC_CONFIDENCE_LABELS[confRaw] || confRaw}`;
});
const dispositionPath = computed<string>(() => TC_DISPOSITION_PATH[dispKey.value] || '-');
const isManual = computed<boolean>(() => verdictKey.value === 'manual_processing');

const argView = computed(() => buildArgumentView(props.item));
const diagnosisText = computed<string>(() => asStr(props.item.diagnosis_note) || '（未给出）');
const evidenceTexts = computed<string[]>(() =>
  tcEvidenceList(props.item.disposition_evidence).map(e => (typeof e === 'string' ? e : JSON.stringify(e))),
);
const requestedAction = computed<string>(() => {
  const raw = props.item.review_next_action;
  if (!raw) return '';
  return tcDescribeActions(raw, props.catalog);
});

// ---------- 已闭环 ----------
const closedAt = computed<string>(() => {
  const lc = asRec(props.item.lifecycle);
  return lc.at ? tcFormatDateTime(lc.at, '') : '';
});
const closedReason = computed<string>(() => asStr(asRec(props.item.lifecycle).reason));
const closedText = computed<string>(() => {
  const lcRec = props.item.lifecycle;
  const lc = asRec(lcRec);
  const hasClosed = Boolean(lc.closed);
  return lcRec && hasClosed && closedReason.value
    ? closedReason.value
    : '这条异常已有终局结论，不需要再处理。';
});
const closedIssueUrl = computed<string>(() => asStr(props.item.issue_url));
const closedExpId = computed<string>(() => asStr(props.item.experience_id));
const closedEvidenceKind = computed<'issue' | 'exp' | 'reason' | ''>(() => {
  if (closedIssueUrl.value) return 'issue';
  if (closedExpId.value) return 'exp';
  if (closedReason.value) return 'reason';
  return '';
});
const hasLifecycle = computed<boolean>(() => Boolean(props.item.lifecycle));

// ---------- 进行中 / 待下发 ----------
const chips = computed(() => tcActionChips(props.item, props.catalog));
const isQueued = computed<boolean>(() => stage.value === 'queued');
const inflightTitle = computed<string>(() => (isQueued.value ? '🕒 已选动作，等待下发' : '⟳ 已下发给执行机'));
const inflightBody = computed<string>(() => (isQueued.value
  ? '动作已经记下了，点页面顶部的「下发整批」才会送到执行机。在此之前可以撤回重选。'
  : '已经在执行机手里，等回执。回执回来这条会自动进入下一步，不需要你在这里操作。'));
const queuedDrafts = computed<TcRec[]>(() => tcQueuedDrafts(props.item));
const failedDrafts = computed<TcRec[]>(() => tcFailedDrafts(props.item));

// ---------- 撤回条 ----------
const rescind = computed(() => tcRescindInfo(props.item, props.catalog));

// ---------- 审核动作面板 ----------
const plan = computed(() => tcPanelPlan(props.item, props.catalog));
const selectedKinds = ref<string[]>([]);
const allKinds = computed<string[]>(() => plan.value.panes.map(p => p.kind));
const selectState = computed(() => tcDraftSelectState(allKinds.value, selectedKinds.value));

const panesSignature = computed<string>(() =>
  plan.value.panes.map(p => `${p.kind}:${asStr(p.art.id)}`).join(','),
);
watch(
  [panesSignature, () => asStr(props.item.id), () => (props.review ? asStr(props.review.id) : '')],
  () => {
    selectedKinds.value = plan.value.autoCheck ? plan.value.panes.map(p => p.kind) : [];
  },
  { immediate: true },
);

interface LowerButton {
  key: string;
  label: string;
  hint: string;
  star: boolean;
}
const lowerButtons = computed<LowerButton[]>(() =>
  plan.value.lowerKeys.map((k) => {
    const meta = tcActionMeta(k, props.catalog);
    const label = tcActionLabel(k, props.catalog);
    return {
      key: k,
      label,
      hint: asStr(meta.hint),
      star: Boolean(meta.need),
    };
  }),
);

function paneChecked(kind: string): boolean {
  return selectedKinds.value.includes(kind);
}

function onToggleDraft(kind: string): void {
  const set = new Set(selectedKinds.value);
  if (set.has(kind)) set.delete(kind);
  else set.add(kind);
  selectedKinds.value = allKinds.value.filter(k => set.has(k));
}

function onToggleAll(e: Event): void {
  const checked = (e.target as HTMLInputElement).checked;
  selectedKinds.value = checked ? [...allKinds.value] : [];
}

function paneLabel(p: TcDraftPanePlan): string {
  return p.label;
}

// ---------- 拒绝收尾（reject_fixing）动作结果视图 ----------
interface ActionResultLine {
  key: string;
  label: string;
  text: string;
  tone: 'warn' | 'error' | '';
  pre: boolean;
}
interface ActionResultView {
  key: string;
  label: string;
  stateLabel: string;
  stateColor: string;
  finishedAt: string;
  lines: ActionResultLine[];
}

function actionResultView(x: TcRec, catalog: TcRec | null): ActionResultView {
  const r = asRec(x.result);
  const lines: ActionResultLine[] = [];
  if (r.diverged_reason) {
    lines.push({
      key: 'diverged',
      label: '结论与要求不符：',
      text: asStr(r.diverged_reason),
      tone: 'warn',
      pre: true,
    });
  }
  if (r.error) {
    lines.push({ key: 'error', label: '执行机报错：', text: asStr(r.error), tone: 'error', pre: true });
  }
  if (r.summary) {
    lines.push({ key: 'summary', label: '交回的结论：', text: asStr(r.summary), tone: '', pre: true });
  }
  if (r.disposition) {
    const d = asStr(r.disposition);
    lines.push({
      key: 'disposition',
      label: '',
      text: `本轮定性趋向：${TC_DISPOSITION_LABELS[d] || d}`,
      tone: '',
      pre: false,
    });
  }
  const ev = Array.isArray(r.evidence) ? (r.evidence as unknown[]) : [];
  if (ev.length) {
    lines.push({
      key: 'evidence',
      label: `本轮证据（${ev.length} 条）：`,
      text: ev.map(e => `· ${typeof e === 'string' ? e : JSON.stringify(e)}`).join('\n'),
      tone: '',
      pre: true,
    });
  }
  if (r.blocked_reason) {
    lines.push({ key: 'blocked', label: '', text: `卡在哪：${asStr(r.blocked_reason)}`, tone: '', pre: false });
  }
  if (x.draft_stale_reason) {
    lines.push({
      key: 'stale',
      label: '注意：',
      text: `${asStr(x.draft_stale_reason)}\n当前草稿若已更新，需要重新下发才会按新稿提交。`,
      tone: 'warn',
      pre: true,
    });
  }
  if (!lines.length) {
    lines.push({
      key: 'empty',
      label: '',
      text: asStr(x.error_text) || '没有交回内容',
      tone: '',
      pre: false,
    });
  }
  const state = asStr(x.state);
  return {
    key: asStr(x.id) || `${asStr(x.action)}-${state}`,
    label: tcActionLabel(asStr(x.action), catalog),
    stateLabel: tcActionStateLabel(state, TC_ACTION_STATE_LABELS),
    stateColor: TC_ACTION_STATE_COLORS[state] || 'var(--t2)',
    finishedAt: x.finished_at ? tcFormatDateTime(x.finished_at, '') : '',
    lines,
  };
}

const rejectActs = computed<ActionResultView[]>(() => {
  const acts = asRecArray(itObj.value.actions).filter(x => x.state !== 'cancelled');
  const bad = acts.filter(x => x.state === 'failed' || x.state === 'diverged');
  const others = acts.filter(x => x.state !== 'failed' && x.state !== 'diverged');
  return [...bad, ...others].map(x => actionResultView(x, props.catalog));
});
const rejectDispSummary = computed<TcRec>(() => asRec(itObj.value.diagnose_summary));
const rejectDispKey = computed<string>(() => asStr(rejectDispSummary.value.disposition));
const rejectDispLabel = computed<string>(() => {
  const k = rejectDispKey.value;
  return TC_DISPOSITION_LABELS[k] || k;
});
const rejectDiagnosisText = computed<string>(() => {
  const direct = asStr(props.item.diagnosis_note);
  if (direct) return direct;
  return asStr(rejectDispSummary.value.summary) || '（未给出）';
});

// ---------- 处理进度（旧 tcRenderProcessBlock 4731–4765 行） ----------
const processState = computed<string>(() => asStr(rv.value && rv.value.processing_state));
const processVisible = computed<boolean>(() => !!processState.value && processState.value !== 'not_required');
const processColor = computed<string>(() => TC_PROCESS_COLORS[processState.value] || 'var(--t2)');
const processLabel = computed<string>(() => TC_PROCESS_LABELS[processState.value] || processState.value);
const processAt = computed<string>(() => asStr(rv.value && rv.value.processed_at));
const processSummary = computed<string>(() => asStr(rv.value && rv.value.result_summary));
const processIsMarkdown = computed<boolean>(() => /^#|\n#|\n- /.test(processSummary.value));
const processTipText = computed<string>(() => {
  const r = rv.value;
  if (!r) return '';
  if (processState.value === 'failed') return asStr(r.process_error) || '处理失败';
  return tcProcessTip(r);
});
const processIsFailed = computed<boolean>(() => processState.value === 'failed');
const processIsDone = computed<boolean>(() => processState.value === 'done');
const processWaiting = computed<boolean>(
  () => processState.value === 'processing' || processState.value === 'pending',
);

// ---------- 参数面板 / 用户提交弹窗 ----------
interface ParamOptions {
  title: string;
  hint: string;
  need: string;
  optionalTarget: boolean;
  allowReviewCheckbox: boolean;
}
const paramShow = ref(false);
const paramOpts = ref<ParamOptions>({
  title: '补充信息',
  hint: '',
  need: '',
  optionalTarget: false,
  allowReviewCheckbox: false,
});
let paramResolver: ((r: TcActionParamResult | null) => void) | null = null;

function openParam(opts: ParamOptions): Promise<TcActionParamResult | null> {
  if (paramResolver) {
    const prev = paramResolver;
    paramResolver = null;
    prev(null);
  }
  paramOpts.value = opts;
  paramShow.value = true;
  return new Promise<TcActionParamResult | null>((resolve) => {
    paramResolver = resolve;
  });
}

function onParamCancel(): void {
  paramShow.value = false;
  const r = paramResolver;
  paramResolver = null;
  r?.(null);
}

function onParamConfirm(result: TcActionParamResult): void {
  paramShow.value = false;
  const r = paramResolver;
  paramResolver = null;
  r?.(result);
}

const userSubmitShow = ref(false);

// ---------- 接口动作 ----------
async function submitDecide(payload: TcDecidePayload): Promise<boolean> {
  const reviewId = rv.value ? asStr(rv.value.id) : '';
  if (!reviewId) return false;
  busy.value = true;
  try {
    const res = await tcRequest(
      'POST',
      `/api/testclaw/reviews/${encodeURIComponent(reviewId)}/decide`,
      payload,
    );
    const r = asRec(res.data);
    if (!res.ok || r.success === false) {
      toast(asStr(r.message) || `提交失败（${res.status}）`, 'error');
      return false;
    }
    const acts = payload.action.action;
    const onlyClose = acts.length === 1 && acts[0] === 'close_ignore';
    toast(onlyClose ? '已关闭，这条不需要执行机处理' : '已记录，等整批下发给执行机', 'success');
    emit('refresh');
    return true;
  } catch (e) {
    toast(errMsg(e) || '提交失败', 'error');
    return false;
  } finally {
    busy.value = false;
  }
}

async function onAction(key: string): Promise<void> {
  if (busy.value) return;
  const meta = tcActionMeta(key, props.catalog);
  let picked: TcActionParamResult | null = null;
  if (tcActionNeedsParam(meta)) {
    picked = await openParam({
      title: tcActionParamTitle(tcActionLabel(key, props.catalog), key),
      hint: asStr(meta.hint),
      need: asStr(meta.need),
      optionalTarget: Boolean(meta.optionalTarget),
      allowReviewCheckbox: TC_REVIEW_CHECKBOX_ACTIONS.includes(key),
    });
    if (!picked) return;
  }
  await submitDecide(tcReviewActDecide(key, stage.value, picked));
}

async function onBatch(mode: 'submit' | 'revise'): Promise<void> {
  if (busy.value) return;
  const kinds = [...selectedKinds.value];
  if (!kinds.length) {
    toast('先勾选要处理的草稿', 'error');
    return;
  }
  let note: string | null = null;
  let reviewBefore = false;
  if (mode === 'revise') {
    const picked = await openParam({
      title: '修改后提交：告诉 AI 怎么改',
      hint: '写清要改什么（比如"补上复现步骤""结论写严谨一点"）。勾选的草稿都会按这段方向改。',
      need: 'note',
      optionalTarget: false,
      allowReviewCheckbox: true,
    });
    if (!picked) return;
    note = picked.note;
    reviewBefore = Boolean(picked.review_before_submit);
    if (!String(note || '').trim()) {
      toast('要写清改什么，AI 才知道往哪改', 'error');
      return;
    }
  }
  await submitDecide(tcBatchDecide(mode, kinds, stage.value, note, reviewBefore));
}

async function onUndo(): Promise<void> {
  if (busy.value) return;
  const req = tcUndoActionsRequest(itObj.value.id, rescind.value.groupId);
  if (!window.confirm(req.confirmText)) return;
  busy.value = true;
  try {
    const res = await tcRequest(req.method, req.path, req.body);
    const data = asRec(res.data);
    if (!res.ok || data.success === false) {
      toast(asStr(data.message) || '撤回失败', 'error');
      return;
    }
    toast('已撤回，回到选动作之前', 'success');
    emit('refresh');
  } catch (e) {
    toast(errMsg(e) || '撤回失败', 'error');
  } finally {
    busy.value = false;
  }
}

async function reopenAnomaly(): Promise<void> {
  if (busy.value) return;
  if (!window.confirm('把这个异常退回待审核？\n\n已提交的 issue / 已发布的经验不会被收回，之后的结论如果变了，需要你自己去那边处理。')) {
    return;
  }
  busy.value = true;
  try {
    const res = await tcRequest(
      'POST',
      `/api/testclaw/anomalies/${encodeURIComponent(asStr(props.item.id))}/reopen`,
      {},
    );
    const j = asRec(res.data);
    if (!res.ok || !j.success) {
      toast(asStr(j.message) || `重新打开失败（HTTP ${res.status}）`, 'error');
      return;
    }
    toast('已退回待审核', 'success');
    toast(j.review ? '已新建待审核记录' : '没有新建审核记录（这条属于无需处理组）', 'info');
    emit('refresh');
  } catch (e) {
    toast(`重新打开失败：${errMsg(e)}`, 'error');
  } finally {
    busy.value = false;
  }
}

async function markManualHandled(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    const res = await tcRequest(
      'POST',
      `/api/testclaw/results/${encodeURIComponent(String(props.resultId))}/anomalies/bulk-close`,
      { anomaly_ids: [props.item.id], note: '待人工处理：人工确认已处理' },
    );
    const data = asRec(res.data);
    if (!res.ok || !data.success) throw new Error(asStr(data.message) || `HTTP ${res.status}`);
    const failed = asRecArray(data.failed);
    if (failed.length) {
      throw new Error(failed.map(f => asStr(f.message) || `#${asStr(f.anomaly_id)} 关闭失败`).join('；'));
    }
    toast('已处理，已闭环', 'success');
    emit('refresh');
    maybeExitBulkMode();
  } catch (e) {
    toast(`标记已处理失败：${errMsg(e)}`, 'error');
    emit('refresh');
  } finally {
    busy.value = false;
  }
}

/** 旧 tcMarkManualHandled 收尾：表格批量关闭模式下已没有可关闭行时退出批量模式。 */
function maybeExitBulkMode(): void {
  if (typeof document === 'undefined') return;
  const cancel = document.getElementById('tc-btn-bulk-cancel');
  if (!cancel) return;
  const selfId = asStr(props.item.id);
  const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('input.st-checkbox'));
  const remaining = boxes.some((el) => asStr(el.getAttribute('data-pid')) !== selfId);
  if (!remaining) cancel.click();
}

async function enterSupplement(): Promise<void> {
  const it = props.item;
  if (!it.item) {
    toast('这条还没有问题项，不能选动作', 'warning');
    return;
  }
  const inner = asRec(it.item);
  const innerStage = asStr(inner.stage);
  if (innerStage === 'queued' || innerStage === 'ai_processing') {
    toast('这条已经有一组动作在队，等它出结果再选新的', 'warning');
    return;
  }
  if (innerStage === 'closed') {
    toast('这条已闭环，要重新处理请先「重新打开」', 'warning');
    return;
  }
  const picked = await openParam({
    title: `异常 #${asStr(it.id)}：结论不对，重新诊断`,
    hint: '你认为哪里不对 / 希望 AI 往哪个方向查（例如：只有两条弱经验就判了非 bug，请按新证据重查）。方向和说明都选填。',
    need: '',
    optionalTarget: true,
    allowReviewCheckbox: false,
  });
  if (!picked) return;
  busy.value = true;
  try {
    const res = await tcRequest(
      'POST',
      `/api/testclaw/items/${encodeURIComponent(asStr(inner.id))}/actions`,
      {
        actions: ['diagnose'],
        note: picked.note || null,
        target_disposition: picked.target_disposition || null,
        target_verdict: null,
      },
    );
    const r = asRec(res.data);
    if (!res.ok || r.success === false) {
      toast(asStr(r.message) || `提交失败（${res.status}）`, 'error');
      emit('refresh');
      return;
    }
    toast('动作已选定，等「下发整批」送出', 'success');
    emit('refresh');
  } catch (e) {
    toast(errMsg(e) || '提交失败', 'error');
    emit('refresh');
  } finally {
    busy.value = false;
  }
}

async function openCorrection(): Promise<void> {
  const it = props.item;
  if (!tcCanCorrect(it, props.reviews, props.catalog)) {
    toast('这条不在可纠正范围（待确认的请走审核）', 'warning');
    return;
  }
  const inner = asRec(it.item);
  if (inner.id) {
    await enterSupplement();
    return;
  }
  const cur = props.correction;
  const curStatus = cur ? asStr(cur.status) : '';
  if (cur && curStatus === 'pending') {
    toast('这条已提过纠正，正在「待下发」里等随批次送出；要改要点可在下发前撤回重提', 'warning');
    return;
  }
  if (cur && curStatus === 'dispatched') {
    toast('这条已在纠正中，等这一轮有结论', 'warning');
    return;
  }
  const picked = await openParam({
    title: '重新诊断：补一个信息',
    hint: '机器判的是什么、你认为哪里不对（例如：只有两条弱经验就判了非 bug）。方向和说明都选填，AI 会参考。',
    need: '',
    optionalTarget: true,
    allowReviewCheckbox: false,
  });
  if (!picked) return;
  busy.value = true;
  try {
    const res = await tcRequest(
      'POST',
      `/api/testclaw/results/${encodeURIComponent(String(props.resultId))}/anomalies/${encodeURIComponent(asStr(it.id))}/corrections`,
      {
        reason: picked.note,
        action: ['diagnose'],
        action_note: picked.note,
        target_disposition: picked.target_disposition,
      },
    );
    const data = asRec(res.data);
    if (!res.ok || !data.success) throw new Error(asStr(data.message) || `HTTP ${res.status}`);
    toast('已记录，已加入待下发；点「下发整批处理」时与审核条目一起送出', 'success');
    emit('refresh');
  } catch (e) {
    toast(`提纠正失败: ${errMsg(e)}`, 'error');
    emit('refresh');
  } finally {
    busy.value = false;
  }
}

function handleCorrectionAction(action: TcCorrectionAction, correction: TcRec): void {
  if (action === 'open') {
    void openCorrection();
    return;
  }
  if (action === 'continue-chat') {
    continueInChat();
    return;
  }
  // 纠正的重新下达/撤回/拉回统一由弹窗壳处理（左栏与右栏共用同一路径）
  emit('correction-action', action, correction);
}

function continueInChat(): void {
  const review = rv.value;
  if (!review) {
    toast('未找到审核记录', 'error');
    return;
  }
  const threadId = props.session && props.session.kind === 'reused' ? props.session.threadId : null;
  const promptRaw = review.prompt_used;
  const promptUsed = typeof promptRaw === 'string' && promptRaw ? promptRaw : null;
  const url = tcContinueChatUrl(
    window.location.origin,
    window.location.pathname,
    threadId,
    promptUsed,
    asStr(props.item.id),
  );
  window.open(url, '_blank', 'noopener');
  toast(threadId ? '已在新标签页打开对应会话' : '本次审核没有原会话，新标签页会提示新建', 'info');
}

function openSpecialCheckModify(): void {
  const it = props.item;
  if (!it || it.id === undefined || it.id === null || asStr(it.id) === '') {
    toast('找不到这条问题，刷新后重试', 'warning');
    return;
  }
  const w: Window & { scOpenAiSession?: (id: unknown, name: unknown) => void } = window;
  if (typeof w.scOpenAiSession !== 'function') {
    toast('专项检查修改入口未加载，请从专项检查页面进入', 'error');
    return;
  }
  const raw = parseRaw(props.item.raw_data);
  const ck = asRec(raw.raw_check || raw.raw_log || raw.raw_alert || raw);
  const seq = ck['序号'] != null ? ck['序号'] : (ck.id != null ? ck.id : '');
  const name = asStr(ck['名称']) || asStr(ck.name);
  w.scOpenAiSession(seq, name);
}

function openUserSubmit(): void {
  if (!rv.value) return;
  userSubmitShow.value = true;
}

function onSubmitted(): void {
  emit('refresh');
}

function onCorrectionEvent(action: TcCorrectionAction, correction: TcRec): void {
  handleCorrectionAction(action, correction);
}

function onDraftRefresh(): void {
  emit('refresh');
}

function emitRedeliver(): void {
  if (rv.value) emit('redeliver', idVal(rv.value.id));
}
</script>

<template>
  <div class="tc-review-side">
    <!-- 已闭环 -->
    <div v-if="branch === 'closed'" class="tc-side-pane">
      <div class="tc-side-head">
        <b class="tc-side-title is-ok">✅ 已闭环</b>
        <span v-if="closedAt" class="tc-side-meta">{{ closedAt }}</span>
      </div>
      <div class="tc-side-text">
        {{ closedText }}
        <div v-if="closedEvidenceKind" class="tc-side-evidence">
          闭环证据：
          <a
            v-if="closedEvidenceKind === 'issue'"
            :href="closedIssueUrl"
            target="_blank"
            rel="noopener"
            class="tc-side-link"
          >issue ↗</a>
          <span v-else-if="closedEvidenceKind === 'exp'">经验 {{ closedExpId }}</span>
          <span v-else>{{ closedReason }}</span>
        </div>
      </div>
      <div v-if="requestedAction" class="tc-req-actions">
        <b class="tc-req-title">上次要求的动作</b>
        <div class="tc-req-desc">{{ requestedAction }}</div>
      </div>
      <div v-if="hasLifecycle" class="tc-side-reopen">
        <button type="button" class="tc-link-btn" :disabled="busy" @click="reopenAnomaly">↩ 重新打开</button>
        <span class="tc-side-hint">认为这条不该闭环？退回待审核重新裁决。已提的 issue / 已发的经验不会被收回</span>
      </div>
    </div>

    <!-- 已下发 / 已排队 -->
    <div v-else-if="branch === 'ai_processing' || branch === 'queued'" class="tc-side-pane">
      <div class="tc-side-head">
        <b class="tc-side-title">{{ inflightTitle }}</b>
      </div>
      <div class="tc-side-text">{{ inflightBody }}</div>
      <div v-if="chips.length" class="tc-chip-row">
        <span v-for="c in chips" :key="`${c.key}-${c.state}`" class="tc-chip">
          {{ c.label }} · {{ tcActionStateLabel(c.state, TC_ACTION_STATE_LABELS) }}
        </span>
      </div>
      <template v-if="isQueued">
        <div v-if="queuedDrafts.length" class="tc-na-group">
          <div class="tc-na-group-h">待提交草稿（下发前还能改）</div>
          <TestclawDraftPane
            v-for="art in queuedDrafts"
            :key="`q-${asStr(art.id)}`"
            :item="item"
            :art="art"
            :result-id="resultId"
            :label="kindLabel(art.kind)"
            @refresh="onDraftRefresh"
          />
        </div>
      </template>
      <div v-if="failedDrafts.length" class="tc-na-group">
        <div class="tc-na-group-h is-fail">提交失败草稿（已保留，可重试）</div>
        <TestclawDraftPane
          v-for="art in failedDrafts"
          :key="`f-${asStr(art.id)}`"
          :item="item"
          :art="art"
          :result-id="resultId"
          :label="kindLabel(art.kind)"
          :failed="true"
          @refresh="onDraftRefresh"
        />
      </div>
      <TestclawRescindBar v-if="isQueued" :info="rescind" :disabled="busy" @undo="onUndo" />
    </div>

    <!-- 执行机没做成，需要重新指示 -->
    <div v-else-if="branch === 'reject_fixing'" class="tc-side-pane">
      <div class="tc-side-head">
        <b class="tc-side-title is-err">⚠ 需要你给下一步指示</b>
      </div>
      <div class="tc-side-text">
        这一轮执行机没有做成（失败或结论与要求不符），需要你重新选一组动作下发。
        下面是你上一轮的要求、执行机交回的内容，判断完再选动作。
      </div>
      <div v-if="hasDisposition" class="tc-reject-disp">
        <div class="tc-side-head">
          <span class="tc-side-meta">当前定性</span>
          <span class="tc-pill" :style="pillStyle(dispColor)">{{ dispLabelOnly }}</span>
          <span v-if="rejectDispKey && rejectDispKey !== dispKey" class="tc-side-warn">
            上轮回执给的是 {{ rejectDispLabel }}
          </span>
        </div>
        <div class="tc-side-label">诊断摘要</div>
        <div class="tc-side-summary">{{ rejectDiagnosisText }}</div>
        <template v-if="evidenceTexts.length">
          <div class="tc-side-label">证据链（{{ evidenceTexts.length }} 条）</div>
          <div class="tc-evidence">
            <div v-for="(e, i) in evidenceTexts" :key="`${i}-${e}`" class="tc-evidence-line">· {{ e }}</div>
          </div>
        </template>
      </div>
      <div class="tc-side-label">本轮执行记录（{{ rejectActs.length }} 个动作）</div>
      <template v-if="rejectActs.length">
        <div v-for="a in rejectActs" :key="a.key" class="tc-act-result">
          <div class="tc-act-result-head">
            <b class="tc-act-result-name">{{ a.label }}</b>
            <span class="tc-act-result-state" :style="{ color: a.stateColor }">{{ a.stateLabel }}</span>
            <span v-if="a.finishedAt" class="tc-side-meta">{{ a.finishedAt }}</span>
          </div>
          <div class="tc-act-result-body">
            <div
              v-for="l in a.lines"
              :key="l.key"
              class="tc-act-line"
              :class="{ 'is-warn': l.tone === 'warn', 'is-err': l.tone === 'error', 'is-pre': l.pre }"
            ><b v-if="l.label">{{ l.label }}</b>{{ l.text }}</div>
          </div>
        </div>
      </template>
      <div v-else class="tc-side-muted">（没有动作记录）</div>
      <div class="tc-side-actions">
        <NButton type="primary" size="small" :disabled="busy" @click="enterSupplement">选动作重新下发</NButton>
      </div>
    </div>

    <!-- 无需处理组 -->
    <div v-else-if="branch === 'no_review'" class="tc-side-pane">
      <div class="tc-side-head">
        <b class="tc-side-title is-info">🎯 {{ tcNoReviewTitle(item.verdict) }}</b>
        <span class="tc-side-meta">{{ diagLabel }}</span>
      </div>
      <div class="tc-side-text">
        {{ tcNoReviewHint(item.verdict, verdictLabel) }}
        <div v-if="item.disposition" class="tc-side-subtext">AI 趋向：{{ asStr(item.disposition) }}</div>
      </div>
      <TestclawArgumentBlock v-if="argView" :item="item" />
      <div class="tc-side-actions">
        <NButton v-if="isManual" type="primary" size="small" :disabled="busy" @click="markManualHandled">✓ 已处理</NButton>
        <button type="button" class="tc-link-btn" :disabled="busy" @click="enterSupplement">🔍 重新诊断</button>
      </div>
      <div class="tc-side-hint">
        {{ isManual
          ? '人工处理完点「已处理」直接闭环；不同意 AI 的判断就重新诊断再走一轮。'
          : '不同意这个结论就重查一遍，AI 会带着新草稿交回来；不占待处理清单。' }}
      </div>
    </div>

    <!-- 未诊断 -->
    <div v-else-if="branch === 'undiagnosed'" class="tc-side-pane">
      <div class="tc-side-head">
        <b class="tc-side-title is-warn">⏳ 待处理 · {{ diagLabel }}</b>
        <span class="tc-side-meta">判定：{{ verdictLabel }}</span>
      </div>
      <div class="tc-side-text">
        这条还没有诊断结论——没有采过现场证据、也没有 AI 的定性趋向。
        没有结论就提交 issue / 经验都是猜，所以这里只给一个出口：补诊断。
      </div>
      <div class="tc-side-actions">
        <button type="button" class="tc-link-btn" :disabled="busy" @click="openCorrection">🔍 重新诊断</button>
      </div>
      <div class="tc-side-hint">
        诊断会一并给出结论和对应的草稿（产品问题出 issue 草稿、非产品问题出经验草稿）；
        出完才会出现提交入口。
      </div>
    </div>

    <!-- 有定性趋向：完整右栏块 -->
    <div v-else class="tc-side-pane">
      <div class="tc-side-head">
        <b class="tc-side-title">🧭 定性趋向</b>
        <span class="tc-pill" :style="pillStyle(dispColor)">{{ dispositionLabel }}</span>
        <span class="tc-side-meta">处置路径：{{ dispositionPath }}</span>
        <template v-if="rv">
          <span class="tc-pill" :style="pillStyle(reviewColor)">审核：{{ reviewLabel }}</span>
          <template v-if="!reviewPending">
            <span v-if="deliveryStatus === 'not_required'" class="tc-delivery-muted">— 无需下发执行机</span>
            <span v-else-if="deliveryStatus === 'delivered'" class="tc-delivery-ok" :title="deliveredTitle">
              ✓ 已送达执行机
            </span>
            <template v-else-if="deliveryStatus === 'failed'">
              <span class="tc-delivery-warn">⚠ 未送达：{{ deliveryError }}</span>
              <button type="button" class="tc-link-btn" @click="emitRedeliver">重投</button>
            </template>
            <span v-else class="tc-delivery-muted">投递状态未知</span>
          </template>
        </template>
      </div>

      <TestclawArgumentBlock v-if="argView" :item="item" />
      <template v-else>
        <div class="tc-side-label">诊断摘要</div>
        <div class="tc-side-summary">{{ diagnosisText }}</div>
      </template>

      <div v-if="requestedAction" class="tc-req-actions">
        <b class="tc-req-title">上次要求的动作</b>
        <div class="tc-req-desc">{{ requestedAction }}</div>
      </div>

      <template v-if="!argView">
        <div class="tc-side-label">证据链（{{ evidenceTexts.length }} 条）</div>
        <div class="tc-evidence" :class="{ 'tc-evidence-pending': reviewPending }">
          <template v-if="evidenceTexts.length">
            <div v-for="(e, i) in evidenceTexts" :key="`${i}-${e}`" class="tc-evidence-line">· {{ e }}</div>
          </template>
          <span v-else class="tc-side-muted">（无证据）</span>
        </div>
      </template>

      <!-- 待审核：操作区 -->
      <div v-if="reviewPending" class="tc-na-sections">
        <TestclawRescindBar :info="rescind" :disabled="busy" @undo="onUndo" />
        <div :id="`tc-review-action-panel-${asStr(item.id)}`" class="tc-action-panel">
          <template v-if="plan.keys.length">
            <template v-if="plan.panes.length || plan.hasFailed">
              <div v-if="plan.panes.length" class="tc-na-group tc-na-group-drafts">
                <div class="tc-na-group-h tc-na-group-h-accept">✓ 基本认可结论，并处理草稿</div>
                <div class="tc-na-draft-row" :class="plan.both ? 'two' : 'one'">
                  <TestclawDraftPane
                    v-for="p in plan.panes"
                    :key="p.kind"
                    :item="item"
                    :art="p.art"
                    :result-id="resultId"
                    :label="paneLabel(p)"
                    :selectable="true"
                    :checked="paneChecked(p.kind)"
                    @toggle="onToggleDraft"
                    @refresh="onDraftRefresh"
                  />
                </div>
                <div class="tc-na-batch">
                  <div class="tc-na-batch-top">
                    <label class="tc-na-batch-pick">
                      <input type="checkbox" :checked="selectState.allChecked" @change="onToggleAll" />
                      <span>全选</span>
                    </label>
                    <div class="tc-na-batch-hint">{{ selectState.hint }}</div>
                  </div>
                  <div class="tc-na-batch-btns">
                    <NButton
                      type="primary"
                      size="small"
                      :disabled="busy || selectState.disabled"
                      @click="onBatch('submit')"
                    >让AI直接提交</NButton>
                    <NButton
                      size="small"
                      :disabled="busy || selectState.disabled"
                      @click="onBatch('revise')"
                    >让AI修改后提交</NButton>
                  </div>
                </div>
              </div>
              <div v-if="plan.hasFailed" class="tc-na-group">
                <div class="tc-na-group-h is-fail">提交失败草稿（已保留，可重试）</div>
                <TestclawDraftPane
                  v-for="art in failedDrafts"
                  :key="`rf-${asStr(art.id)}`"
                  :item="item"
                  :art="art"
                  :result-id="resultId"
                  :label="kindLabel(art.kind)"
                  :failed="true"
                  @refresh="onDraftRefresh"
                />
              </div>
              <div v-if="plan.hasLower" class="tc-na-group tc-na-group-lower">
                <div class="tc-na-group-h tc-na-group-h-reject">✕ 不同意这个结论</div>
                <div class="tc-na-sec">
                  <div class="tc-na-sec-b">
                    <button
                      v-if="plan.userSubmit"
                      type="button"
                      class="tc-na-act"
                      title="你直接给 issue / 经验内容，跳过重新诊断和草稿生成"
                      @click="openUserSubmit"
                    >按我说的提交</button>
                    <button
                      v-for="b in lowerButtons"
                      :key="b.key"
                      type="button"
                      class="tc-na-act"
                      :data-key="b.key"
                      :title="b.hint"
                      @click="onAction(b.key)"
                    >{{ b.label }}<span v-if="b.star" class="tc-na-star">*</span></button>
                    <button
                      v-if="plan.specialModify"
                      type="button"
                      class="tc-na-act"
                      title="带提示词打开专项检查修改会话，改完下一轮运维自动读取新配置"
                      @click="openSpecialCheckModify"
                    >✏️ 修改该专项检查</button>
                  </div>
                </div>
              </div>
            </template>
            <div v-else class="tc-na-sections-inner">
              <template v-if="plan.hasLower">
                <div class="tc-na-sec">
                  <div class="tc-na-sec-b">
                    <button
                      v-if="plan.userSubmit"
                      type="button"
                      class="tc-na-act"
                      title="你直接给 issue / 经验内容，跳过重新诊断和草稿生成"
                      @click="openUserSubmit"
                    >按我说的提交</button>
                    <button
                      v-for="b in lowerButtons"
                      :key="b.key"
                      type="button"
                      class="tc-na-act"
                      :data-key="b.key"
                      :title="b.hint"
                      @click="onAction(b.key)"
                    >{{ b.label }}<span v-if="b.star" class="tc-na-star">*</span></button>
                    <button
                      v-if="plan.specialModify"
                      type="button"
                      class="tc-na-act"
                      title="带提示词打开专项检查修改会话，改完下一轮运维自动读取新配置"
                      @click="openSpecialCheckModify"
                    >✏️ 修改该专项检查</button>
                  </div>
                </div>
              </template>
              <div v-else class="tc-no-actions">当前阶段没有可选动作</div>
            </div>
          </template>
        </div>
        <div class="tc-nas-hint">
          <template v-if="rescind.kind !== 'none'">
            这一步已经定了，只能撤回重选。动作撤回后审核记录退回待审核，可以重新选。
          </template>
          <template v-else>
            点选即处理：选完直接落库并投递到这次检查的会话，由执行机按所选动作执行。「修改后提交」勾了「提交前再复核」的，AI 改完把草稿交回来你确认后再提交；不勾就直接提交。
          </template>
        </div>
        <div class="tc-na-group tc-na-group-session">
          <div class="tc-na-group-h">审核会话</div>
          <div id="tc-review-session-bar" class="tc-nas-text">
            <template v-if="sessionError">
              <span class="tc-nas-warn is-err">解析审核会话失败：{{ sessionError }}</span>
            </template>
            <template v-else-if="!session">正在解析审核会话…</template>
            <template v-else-if="session.kind === 'reused'">
              <span>复用本次检查的原会话</span>
              <code class="tc-nas-id">{{ session.threadId }}</code>
              <span class="tc-nas-note">带完整原始上下文，可先追问再裁决</span>
            </template>
            <template v-else>
              <span class="tc-nas-warn">⚠ 本次检查不是平台下发，没有可复用的原会话；AI 只能依据报告数据回答（无原始上下文）。</span>
            </template>
          </div>
          <div class="tc-nas-actions">
            <button type="button" class="tc-nas-ask" @click="continueInChat">去会话里追问 ↗</button>
          </div>
        </div>
      </div>

      <!-- 已裁决：处理进度 / 待审记录生成中 -->
      <template v-else>
        <div v-if="rv && processVisible" class="tc-process">
          <div class="tc-process-head">
            <span class="tc-process-state" :style="{ color: processColor }">● {{ processLabel }}</span>
            <span v-if="processAt" class="tc-side-meta">{{ processAt }}</span>
          </div>
          <div v-if="processIsFailed" class="tc-process-error">{{ processTipText }}</div>
          <div v-else-if="processWaiting" class="tc-process-tip">{{ processTipText }}</div>
          <template v-else-if="processIsDone">
            <div v-if="!processSummary" class="tc-process-tip">已处理完成（无摘要）</div>
            <div v-else class="tc-process-summary" :class="{ 'is-md': processIsMarkdown }">{{ processSummary }}</div>
          </template>
        </div>
        <div v-else-if="!rv" class="tc-no-review-row">
          <div class="tc-no-review-title"><b>📋 待审记录正在生成</b></div>
          <div class="tc-no-review-text">
            这条已有定性趋向（{{ TC_DISPOSITION_LABELS[dispKey] || dispKey || '-' }}），
            待审记录由系统自动创建。刷新后即可在这里裁决。
          </div>
          <button type="button" class="tc-link-btn" @click="emit('refresh')">刷新</button>
        </div>
        <TestclawCorrectionBlock
          :item="item"
          :correction="correction"
          :catalog="catalog"
          @correction-action="onCorrectionEvent"
        />
      </template>
    </div>

    <!-- 参数面板（动作参数 / 批量修改说明 / 重新诊断） -->
    <TestclawCorrectionModal
      :show="paramShow"
      :title="paramOpts.title"
      :hint="paramOpts.hint"
      :need="paramOpts.need"
      :optional-target="paramOpts.optionalTarget"
      :allow-review-checkbox="paramOpts.allowReviewCheckbox"
      @cancel="onParamCancel"
      @confirm="onParamConfirm"
    />

    <!-- 按我说的提交 -->
    <TestclawUserSubmitModal
      :show="userSubmitShow"
      :result-id="resultId"
      :review-id="rv ? idVal(rv.id) : ''"
      :stage="stage"
      @close="userSubmitShow = false"
      @submitted="onSubmitted"
    />
  </div>
</template>

<style scoped>
.tc-review-side {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  min-width: 0;
}

.tc-side-head {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
  margin-bottom: 8px;
}

.tc-side-title {
  font-size: var(--fs-13, 13px);
  color: var(--t);
  font-weight: var(--tc-fw-600, 600);
}

.tc-side-title.is-ok {
  color: var(--g);
}

.tc-side-title.is-err {
  color: var(--r);
}

.tc-side-title.is-warn {
  color: var(--y);
}

.tc-side-title.is-info {
  color: var(--b);
}

.tc-side-meta {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
}

.tc-side-label {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  margin-bottom: 2px;
}

.tc-side-summary {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
  margin-bottom: 8px;
}

.tc-side-text {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  line-height: 1.7;
  margin-bottom: 4px;
}

.tc-side-subtext {
  margin-top: 6px;
}

.tc-side-evidence {
  margin-top: 6px;
}

.tc-side-link {
  color: var(--c);
  text-decoration: none;
}

.tc-side-link:hover {
  text-decoration: underline;
}

.tc-side-hint {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  margin-top: 6px;
  line-height: 1.6;
}

.tc-side-muted {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}

.tc-side-warn {
  font-size: var(--fs-11, 11px);
  color: var(--y);
}

.tc-side-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 10px;
}

.tc-side-reopen {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--bd);
}

.tc-pill {
  padding: 2px 8px;
  border-radius: var(--tc-radius-4, 4px);
  font-size: var(--fs-11, 11px);
}

.tc-delivery-muted {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
}

.tc-delivery-ok {
  font-size: var(--fs-11, 11px);
  color: var(--g);
  cursor: help;
}

.tc-delivery-warn {
  font-size: var(--fs-11, 11px);
  color: var(--r);
}

.tc-link-btn {
  padding: 4px 10px;
  font-size: var(--fs-12, 12px);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  background: var(--surface-2);
  color: var(--t);
  cursor: pointer;
}

.tc-link-btn:hover {
  border-color: var(--c);
  color: var(--c);
}

.tc-link-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.tc-evidence {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.7;
}

.tc-evidence-pending {
  margin-bottom: 12px;
}

.tc-evidence-line {
  word-break: break-all;
}

.tc-req-actions {
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: var(--tc-radius-8, 8px);
  background: var(--surface-2);
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  line-height: 1.6;
}

.tc-req-title {
  color: var(--t);
  font-size: var(--fs-12, 12px);
  font-weight: var(--tc-fw-600, 600);
}

.tc-req-desc {
  color: var(--t);
  white-space: pre-wrap;
  margin-top: 4px;
}

.tc-chip-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}

.tc-chip {
  display: inline-flex;
  gap: 5px;
  padding: 2px 8px;
  border-radius: var(--tc-radius-4, 4px);
  font-size: var(--fs-11, 11px);
  background: var(--surface-3);
  border: 1px solid var(--bd);
  color: var(--t2);
}

.tc-na-group {
  margin-bottom: 10px;
}

.tc-na-group-h {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  font-weight: var(--tc-fw-600, 600);
  margin-bottom: 6px;
}

.tc-na-group-h-accept {
  color: var(--g);
}

.tc-na-group-h-reject {
  color: var(--y);
}

.tc-na-group-h.is-fail {
  color: var(--r);
}

.tc-na-draft-row {
  display: grid;
  gap: 10px;
}

.tc-na-draft-row.two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.tc-na-draft-row.one {
  grid-template-columns: minmax(0, 1fr);
}

@media (max-width: 820px) {
  .tc-na-draft-row.two {
    grid-template-columns: minmax(0, 1fr);
  }
}

.tc-na-batch {
  margin-top: 8px;
  padding: 8px 10px;
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-8, 8px);
  background: var(--surface-2);
}

.tc-na-batch-top {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.tc-na-batch-pick {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--fs-12, 12px);
  color: var(--t);
  cursor: pointer;
}

.tc-na-batch-hint {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  line-height: 1.6;
}

.tc-na-batch-btns {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.tc-na-sec-b {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.tc-na-act {
  padding: 6px 12px;
  font-size: var(--fs-12, 12px);
  line-height: 1.35;
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  background: var(--surface-2);
  color: var(--t);
  cursor: pointer;
  text-align: left;
}

.tc-na-act:hover {
  border-color: var(--c);
  color: var(--c);
}

.tc-na-star {
  color: var(--r);
  margin-left: 3px;
  font-weight: var(--tc-fw-700, 700);
}

.tc-no-actions {
  font-size: var(--fs-12, 12px);
  color: var(--r);
}

.tc-nas-hint {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  line-height: 1.6;
  margin: 8px 0;
}

.tc-na-group-session {
  border-top: 1px dashed var(--bd);
  padding-top: 8px;
}

.tc-nas-text {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  line-height: 1.7;
}

.tc-nas-id {
  font-size: var(--fs-11, 11px);
  color: var(--c);
  margin: 0 4px;
}

.tc-nas-note {
  color: var(--t2);
}

.tc-nas-warn {
  color: var(--y);
}

.tc-nas-warn.is-err {
  color: var(--r);
}

.tc-nas-actions {
  margin-top: 6px;
}

.tc-nas-ask {
  padding: 4px 10px;
  font-size: var(--fs-12, 12px);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  background: var(--surface-2);
  color: var(--t);
  cursor: pointer;
}

.tc-nas-ask:hover {
  border-color: var(--c);
  color: var(--c);
}

.tc-process {
  margin-bottom: 8px;
}

.tc-process-head {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 8px 0 6px;
}

.tc-process-state {
  font-size: var(--fs-11, 11px);
  font-weight: var(--tc-fw-600, 600);
}

.tc-process-error {
  font-size: var(--fs-12, 12px);
  color: var(--r);
  background: color-mix(in srgb, var(--r) 8%, transparent);
  padding: 8px;
  border-radius: var(--tc-radius-6, 6px);
  line-height: 1.6;
}

.tc-process-tip {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  line-height: 1.6;
}

.tc-process-summary {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  padding: 10px;
  line-height: 1.7;
  max-height: 280px;
  overflow: auto;
  word-break: break-word;
}

.tc-process-summary.is-md {
  white-space: pre-wrap;
}

.tc-no-review-row {
  background: var(--surface-2);
  border-radius: var(--tc-radius-8, 8px);
  padding: 12px;
  margin-bottom: 8px;
}

.tc-no-review-title {
  font-size: var(--fs-13, 13px);
  color: var(--t);
  margin-bottom: 6px;
}

.tc-no-review-text {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  line-height: 1.7;
  margin-bottom: 10px;
}

.tc-reject-disp {
  margin-bottom: 10px;
}

.tc-act-result {
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-8, 8px);
  padding: 10px 12px;
  margin-bottom: 8px;
  background: var(--surface-2);
}

.tc-act-result-head {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  margin-bottom: 4px;
}

.tc-act-result-name {
  font-size: var(--fs-12, 12px);
  color: var(--t);
}

.tc-act-result-state {
  font-size: var(--fs-11, 11px);
}

.tc-act-result-body {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.7;
}

.tc-act-line {
  margin-top: 4px;
  word-break: break-word;
}

.tc-act-line.is-warn {
  color: var(--y);
}

.tc-act-line.is-err {
  color: var(--r);
}

.tc-act-line.is-pre {
  white-space: pre-wrap;
}
</style>
