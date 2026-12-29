<!--
  异常详情弹窗壳：顶部上下文条 + 左侧只读详情 + 右侧操作栏 + 底部关闭。
  迁移自旧 Web_UI/pages/testclaw-detail.js：
    openAnomalyDetailModal / closeAnomalyDetailModal（5869–5994 行）、
    tcRedeliver（1393–1414 行）、tcLoadReviews / tcLoadCorrections（3263–3310 行）、
    tcLoadActionCatalog（3352–3388 行）、tcResolveReviewSession（3504–3513 行）、
    tcLinkExperienceIds / tcWrapExperienceIds / tcReplaceExpIdsInNode /
    tcOpenExperienceDetail（5996–6093 行）、_tcDetailModalEscHandler（5042 行起）。
  数据来源：props.item / props.detail 由页面组件传入；弹窗自己用 tcRequest 拉取
    reviews / corrections / actions / review-session / experience-library/ids。
  口径：操作完成后由子组件 emit refresh → 本组件重拉审核/纠正/会话数据，
        并 emit refresh 让父页面重载详情并更新 props；弹窗本身不由内部关闭，
        仅在用户点关闭 / 点遮罩空白 / 按 ESC（草稿编辑态除外）时 emit close。
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { CSSProperties } from 'vue';
import { NButton } from 'naive-ui';
import { tcRequest } from '../../api/testclaw';
import { asRec, asStr } from './tcTypes';
import type { TcRec } from './tcTypes';
import {
  TC_VERDICT_COLORS,
  TC_VERDICT_LABELS,
  getAnomalyType,
  parseRaw,
  tcCorrectionOf,
  tcReviewOf,
  tcStageOf,
} from './testclawDetailModel';
import type { TcCorrectionAction } from './testclawArgumentModel';
import {
  tcExperienceUrl,
  tcItemExperienceIds,
  tcMergeCorrectionRows,
  tcMergeReviewRows,
  tcSessionView,
} from './testclawReviewModel';
import type { TcSessionView } from './testclawReviewModel';
import { tcRedeliverPath } from './testclawBatchModel';
import TestclawAnomalyLeft from './TestclawAnomalyLeft.vue';
import TestclawReviewSide from './TestclawReviewSide.vue';

const props = defineProps<{
  show: boolean;
  resultId: string | number;
  item: TcRec | null;
  detail: TcRec | null;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'refresh'): void;
}>();

const rootRef = ref<HTMLElement | null>(null);

const reviews = shallowRef<Record<string, TcRec>>({});
const corrections = shallowRef<Record<string, TcRec>>({});
const catalog = shallowRef<TcRec | null>(null);
const session = shallowRef<TcSessionView | null>(null);
const sessionError = ref('');

let catalogLoaded = false;
let abortCtrl: AbortController | null = null;
let loadSeq = 0;
let scrollLocked = false;
let prevOverflow = '';
let expIndex: Set<string> = new Set();
let expPromise: Promise<void> | null = null;
let expGeneration = 0;

const expVersion = shallowRef(0);

function toast(text: string, type: string): void {
  window.showToast?.(text, type);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isAbortError(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError';
}

function pillStyle(color: string): CSSProperties {
  return { background: `color-mix(in srgb, ${color} 13%, transparent)`, color };
}

// ---------- 展示数据 ----------
const visible = computed<boolean>(() => props.show && Boolean(props.item));

const itemKey = computed<string>(() => {
  const it = props.item;
  if (!it) return '';
  return `${String(props.resultId)}::${asStr(it.id)}`;
});

const raw = computed<TcRec>(() => (props.item ? parseRaw(props.item.raw_data) : {}));
const split = computed<boolean>(() => {
  const it = props.item;
  if (!it) return false;
  return Boolean(tcStageOf(it)) || Boolean(it.disposition) || it.verdict === 'pending';
});
const rv = computed<TcRec | null>(() => {
  const it = props.item;
  if (!it) return null;
  return tcReviewOf(asStr(it.id), reviews.value);
});
const corr = computed<TcRec | null>(() => {
  const it = props.item;
  if (!it) return null;
  return tcCorrectionOf(asStr(it.id), corrections.value);
});

const src = computed<string>(() => {
  const it = props.item;
  return it ? (asStr(it.source) || '-') : '-';
});
const type = computed<string>(() => {
  const it = props.item;
  return (it && getAnomalyType(it)) || '-';
});
const verdictKey = computed<string>(() => asStr(props.item ? props.item.verdict : ''));
const verdictLabel = computed<string>(() => {
  const it = props.item;
  if (!it) return '-';
  return asStr(it.verdict_label) || TC_VERDICT_LABELS[verdictKey.value] || verdictKey.value || '-';
});
const verdictColor = computed<string>(() => TC_VERDICT_COLORS[verdictKey.value] || 'var(--t2)');

const clusterIp = computed<string>(() => {
  const detail = asRec(props.detail);
  const rawReport = parseRaw(detail.raw_report);
  const ctx = asRec(rawReport.env_context);
  return asStr(detail.cluster_ip)
    || asStr(rawReport.cluster_ip)
    || asStr(ctx.cluster_ip)
    || asStr(detail.env_name)
    || '-';
});

// ---------- 数据加载 ----------
async function loadReviews(signal: AbortSignal, seq: number): Promise<void> {
  try {
    const id = encodeURIComponent(String(props.resultId));
    const res = await tcRequest('GET', `/api/testclaw/results/${id}/reviews?t=${Date.now()}`, undefined, { signal });
    if (res.status === 304) return;
    if (seq !== loadSeq) return;
    const data = asRec(res.data);
    reviews.value = tcMergeReviewRows(data.reviews);
  } catch (e) {
    if (isAbortError(e)) return;
    toast(`加载审核记录失败：${errMsg(e)}`, 'error');
  }
}

async function loadCorrections(signal: AbortSignal, seq: number): Promise<void> {
  try {
    const id = encodeURIComponent(String(props.resultId));
    const res = await tcRequest('GET', `/api/testclaw/results/${id}/corrections`, undefined, { signal });
    if (seq !== loadSeq) return;
    const data = asRec(res.data);
    corrections.value = tcMergeCorrectionRows(data.corrections);
  } catch (e) {
    if (isAbortError(e)) return;
    toast(`加载纠正记录失败：${errMsg(e)}`, 'error');
  }
}

async function loadCatalog(signal: AbortSignal): Promise<void> {
  if (catalogLoaded && catalog.value) return;
  try {
    const res = await tcRequest('GET', '/api/testclaw/actions', undefined, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = asRec(res.data);
    if (!Array.isArray(data.actions)) throw new Error('动作目录格式异常');
    catalog.value = {
      actions: data.actions || [],
      stageActions: data.stageActions || {},
      actionGroups: data.actionGroups || {},
      stageText: data.stageText || {},
      orderBefore: data.orderBefore || {},
      verdicts: data.verdicts || [],
      correctableVerdicts: data.correctableVerdicts || [],
      reviewVerdict: data.reviewVerdict || 'pending',
    };
    catalogLoaded = true;
  } catch (e) {
    if (isAbortError(e)) return;
    toast(`动作清单加载失败：${errMsg(e)}`, 'error');
    if (!catalog.value) {
      catalog.value = {
        actions: [],
        stageActions: {},
        actionGroups: {},
        stageText: {},
        orderBefore: {},
        verdicts: [],
        correctableVerdicts: [],
        reviewVerdict: 'pending',
      };
    }
  }
}

async function loadSession(signal: AbortSignal, seq: number): Promise<void> {
  sessionError.value = '';
  try {
    const id = encodeURIComponent(String(props.resultId));
    const res = await tcRequest('GET', `/api/testclaw/results/${id}/review-session`, undefined, { signal });
    if (seq !== loadSeq) return;
    const data = asRec(res.data);
    if (!res.ok || data.success === false) throw new Error(asStr(data.message) || '解析审核会话失败');
    session.value = tcSessionView(data);
  } catch (e) {
    if (isAbortError(e)) return;
    if (seq !== loadSeq) return;
    session.value = null;
    sessionError.value = errMsg(e) || '解析审核会话失败';
  }
}

function ensureExpIds(): void {
  if (expPromise) return;
  expPromise = (async () => {
    try {
      const res = await tcRequest('GET', '/api/testclaw/experience-library/ids');
      const data = asRec(res.data);
      for (const k of Object.keys(asRec(data.ids))) expIndex.add(k);
    } catch {
      // 索引拉不到只认本条异常自带的经验 ID，不影响详情（旧 tcLoadExperienceIds 容错）
    }
    expGeneration += 1;
    expVersion.value = expGeneration;
  })();
}

function beginRequest(): { signal: AbortSignal; seq: number } {
  abortCtrl?.abort();
  abortCtrl = new AbortController();
  loadSeq += 1;
  return { signal: abortCtrl.signal, seq: loadSeq };
}

function startLoad(): void {
  const { signal, seq } = beginRequest();
  ensureExpIds();
  void Promise.all([
    loadReviews(signal, seq),
    loadCorrections(signal, seq),
    loadCatalog(signal),
    loadSession(signal, seq),
  ]);
}

function stopLoad(): void {
  abortCtrl?.abort();
  abortCtrl = null;
  loadSeq += 1;
}

async function reloadData(): Promise<void> {
  if (!visible.value) return;
  const { signal, seq } = beginRequest();
  await Promise.all([
    loadReviews(signal, seq),
    loadCorrections(signal, seq),
    loadCatalog(signal),
    loadSession(signal, seq),
  ]);
}

function onRefresh(): void {
  emit('refresh');
  void reloadData();
}

// ---------- 操作事件（左栏 / 右栏） ----------
async function onRedeliver(reviewId: string | number): Promise<void> {
  try {
    const res = await tcRequest('POST', tcRedeliverPath(reviewId), {});
    const data = asRec(res.data);
    if (!res.ok || !data.success) {
      throw new Error(asStr(data.message) || asStr(data.code) || `HTTP ${res.status}`);
    }
    toast('已重新投递到执行机会话', 'success');
    await reloadData();
    emit('refresh');
  } catch (e) {
    toast(`重投失败: ${errMsg(e)}`, 'error');
  }
}

async function onCorrectionAction(action: TcCorrectionAction, correction: TcRec): Promise<void> {
  const id = asStr(correction.id);
  if (!id) return;
  if (action === 'dismiss') {
    if (!window.confirm('撤回这条纠正？执行机不会再按它处理。')) return;
  }
  if (action === 'requeue') {
    if (!window.confirm(
      '拉回这条纠正？它会变成「待下发」，下次点「下发整批处理」时随批重发（带上正确的回执地址）。原来那条消息里执行机已经在做的事情，平台收不到回执。',
    )) return;
  }
  if (action !== 'redeliver' && action !== 'dismiss' && action !== 'requeue') return;
  const path = {
    redeliver: `/api/testclaw/corrections/${encodeURIComponent(id)}/dispatch`,
    dismiss: `/api/testclaw/corrections/${encodeURIComponent(id)}/dismiss`,
    requeue: `/api/testclaw/corrections/${encodeURIComponent(id)}/requeue`,
  }[action];
  const okText = {
    redeliver: '已重新下达',
    dismiss: '已撤回',
    requeue: '已拉回待下发，下次下发时随批重发',
  }[action];
  const failPrefix = {
    redeliver: '重投失败',
    dismiss: '撤回失败',
    requeue: '拉回失败',
  }[action];
  try {
    const res = await tcRequest('POST', path, {});
    const data = asRec(res.data);
    if (!res.ok || !data.success) throw new Error(asStr(data.message) || `HTTP ${res.status}`);
    toast(okText, 'success');
    await reloadData();
    emit('refresh');
  } catch (e) {
    toast(`${failPrefix}: ${errMsg(e)}`, 'error');
  }
}

// ---------- 经验 ID 链接 ----------
const EXP_ID_SKIP = new Set(['INPUT', 'TEXTAREA', 'BUTTON', 'SELECT', 'A', 'SCRIPT', 'STYLE', 'PRE', 'CODE', 'MARK']);

function replaceExpIdsInNode(node: Node, known: Set<string>): void {
  const text = node.nodeValue || '';
  const re = /\b([0-9a-f]{8})\b/gi;
  let m: RegExpExecArray | null;
  let last = 0;
  let frag: DocumentFragment | null = null;
  while ((m = re.exec(text))) {
    const id = m[1].toLowerCase();
    if (!known.has(id)) continue;
    if (!frag) frag = document.createDocumentFragment();
    if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
    const a = document.createElement('a');
    a.className = 'tc-exp-id';
    a.dataset.expId = id;
    a.setAttribute('role', 'link');
    a.setAttribute('tabindex', '0');
    a.title = `打开经验 ${id}`;
    a.textContent = m[1];
    frag.appendChild(a);
    last = m.index + m[0].length;
  }
  if (!frag) return;
  if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
  node.parentNode?.replaceChild(frag, node);
}

function wrapExperienceIds(root: HTMLElement, known: Set<string>): void {
  if (!known.size) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node: Node): number {
      if (!node.nodeValue || !/[0-9a-f]{8}/i.test(node.nodeValue)) {
        return NodeFilter.FILTER_REJECT;
      }
      for (let p = (node as Text).parentElement; p && p !== root; p = p.parentElement) {
        if (EXP_ID_SKIP.has(p.tagName)) return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Node[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) replaceExpIdsInNode(node, known);
}

function applyExpLinks(): void {
  const root = rootRef.value;
  const it = props.item;
  if (!root || !it) return;
  const known = new Set<string>(tcItemExperienceIds(it));
  for (const id of expIndex) known.add(id);
  wrapExperienceIds(root, known);
}

function openExperienceDetail(id: string): void {
  const url = tcExperienceUrl(window.location.href, id);
  if (!url) return;
  window.open(url, '_blank', 'noopener');
}

// ---------- 关闭 / 键盘 / 遮罩 ----------
function close(): void {
  emit('close');
}

function onRootClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null;
  const expLink = target && typeof target.closest === 'function' ? target.closest('.tc-exp-id') : null;
  if (expLink) {
    e.preventDefault();
    openExperienceDetail(asStr(expLink.getAttribute('data-exp-id')));
    return;
  }
  if (e.target === e.currentTarget) close();
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return;
  if (!visible.value) return;
  // 正在编辑草稿时 Esc 表示「放弃编辑」，让路给草稿卡片处理
  if (document.querySelector('#tc-anomaly-detail-modal .tc-na-draft-editbox:not([hidden])')) return;
  close();
}

function lockScroll(): void {
  if (scrollLocked) return;
  prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  scrollLocked = true;
}

function unlockScroll(): void {
  if (!scrollLocked) return;
  document.body.style.overflow = prevOverflow;
  scrollLocked = false;
}

// ---------- 生命周期与响应 ----------
let lastLoadToken = '';

watch([visible, itemKey], ([vis, key]) => {
  if (vis && key) {
    if (lastLoadToken !== key) {
      lastLoadToken = key;
      startLoad();
    }
  } else if (!vis) {
    if (lastLoadToken !== '') {
      lastLoadToken = '';
      stopLoad();
    }
  }
}, { immediate: true });

watch(visible, (vis) => {
  if (vis) lockScroll();
  else unlockScroll();
}, { immediate: true });

watch(
  [() => props.item, () => props.detail, reviews, corrections, catalog, session, sessionError, expVersion],
  () => {
    if (!visible.value) return;
    void nextTick(() => {
      void nextTick(() => applyExpLinks());
    });
  },
  { immediate: true },
);

onMounted(() => {
  document.addEventListener('keydown', onKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown);
  stopLoad();
  unlockScroll();
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible && item"
      id="tc-anomaly-detail-modal"
      ref="rootRef"
      class="tc-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="AI 运维详情记录"
      :data-anomaly-id="asStr(item.id)"
      @click="onRootClick"
    >
      <div class="tc-modal tc-anomaly-modal" :class="{ 'is-split': split }">
        <div class="tc-modal-header tc-anomaly-header">
          <h2><span class="icon">📋</span> AI 运维详情记录</h2>
          <button type="button" class="tc-modal-close" title="关闭" aria-label="关闭" @click="close">
            <svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false">
              <use :href="'common/nav-icons.svg#x'"></use>
            </svg>
          </button>
        </div>

        <div :class="split ? 'tc-detail-split' : 'tc-modal-body'">
          <div :class="split ? 'tc-detail-split-main' : ''">
            <div class="tc-ctx-bar">
              <span class="tc-ctx-label">来源:</span><b class="tc-ctx-value">{{ src }}</b>
              <span class="tc-ctx-sep">|</span>
              <span class="tc-ctx-label">集群IP:</span><b class="tc-ctx-value">{{ clusterIp }}</b>
              <span class="tc-ctx-sep">|</span>
              <span class="tc-ctx-label">类型:</span><b class="tc-ctx-value">{{ type }}</b>
              <span class="tc-ctx-sep">|</span>
              <span class="tc-ctx-label">判定:</span>
              <span class="tc-ctx-pill" :style="pillStyle(verdictColor)">{{ verdictLabel }}</span>
            </div>
            <TestclawAnomalyLeft
              :item="item"
              :raw="raw"
              :split="split"
              :correction="corr"
              :review="rv"
              :catalog="catalog"
              :reviews="reviews"
              @redeliver="onRedeliver"
              @correction-action="onCorrectionAction"
            />
          </div>
          <div v-if="split" class="tc-detail-split-side">
            <TestclawReviewSide
              :item="item"
              :result-id="resultId"
              :review="rv"
              :correction="corr"
              :catalog="catalog"
              :reviews="reviews"
              :session="session"
              :session-error="sessionError"
              @refresh="onRefresh"
              @redeliver="onRedeliver"
              @correction-action="onCorrectionAction"
            />
          </div>
        </div>

        <div class="tc-modal-footer tc-anomaly-foot">
          <NButton size="small" @click="close">关闭</NButton>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tc-anomaly-modal {
  width: min(860px, calc(100vw - 48px));
  max-height: 88vh;
}

.tc-anomaly-modal.is-split {
  width: min(1280px, calc(100vw - 48px));
}

.tc-anomaly-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--bd);
}

.tc-anomaly-header h2 {
  margin: 0;
  font-size: var(--fs-15, 15px);
  color: var(--t);
  display: flex;
  align-items: center;
  gap: 6px;
}

.tc-detail-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 430px);
  gap: 16px;
  min-height: 0;
  flex: 1 1 auto;
  overflow: hidden;
  padding: 14px 16px;
}

.tc-detail-split-main,
.tc-detail-split-side {
  overflow-y: auto;
  min-height: 0;
  padding-right: 2px;
}

.tc-detail-split-side {
  border-left: 1px solid var(--bd);
  padding-left: 16px;
}

.tc-ctx-bar {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  margin-bottom: 12px;
  padding: 10px 12px;
  background: var(--surface-2);
  border-radius: var(--tc-radius-8, 8px);
}

.tc-ctx-label {
  font-size: var(--fs-13, 13px);
  color: var(--t2);
}

.tc-ctx-value {
  color: var(--t);
  font-size: var(--fs-13, 13px);
}

.tc-ctx-sep {
  color: var(--bd);
}

.tc-ctx-pill {
  padding: 2px 8px;
  border-radius: var(--tc-radius-4, 4px);
  font-size: var(--fs-11, 11px);
}

.tc-anomaly-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 10px 16px;
  border-top: 1px solid var(--bd);
}

@media (max-width: 900px) {
  .tc-detail-split {
    grid-template-columns: minmax(0, 1fr);
    overflow-y: auto;
  }

  .tc-detail-split-main,
  .tc-detail-split-side {
    overflow: visible;
  }

  .tc-detail-split-side {
    border-left: none;
    border-top: 1px solid var(--bd);
    padding-left: 0;
    padding-top: 12px;
  }
}
</style>
