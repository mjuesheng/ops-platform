/**
 * testclawBatchModel.ts — 待办列表 / 下发预览 / 批次历史的纯数据模型
 *
 * 职责：把旧 Web_UI/pages/testclaw-detail.js 中的待办分组、下发预览口径、批次状态判定、
 *       批次历史/详情、投递与处理状态展示等纯逻辑显式参数化抽出，供三个弹窗组件与单测复用。
 * 数据来源：GET /api/testclaw/results/:id/batches、/api/testclaw/batches/:id、
 *           GET /api/testclaw/results/:id（全量异常）、results/:id/reviews、results/:id/corrections；
 *           POST results/:id/batches、results/:id/batches-v2、batches/:id/redispatch、
 *           reviews/:id/redeliver；DELETE items/:id/actions/:groupId、POST items/:id/actions/rescind。
 * 口径：
 *  - 批次 unsettled：status==='pending'（无论投递是否失败）一律未结束；
 *    settled 仅 completed / partial_failed / cancelled。
 *  - 待办分组与旧 tcPendingLists 一致：pending 待审核 / undelivered 已裁决未送达；
 *    queued 待下发动作 / corrections 待纠正。
 *  - 下发预览 6 条口径与旧 tests/api/testclaw_dispatch_preview.test.js 一致：
 *    无审核计数 0、部分裁决只计有裁决、已入批/已处理不计、已选动作/待纠正计入、
 *    closed/no_review 不计、同来源不重复（同一异常多来源合并为一行）。
 *  - 阶段过滤、裁决文案、动作翻译复用 testclawDetailModel，避免重复实现。
 */

import { asRec, asRecArray, asStr } from './tcTypes';
import type { TcRec } from './tcTypes';
import {
  TC_ACTION_STATE_LABELS,
  TC_BATCH_STATUS_LABELS,
  TC_DISPOSITION_COLORS,
  TC_DISPOSITION_LABELS,
  TC_PROCESS_COLORS,
  TC_PROCESS_LABELS,
  TC_REVIEW_STATUS_COLORS,
  TC_REVIEW_STATUS_LABELS,
  TC_CONFIDENCE_LABELS,
  TC_DISPOSITION_PATH,
  getAnomalyDesc,
  getAnomalyType,
  tcActionLabel,
  tcAnomalyBrief,
  tcCorrectionOf,
  tcDescribeActions,
  tcEvidenceList,
  tcPreviewVerdict,
  tcProcessTip,
  tcReviewOf,
  tcStageOf,
  type TcCorrectionMap,
  type TcPreviewVerdict as TcPreviewVerdictInfo,
  type TcReviewMap,
} from './testclawDetailModel';

/** 后端时间字符串格式化为本地 YYYY-MM-DD HH:mm:ss；空值返回 fallback */
export function tcFmtDateTime(value: unknown, fallback = '-'): string {
  if (value === null || value === undefined || value === '') return fallback;
  let d: Date;
  if (typeof value === 'string') d = new Date(value.replace(' ', 'T'));
  else if (typeof value === 'number') d = new Date(value);
  else if (value instanceof Date) d = new Date(value.getTime());
  else return String(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 列表里的一句话摘要：描述压成一行，超过 100 字截断 */
export function tcShortDesc(a: TcRec): string {
  const d = (getAnomalyDesc(a) || '').replace(/\s+/g, ' ').trim();
  return d.length > 100 ? `${d.substring(0, 100)}…` : d;
}

/** 待办行视角（旧 tcPendingRowList 的每行数据） */
export interface TcPendingRowView {
  id: string;
  badgeLabel: string;
  badgeColor: string;
  showUndelivered: boolean;
  undeliveredText: string;
  desc: string;
}

export function tcPendingRowView(a: TcRec, rv: TcRec | null, isUndelivered: boolean): TcPendingRowView {
  const d = rv ? asStr(rv.disposition) : '';
  return {
    id: asStr(a.id),
    badgeLabel: TC_DISPOSITION_LABELS[d] || d || '-',
    badgeColor: TC_DISPOSITION_COLORS[d] || 'var(--t2)',
    showUndelivered: isUndelivered,
    undeliveredText: isUndelivered ? `未送达：${asStr(rv ? rv.delivery_error : '') || '未知原因'}` : '',
    desc: tcShortDesc(a),
  };
}

export interface TcPendingLists {
  pending: TcRec[];
  undelivered: TcRec[];
}

/** 旧 tcPendingLists：阶段先挡 closed/no_review，再分待审核 / 已裁决但未送达 */
export function tcPendingLists(anomalies: TcRec[], reviews: TcReviewMap): TcPendingLists {
  const rows = anomalies || [];
  const inReviewQueue = (a: TcRec): boolean => {
    const stage = asStr(asRec(a.item).stage);
    return stage !== 'closed' && stage !== 'no_review';
  };
  const pending = rows.filter(a => {
    if (!inReviewQueue(a)) return false;
    const rv = tcReviewOf(a.id, reviews);
    return !!rv && asStr(rv.status) === 'pending';
  });
  const undelivered = rows.filter(a => {
    if (!inReviewQueue(a)) return false;
    const rv = tcReviewOf(a.id, reviews);
    return !!rv && asStr(rv.status) !== 'pending' && asStr(rv.delivery_status) === 'failed';
  });
  return { pending, undelivered };
}

/** 待下发动作分组（旧 tcQueuedV2Actions） */
export interface TcQueuedV2Group {
  a: TcRec;
  acts: TcRec[];
}

/** 旧 tcQueuedV2Actions：非终态、非 AI 处理中，且存在 queued 且未入批的动作 */
export function tcQueuedV2Actions(anomalies: TcRec[]): TcQueuedV2Group[] {
  const out: TcQueuedV2Group[] = [];
  for (const a of anomalies || []) {
    const stage = tcStageOf(a);
    if (stage === 'closed' || stage === 'no_review' || stage === 'ai_processing') continue;
    const acts = asRecArray(asRec(a.item).actions).filter(
      x => asStr(x.state) === 'queued' && !x.batch_id,
    );
    if (acts.length) out.push({ a, acts });
  }
  return out;
}

/** 旧 tcQueuedV2Count */
export function tcQueuedV2Count(anomalies: TcRec[]): number {
  return tcQueuedV2Actions(anomalies).length;
}

/** 旧 tcPendingCorrections：pending 且未入批的纠正行对应异常，非终态/非 AI 处理中 */
export function tcPendingCorrections(anomalies: TcRec[], corrections: TcCorrectionMap): TcRec[] {
  const out: TcRec[] = [];
  for (const a of anomalies || []) {
    const stage = tcStageOf(a);
    if (stage === 'closed' || stage === 'no_review' || stage === 'ai_processing') continue;
    const c = tcCorrectionOf(a.id, corrections);
    if (c && asStr(c.status) === 'pending' && !c.batch_id) out.push(a);
  }
  return out;
}

export interface TcPendingGroups extends TcPendingLists {
  queued: TcQueuedV2Group[];
  corrections: TcRec[];
  total: number;
}

/** 待办弹窗三分组汇总（pending / queued / corrections + undelivered） */
export function tcPendingGroups(
  anomalies: TcRec[],
  reviews: TcReviewMap,
  corrections: TcCorrectionMap,
): TcPendingGroups {
  const base = tcPendingLists(anomalies, reviews);
  const queued = tcQueuedV2Actions(anomalies);
  const corr = tcPendingCorrections(anomalies, corrections);
  return {
    pending: base.pending,
    undelivered: base.undelivered,
    queued,
    corrections: corr,
    total: base.pending.length + base.undelivered.length + queued.length + corr.length,
  };
}

/** 旧 tcDispatchableItems：已裁决（approved/rejected）且未处理、未入批、无待下发动作 */
export function tcDispatchableItems(anomalies: TcRec[], reviews: TcReviewMap): TcRec[] {
  const out: TcRec[] = [];
  for (const a of anomalies || []) {
    const stage = tcStageOf(a);
    if (stage === 'closed' || stage === 'no_review' || stage === 'ai_processing') continue;
    const rv = tcReviewOf(a.id, reviews);
    if (!rv) continue;
    if (asStr(rv.processing_state) === 'done') continue;
    if (rv.batch_id) continue;
    if (asRecArray(rv.pending_actions).length > 0) continue;
    const st = asStr(rv.status);
    if (st === 'approved' || st === 'rejected') out.push(a);
  }
  return out;
}

/** 旧 tcDispatchPreviewItems 的单条 */
export interface TcDispatchPreviewItem {
  a: TcRec;
  acts: TcRec[];
  corr: TcRec | null;
  rv: TcRec | null;
}

/**
 * 旧 tcDispatchPreviewItems 口径：
 * 同一异常的动作、纠正、审核三来源合并为一行；已入批/已处理/终态排除。
 */
export function tcDispatchPreviewItems(
  anomalies: TcRec[],
  reviews: TcReviewMap,
  corrections: TcCorrectionMap,
): TcDispatchPreviewItem[] {
  const queued = new Map<string, TcRec[]>();
  for (const g of tcQueuedV2Actions(anomalies)) {
    queued.set(String(g.a.id), g.acts);
  }
  const corrMap = new Map<string, TcRec>();
  for (const a of tcPendingCorrections(anomalies, corrections)) {
    const c = tcCorrectionOf(a.id, corrections);
    if (c) corrMap.set(String(a.id), c);
  }
  const out: TcDispatchPreviewItem[] = [];
  for (const a of anomalies || []) {
    const stage = tcStageOf(a);
    if (stage === 'closed' || stage === 'no_review' || stage === 'ai_processing') continue;
    const acts = queued.get(String(a.id)) || [];
    const corr = corrMap.get(String(a.id)) || null;
    const rv = tcReviewOf(a.id, reviews);
    const rs = rv ? asStr(rv.status) : '';
    const decidable = !!(
      rv &&
      (rs === 'approved' || rs === 'rejected') &&
      !rv.batch_id &&
      asStr(rv.processing_state) !== 'done'
    );
    if (!acts.length && !corr && !decidable) continue;
    out.push({ a, acts, corr, rv });
  }
  return out;
}

/** 下发预览总条数（旧 tcDispatchTotal） */
export function tcDispatchTotal(
  anomalies: TcRec[],
  reviews: TcReviewMap,
  corrections: TcCorrectionMap,
): number {
  return tcDispatchPreviewItems(anomalies, reviews, corrections).length;
}

/** 旧 tcPendingActionChips 的 chips 数据；空返回 [] */
export function tcPendingActionChips(rv: TcRec | null, catalog: TcRec | null): string[] {
  const acts = asRecArray(rv ? rv.pending_actions : undefined);
  return acts.map(a => tcActionLabel(asStr(a.action), catalog));
}

export interface TcRescindInfo {
  visible: boolean;
  groupId: string;
  ids: string;
  title: string;
  itemId: string;
}

export interface TcDispatchExecPart {
  kind: 'chip' | 'correction' | 'legacy';
  text: string;
}

/** 旧 tcRenderPreviewRescind 的数据 */
export function tcPreviewRescind(item: TcDispatchPreviewItem): TcRescindInfo {
  const acts = item.acts;
  if (!acts.length) {
    return { visible: false, groupId: '', ids: '', title: '', itemId: item.a.item ? asStr(asRec(item.a.item).id) : '0' };
  }
  const groupIds: string[] = [];
  const actIds: string[] = [];
  for (const act of acts) {
    const gid = asStr(act.group_id);
    if (gid && !groupIds.includes(gid)) groupIds.push(gid);
    actIds.push(asStr(act.id));
  }
  const ids = actIds.join(',');
  return {
    visible: true,
    groupId: groupIds.length === 1 ? groupIds[0] : '',
    ids,
    title: `撤回这些动作（ID ${ids}），回到选动作之前`,
    itemId: item.a.item ? asStr(asRec(item.a.item).id) : '0',
  };
}

/** 下发预览表格一行 */
export interface TcDispatchPreviewRow {
  anomalyId: string;
  type: string;
  typeTitle: string;
  verdict: TcPreviewVerdictInfo;
  execParts: TcDispatchExecPart[];
  note: string;
  noteTitle: string;
  rescind: TcRescindInfo;
}

/** 旧 tcOpenDispatchPreview 每行的纯数据 */
export function tcDispatchPreviewRow(item: TcDispatchPreviewItem, catalog: TcRec | null): TcDispatchPreviewRow {
  const a = item.a;
  const rv = item.rv;
  const verdict = tcPreviewVerdict(rv, item.acts);
  const parts: TcDispatchExecPart[] = [];
  if (item.acts.length) {
    for (const act of item.acts) {
      parts.push({ kind: 'chip', text: tcActionLabel(asStr(act.action), catalog) });
    }
  }
  if (item.corr) {
    const desc = tcDescribeActions(item.corr.next_action, catalog) || '未指定动作';
    parts.push({ kind: 'correction', text: `补做诊断：${desc}` });
  }
  if (!parts.length && rv) {
    const status = asStr(rv.status);
    const disp = asStr(rv.disposition);
    const verb = status === 'rejected'
      ? '按意见重新排查'
      : (disp === 'non_product_issue' ? '沉淀经验' : '提 issue');
    parts.push({ kind: 'legacy', text: verb });
  }
  const actNote = item.acts.map(x => asStr(x.note)).filter(Boolean).join('；');
  const rvNote = rv ? (asStr(rv.decision_note) || asStr(rv.next_action_note)) : '';
  const corrNote = item.corr ? asStr(item.corr.reason) : '';
  const note = actNote || rvNote || corrNote || '—';
  return {
    anomalyId: asStr(a.id),
    type: getAnomalyType(a) || '-',
    typeTitle: tcAnomalyBrief(a, 300),
    verdict,
    execParts: parts,
    note,
    noteTitle: note === '—' ? '' : note,
    rescind: tcPreviewRescind(item),
  };
}

export interface TcDispatchPreviewCounts {
  issue: number;
  experience: number;
  rediagnose: number;
}

/** 旧 tcOpenDispatchPreview 的计数 reduce 口径 */
export function tcDispatchPreviewCounts(items: TcDispatchPreviewItem[]): TcDispatchPreviewCounts {
  const counts: TcDispatchPreviewCounts = { issue: 0, experience: 0, rediagnose: 0 };
  for (const it of items) {
    const rv = it.rv;
    if (rv && asStr(rv.status) === 'rejected') {
      counts.rediagnose++;
      continue;
    }
    if (it.acts.length) {
      const desc = it.acts.map(x => asStr(x.action)).join(' ');
      if (desc.includes('diagnose') || desc.includes('diagnose_with_target')) {
        counts.rediagnose++;
        continue;
      }
      if (/exp/.test(desc) && !/issue/.test(desc)) {
        counts.experience++;
        continue;
      }
      counts.issue++;
      continue;
    }
    if (rv && asStr(rv.disposition) === 'non_product_issue') {
      counts.experience++;
    } else {
      counts.issue++;
    }
  }
  return counts;
}

export interface TcDispatchConfirmSteps {
  legacy: number;
  v2: number;
  total: number;
}

/** 旧 tcConfirmDispatch 的两条路径条数（legacy 先，v2 后） */
export function tcDispatchConfirmSteps(
  anomalies: TcRec[],
  reviews: TcReviewMap,
  corrections: TcCorrectionMap,
): TcDispatchConfirmSteps {
  const legacy = tcDispatchableItems(anomalies, reviews).length + tcPendingCorrections(anomalies, corrections).length;
  const v2 = tcQueuedV2Count(anomalies);
  return { legacy, v2, total: legacy + v2 };
}

/** 旧 tcApiReason：优先取 detail（字符串或 {message/error/detail}），否则 message/error */
export function tcApiReason(data: unknown): string {
  if (!data) return '';
  const rec = asRec(data);
  const det = rec.detail;
  if (typeof det === 'string' && det.trim()) return det.trim();
  if (det && typeof det === 'object') {
    const d = asRec(det);
    for (const key of ['message', 'error', 'detail']) {
      const val = d[key];
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
  }
  const raw = rec.message || rec.error;
  return typeof raw === 'string' ? raw.trim() : '';
}

/** 旧 tcApiFailText：msg 与 reason 不同则追加「：reason」 */
export function tcApiFailText(data: unknown, fallback: string): string {
  const rec = asRec(data);
  const rawMsg = rec.message || rec.error;
  const msg = (typeof rawMsg === 'string' && rawMsg) || fallback;
  const reason = tcApiReason(data);
  return reason && reason !== msg ? `${msg}：${reason}` : (msg || fallback);
}

export interface TcToastNotice {
  type: 'success' | 'warning' | 'error';
  text: string;
}

/** 旧 tcDispatchBatch 成功/失败响应 → toast */
export function tcDispatchBatchNotice(data: unknown): TcToastNotice {
  const rec = asRec(data);
  if (!rec.success) return { type: 'error', text: tcApiFailText(data, '下发失败') };
  const delivery = asRec(rec.delivery);
  const total = asStr(asRec(rec.batch).total);
  if (asStr(delivery.status) === 'delivered') {
    return { type: 'success', text: `已下发 ${total} 条，执行机开始处理` };
  }
  return {
    type: 'warning',
    text: `批次已建（${total} 条），但未能送达执行机：${tcApiReason(delivery) || '未知原因'}`,
  };
}

/** 旧 tcDispatchV2Batch 响应 → toast */
export function tcDispatchV2Notice(data: unknown): TcToastNotice {
  const rec = asRec(data);
  if (!rec.success) return { type: 'error', text: tcApiFailText(data, '动作下发失败') };
  const delivery = asRec(rec.delivery);
  const total = asStr(asRec(rec.batch).total);
  const merged = Number(rec.merged) || 0;
  if (asStr(delivery.status) === 'delivered') {
    return {
      type: 'success',
      text: merged
        ? `已把 ${merged} 条新动作并入上次失败的批次，共 ${total} 个动作已送达`
        : `已下发 ${total} 个动作，执行机开始处理`,
    };
  }
  return {
    type: 'warning',
    text: `动作批次已建（${total} 个），但未送达：${tcApiReason(delivery) || '未知原因'}`,
  };
}

/** 旧 tcRedispatchBatch 响应 → toast */
export function tcRedispatchNotice(data: unknown): TcToastNotice {
  const rec = asRec(data);
  if (rec.success) {
    const merged = Number(rec.merged) || 0;
    return {
      type: 'success',
      text: merged
        ? `已合并 ${merged} 条新增动作，重新投递（共 ${asStr(rec.total) || '0'} 个动作）`
        : '已重新投递',
    };
  }
  return { type: 'warning', text: tcApiFailText(data, '重投失败') };
}

export interface TcUndoActionsRequest {
  method: 'DELETE' | 'POST';
  path: string;
  body: Record<string, string> | undefined;
  confirmText: string;
}

/** 旧 tcUndoActions 的请求与确认文案：有唯一 groupId 走 DELETE，否则 POST rescind */
export function tcUndoActionsRequest(itemId: unknown, groupId?: string | null): TcUndoActionsRequest {
  const gid = groupId || '';
  const id = encodeURIComponent(asStr(itemId));
  if (gid) {
    return {
      method: 'DELETE',
      path: `/api/testclaw/items/${id}/actions/${encodeURIComponent(gid)}`,
      body: undefined,
      confirmText: '撤销这一组动作？撤回后回到选动作之前，动作记录会保留（标记为已撤回，不删除）。',
    };
  }
  return {
    method: 'POST',
    path: `/api/testclaw/items/${id}/actions/rescind`,
    body: { reason: '人工撤回' },
    confirmText: '撤回这条上还没下发的动作？撤回后回到选动作之前，动作记录会保留（标记为已撤回，不删除）。',
  };
}

export function tcRedeliverPath(reviewId: unknown): string {
  return `/api/testclaw/reviews/${encodeURIComponent(asStr(reviewId))}/redeliver`;
}

export function tcBatchesPath(resultId: string | number): string {
  return `/api/testclaw/results/${encodeURIComponent(asStr(resultId))}/batches`;
}

export function tcBatchDetailPath(batchId: unknown): string {
  return `/api/testclaw/batches/${encodeURIComponent(asStr(batchId))}`;
}

export function tcRedispatchPath(batchId: unknown): string {
  return `/api/testclaw/batches/${encodeURIComponent(asStr(batchId))}/redispatch`;
}

export function tcBatchesV2Path(resultId: string | number): string {
  return `/api/testclaw/results/${encodeURIComponent(asStr(resultId))}/batches-v2`;
}

/** 批次状态 ≤ 标签/颜色 */
export function tcBatchStatusColor(status: unknown): string {
  const s = asStr(status);
  if (s === 'completed') return 'var(--g)';
  if (s === 'partial_failed') return 'var(--r)';
  if (s === 'processing') return 'var(--c)';
  return 'var(--t2)';
}

export function tcBatchStatusLabel(status: unknown): string {
  const s = asStr(status);
  return TC_BATCH_STATUS_LABELS[s] || s;
}

/** 旧 tcBatchSettled：pending（含投递失败）不算结束；completed/partial_failed/cancelled 算结束 */
export function tcBatchSettled(b: TcRec | null | undefined): boolean {
  if (!b) return true;
  const status = asStr(b.status);
  if (status === 'pending') return false;
  return status === 'completed' || status === 'partial_failed' || status === 'cancelled';
}

/** 旧 tcPickFailedV2Batch：v2 批次且 pending 且投递失败 */
export function tcFailedV2Batch(batches: TcRec[] | null | undefined): TcRec | null {
  return (batches || []).find(
    b => !!b && asStr(b.model) === 'v2' && asStr(b.status) === 'pending' && asStr(b.delivery_status) === 'failed',
  ) || null;
}

/** 旧 tcLoadLastBatch 的选择：优先最近一条未结束，其次第一条（最新），空为 null */
export function tcLastBatch(batches: TcRec[] | null | undefined): TcRec | null {
  const list = batches || [];
  return list.find(b => !tcBatchSettled(b)) || list[0] || null;
}

/** 旧 tcRenderBatchProgress */
export interface TcBatchProgressView {
  id: string;
  statusText: string;
  statusColor: string;
  progressText: string;
  title: string;
  failedCount: number;
  pendingExtra: number;
  redispatchText: string;
  showRedispatch: boolean;
}

export function tcBatchProgressView(b: TcRec, dispatchTotal: number): TcBatchProgressView {
  const status = asStr(b.status);
  const delivery = asStr(b.delivery_status);
  const failedPending = status === 'pending' && delivery === 'failed';
  const total = Number(b.total) || 0;
  const done = Number(b.done_count) || 0;
  const failed = Number(b.failed_count) || 0;
  const pendingExtra = failedPending ? dispatchTotal : 0;
  return {
    id: asStr(b.id),
    statusText: tcBatchStatusLabel(status),
    statusColor: tcBatchStatusColor(status),
    progressText: `批次 ${tcBatchStatusLabel(status)} ${done}/${total}${failed ? ` · ${failed} 失败` : ''}`,
    title: `批次 #${asStr(b.id)}（第 ${asStr(b.batch_no)} 次下发）`,
    failedCount: failed,
    pendingExtra,
    redispatchText: `重投${pendingExtra ? `（+${pendingExtra} 新增）` : ''}`,
    showRedispatch: failedPending,
  };
}

/** 旧 tcRenderBatchHistory 的历史链接数据 */
export interface TcBatchHistoryEntries {
  total: number;
  liveCount: number;
  settledCount: number;
  live: TcRec | null;
  linkText: string;
  showLink: boolean;
  showLive: boolean;
}

export function tcBatchHistoryEntries(batches: TcRec[] | null | undefined): TcBatchHistoryEntries {
  const list = batches || [];
  if (!list.length) {
    return { total: 0, liveCount: 0, settledCount: 0, live: null, linkText: '', showLink: false, showLive: false };
  }
  const live = list.filter(b => !tcBatchSettled(b));
  const settled = list.length - live.length;
  if (live.length) {
    return {
      total: list.length,
      liveCount: live.length,
      settledCount: settled,
      live: live[0],
      linkText: settled ? `历次下发（${list.length}）` : '',
      showLink: !!settled,
      showLive: true,
    };
  }
  return {
    total: list.length,
    liveCount: 0,
    settledCount: settled,
    live: null,
    linkText: settled ? `历次下发（${settled}）` : '',
    showLink: !!settled,
    showLive: false,
  };
}

/** 旧 tcShowBatchHistory 每行的数据 */
export interface TcBatchHistoryRow {
  id: string;
  rowId: string;
  orderText: string;
  statusText: string;
  statusColor: string;
  progressText: string;
  createTime: string;
  canRedispatch: boolean;
  detailText: string;
  redispatchText: string;
}

export function tcBatchHistoryRow(b: TcRec): TcBatchHistoryRow {
  const id = asStr(b.id);
  const status = asStr(b.status);
  const total = Number(b.total) || 0;
  const done = Number(b.done_count) || 0;
  const failed = Number(b.failed_count) || 0;
  return {
    id,
    rowId: `tc-batch-row-${id}`,
    orderText: `第 ${asStr(b.batch_no)} 次`,
    statusText: tcBatchStatusLabel(status),
    statusColor: tcBatchStatusColor(status),
    progressText: `${done}/${total}${failed ? ` · ${failed} 失败` : ''}`,
    createTime: tcFmtDateTime(b.create_time),
    canRedispatch: !tcBatchSettled(b) && asStr(b.delivery_status) === 'failed',
    detailText: '详情',
    redispatchText: '重投',
  };
}

/** 旧 tcToggleBatchDetail 的 actions 分支一行 */
export interface TcBatchDetailActionRow {
  key: string;
  anomalyId: string;
  anomalyLabel: string;
  hasAnomaly: boolean;
  actionLabel: string;
  note: string;
  hasNote: boolean;
  stateLabel: string;
  stateColor: string;
  failed: boolean;
  errorText: string;
  jumpText: string;
}

export interface TcBatchDetailLegacyRow {
  key: string;
  anomalyId: string;
  state: string;
  errorText: string;
}

export interface TcBatchDetailView {
  kind: 'actions' | 'legacy' | 'empty';
  actions: TcBatchDetailActionRow[];
  legacy: TcBatchDetailLegacyRow[];
  emptyText: string;
  headers: { anomaly: string; action: string; note: string; state: string; error: string };
}

/** 旧 tcToggleBatchDetail：data.data||data；有 actions 走明细表，否则 items+corrections 走旧结构 */
export function tcBatchDetailView(data: unknown, catalog: TcRec | null): TcBatchDetailView {
  const raw = asRec(data);
  const payload = raw.data !== undefined && raw.data !== null && typeof raw.data === 'object'
    ? asRec(raw.data)
    : raw;
  const acts = asRecArray(payload.actions);
  const headers = { anomaly: '问题ID', action: '下发的动作', note: '补充说明', state: '状态', error: '失败/不符原因' };
  if (acts.length) {
    const actions: TcBatchDetailActionRow[] = acts.map((a, i) => {
      const failed = asStr(a.state) === 'failed' || !!a.error;
      const err = asStr(a.error);
      const diverged = !!a.diverged;
      const errorText = err || (diverged ? `结论不符：${asStr(a.diverged_reason) || '与人工要求不一致'}` : '');
      const note = asStr(a.note);
      const anomalyId = asStr(a.anomaly_id);
      const key = a.id !== undefined && a.id !== null ? `act-${asStr(a.id)}` : `act-${i}-${anomalyId}`;
      return {
        key,
        anomalyId,
        anomalyLabel: `#${anomalyId || '?'}`,
        hasAnomaly: !!anomalyId,
        actionLabel: tcActionLabel(asStr(a.action), catalog),
        note: note || '—',
        hasNote: !!note,
        stateLabel: TC_ACTION_STATE_LABELS[asStr(a.state)] || asStr(a.state),
        stateColor: failed ? 'var(--r)' : 'var(--t1)',
        failed,
        errorText,
        jumpText: '定位',
      };
    });
    return { kind: 'actions', actions, legacy: [], emptyText: '', headers };
  }
  const rawLegacy = [...asRecArray(payload.items), ...asRecArray(payload.corrections)];
  if (!rawLegacy.length) {
    return { kind: 'empty', actions: [], legacy: [], emptyText: '这一批没有可展示的下发明细', headers };
  }
  const legacy: TcBatchDetailLegacyRow[] = rawLegacy.map((it, i) => {
    const anomalyId = asStr(it.anomaly_id);
    return {
      key: `legacy-${i}-${anomalyId}`,
      anomalyId,
      state: asStr(it.processing_state) || asStr(it.delivery_status) || '',
      errorText: asStr(it.process_error) || asStr(it.delivery_error) || '',
    };
  });
  return { kind: 'legacy', actions: [], legacy, emptyText: '', headers };
}

/** 旧 tcDeliveryBadge 的数据 */
export interface TcDeliveryBadgeView {
  kind: 'none' | 'not_required' | 'delivered' | 'failed' | 'unknown';
  text: string;
  title: string;
  color: string;
  canRedeliver: boolean;
  reviewId: string;
}

export function tcDeliveryBadgeView(rv: TcRec | null): TcDeliveryBadgeView {
  if (!rv) {
    return { kind: 'none', text: '', title: '', color: 'var(--t2)', canRedeliver: false, reviewId: '' };
  }
  const s = asStr(rv.delivery_status);
  const id = asStr(rv.id);
  if (s === 'not_required') {
    return { kind: 'not_required', text: '— 无需下发执行机', title: '这条结论不需要执行机做后续处理', color: 'var(--t2)', canRedeliver: false, reviewId: id };
  }
  if (s === 'delivered') {
    const at = asStr(rv.delivered_at);
    return {
      kind: 'delivered',
      text: '✓ 已送达执行机',
      title: `结论已投递到执行机会话${at ? `\n送达时间：${at}` : ''}`,
      color: 'var(--g)',
      canRedeliver: false,
      reviewId: id,
    };
  }
  if (s === 'failed') {
    return {
      kind: 'failed',
      text: `⚠ 未送达：${asStr(rv.delivery_error) || '未知原因'}`,
      title: '结论未送达执行机，可点「重投」再试',
      color: 'var(--r)',
      canRedeliver: true,
      reviewId: id,
    };
  }
  return { kind: 'unknown', text: '投递状态未知', title: '', color: 'var(--t2)', canRedeliver: false, reviewId: id };
}

/** 旧 tcRenderProcessBlock 的数据 */
export interface TcProcessView {
  visible: boolean;
  ps: string;
  label: string;
  color: string;
  processedAt: string;
  mode: 'none' | 'failed' | 'running' | 'doneEmpty' | 'done';
  text: string;
  isMarkdown: boolean;
}

export function tcProcessView(rv: TcRec | null): TcProcessView {
  const ps = rv ? asStr(rv.processing_state) : '';
  if (!rv || !ps || ps === 'not_required') {
    return { visible: false, ps, label: '', color: 'var(--t2)', processedAt: '', mode: 'none', text: '', isMarkdown: false };
  }
  const label = TC_PROCESS_LABELS[ps] || ps;
  const color = TC_PROCESS_COLORS[ps] || 'var(--t2)';
  const processedAt = asStr(rv.processed_at);
  if (ps === 'failed') {
    return {
      visible: true, ps, label, color, processedAt, mode: 'failed',
      text: asStr(rv.process_error) || '处理失败', isMarkdown: false,
    };
  }
  if (ps === 'processing' || ps === 'pending') {
    return {
      visible: true, ps, label, color, processedAt, mode: 'running',
      text: tcProcessTip(rv), isMarkdown: false,
    };
  }
  const summary = asStr(rv.result_summary);
  if (!summary) {
    return {
      visible: true, ps, label, color, processedAt, mode: 'doneEmpty',
      text: '已处理完成（无摘要）', isMarkdown: false,
    };
  }
  return {
    visible: true, ps, label, color, processedAt, mode: 'done',
    text: summary, isMarkdown: /^#|\n#|\n- /.test(summary),
  };
}

/** 待办右侧面板：定性趋向信息块的数据（旧 tcRenderDispositionBlock 的只读部分） */
export interface TcDispositionInfo {
  hasDisposition: boolean;
  isPendingVerdict: boolean;
  title: string;
  label: string;
  color: string;
  path: string;
  reviewLabel: string;
  reviewColor: string;
  showDelivery: boolean;
  diagnosisNote: string;
  evidence: string[];
  evidenceEmptyText: string;
}

export function tcDispositionInfo(item: TcRec, rv: TcRec | null): TcDispositionInfo {
  const d = asStr(item.disposition);
  const verdict = asStr(item.verdict);
  if (!d) {
    const pendingVerdict = verdict === 'pending';
    return {
      hasDisposition: false,
      isPendingVerdict: pendingVerdict,
      title: '🧭 定性趋向',
      label: pendingVerdict ? '缺失' : '经验匹配结论',
      color: pendingVerdict ? 'var(--y)' : 'var(--t2)',
      path: '',
      reviewLabel: '',
      reviewColor: 'var(--t2)',
      showDelivery: false,
      diagnosisNote: '',
      evidence: [],
      evidenceEmptyText: '',
    };
  }
  const rvStatus = rv ? asStr(rv.status) : '';
  const evidence = tcEvidenceList(item.disposition_evidence).map(e =>
    typeof e === 'string' ? e : JSON.stringify(e),
  );
  const confidence = asStr(item.disposition_confidence);
  return {
    hasDisposition: true,
    isPendingVerdict: false,
    title: '🧭 定性趋向',
    label: `${TC_DISPOSITION_LABELS[d] || d}${confidence ? ` · ${TC_CONFIDENCE_LABELS[confidence] || confidence}` : ''}`,
    color: TC_DISPOSITION_COLORS[d] || 'var(--t2)',
    path: `处置路径：${TC_DISPOSITION_PATH[d] || '-'}`,
    reviewLabel: rv ? `审核：${TC_REVIEW_STATUS_LABELS[rvStatus] || rvStatus}` : '',
    reviewColor: rv ? (TC_REVIEW_STATUS_COLORS[rvStatus] || 'var(--t2)') : 'var(--t2)',
    showDelivery: !!rv && rvStatus !== 'pending',
    diagnosisNote: asStr(item.diagnosis_note) || '（未给出）',
    evidence,
    evidenceEmptyText: '（无证据）',
  };
}
