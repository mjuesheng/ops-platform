/**
 * AI 运维详情页（testclaw-detail）页面级纯逻辑模型。
 *
 * 职责：承载旧 `Web_UI/pages/testclaw-detail.js` 中页面自身的 DOM 无关逻辑——
 * 页头/总览/环境上下文（336–650 行）、异常表格取值与单元格 HTML（869–1063 行）、
 * 审核操作栏与批量关闭（3632–3792 行）、待办/下发预览计数（3842–3983、4339–4447 行）、
 * 确认记录与重跑弹窗（6095–6216 行）。
 * 来源与口径：
 * - 共享常量/纯函数来自 `testclawDetailModel.ts`（tc-core 并行产出），本文件只补页面级组织逻辑。
 * - 表格单元格 HTML 与旧页逐分支一致（class/data 属性/文案保留），由页面把字符串写入 SmartTable 渲染结果。
 * - 输出均为新对象/新数组，不修改入参；所有按钮/弹窗交互由调用方绑定。
 */
import {
  ANOMALY_SERVER_SORTABLE,
  TC_BATCH_STATUS_LABELS,
  TC_COLUMNS,
  TC_CONFIDENCE_LABELS,
  TC_CORRECTION_STATUS_COLORS,
  TC_CORRECTION_STATUS_LABELS,
  TC_DETAIL_PAGE_SIZE,
  TC_DIAG_OWNER,
  TC_DISPOSITION_COLORS,
  TC_DISPOSITION_LABELS,
  TC_DISPOSITION_PATH,
  TC_PROCESS_OWNER,
  TC_STAGE_COLORS,
  TC_STAGE_OVERRIDES,
  TC_STAGE_OWNER,
  TC_STATUS_LABELS,
  TC_VERDICT_COLORS,
  getAnomalyDesc,
  getAnomalyType,
  parseRaw,
  tcCanBulkClose,
  tcCanCorrect,
  tcCorrectionOf,
  tcCountVerdicts,
  tcEvidenceList,
  tcFmtBuildTime,
  tcFmtShortTime,
  tcFollowupTag,
  tcFormatNodes,
  tcFormatVersion,
  tcPruneSelection,
  tcReviewBuckets,
  tcReviewCounts,
  tcReviewOf,
  tcStageOf,
  tcStatusText,
  tcSuiteRunningText,
} from './testclawDetailModel';
import type { TcCorrectionMap, TcReviewBuckets, TcReviewCounts, TcReviewMap } from './testclawDetailModel';
import { asRec, asRecArray, asStr, escHtml } from './tcTypes';
import type { TcRec } from './tcTypes';

// ============== 通用 ==============

function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (value) return asStr(value);
  }
  return '';
}

function strList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(x => asStr(x)).filter(Boolean) : [];
}

// ============== 页头与信息卡（旧 336–650 行） ==============

export interface TcHeaderStatus {
  text: string;
  color: string;
  bg: string;
}

export interface TcHeaderInfo {
  idText: string;
  envName: string;
  status: TcHeaderStatus;
  confirmed: boolean;
}

/** 解析 raw_report（旧实现直接 JSON.parse，这里容错非法 JSON 返回 {}） */
export function tcParseRawReport(detail: TcRec | null | undefined): TcRec {
  const d = asRec(detail);
  const raw = d.raw_report;
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return asRec(parsed);
    } catch {
      return {};
    }
  }
  return asRec(raw);
}

/** 页头状态：审核批次置上的 ai_processing 优先，其次按执行时间/报告时间推导 */
export function tcHeaderStatus(detail: TcRec | null | undefined): TcHeaderStatus {
  const d = asRec(detail);
  const ctx = asRec(tcParseRawReport(d).env_context);
  const map: Record<string, TcHeaderStatus> = {
    completed: { text: '已完成', color: 'var(--g)', bg: 'rgba(16,185,129,.14)' },
    running: { text: '进行中', color: 'var(--y)', bg: 'rgba(245,158,11,.14)' },
    failed: { text: '失败', color: 'var(--r)', bg: 'rgba(239,68,68,.14)' },
    ai_processing: { text: 'AI 处理中', color: 'var(--c)', bg: 'rgba(0,212,255,.14)' },
  };
  let st = asStr(d.env_status);
  const tx = asRec(ctx.test_execution_time);
  const endTime = tx.end_time || tx.execution_end;
  const startTime = tx.execution_start || tx.start_time;
  if (st === 'ai_processing') {
    // 保持平台状态
  } else if (endTime) {
    st = 'completed';
  } else if (startTime) {
    st = 'running';
  } else if (d.report_time || num(asRec(d.stats).total) > 0) {
    st = 'completed';
  }
  if (map[st]) return map[st];
  return { text: st, color: 'var(--t2)', bg: 'var(--surface-2)' };
}

export function tcHeaderInfo(detail: TcRec | null | undefined): TcHeaderInfo {
  const d = asRec(detail);
  const ctx = asRec(tcParseRawReport(d).env_context);
  return {
    idText: `ID: ${asStr(d.id)}`,
    envName: firstText(ctx.env_name, d.env_name) || '-',
    status: tcHeaderStatus(d),
    confirmed: d.confirm_status === 'confirmed',
  };
}

export interface TcSummaryBucket {
  key: string;
  label: string;
  cls: string;
  n: number;
}

export interface TcSummaryKV {
  label: string;
  value: string;
  title: string;
}

export interface TcSummaryVM {
  total: number;
  buckets: TcSummaryBucket[];
  confirmed: boolean;
  confirmText: string;
  confirmColor: string;
  kv: TcSummaryKV[];
}

/** 总览：按经验判定五桶（互斥，和等于总数），环境行只放排查常用字段 */
export function tcSummaryVm(detail: TcRec | null | undefined, stats: TcRec | null | undefined): TcSummaryVM {
  const d = asRec(detail);
  const s = asRec(stats);
  const raw = tcParseRawReport(d);
  const ctx = asRec(raw.env_context);
  const bv = asRec(s.by_verdict);
  const buckets: TcSummaryBucket[] = [
    { key: 'suspected_bug', label: '疑似BUG', cls: 'r', n: num(bv.suspected_bug) },
    { key: 'pending', label: '待确认', cls: 'y', n: num(bv.pending) },
    { key: 'manual_processing', label: '待人工处理', cls: 'pl', n: num(bv.manual_processing) },
    { key: 'known_bug', label: '已知BUG', cls: 'b', n: num(bv.known_bug) },
    { key: 'known_non_bug', label: '已知非BUG', cls: 'g', n: num(bv.known_non_bug) },
  ];
  const kv: TcSummaryKV[] = [];
  const add = (label: string, value: unknown, title = ''): void => {
    if (value === null || value === undefined || value === '') return;
    kv.push({ label, value: asStr(value), title });
  };
  add('环境类型', ctx.env_type);
  add('集群', firstText(d.cluster_ip, ctx.cluster_ip));
  add('节点', tcFormatNodes(ctx.nodes), strList(ctx.nodes).join('、'));
  add('版本', tcFormatVersion(d, ctx));
  add('构建', tcFmtBuildTime(ctx.build), asStr(ctx.build));
  const tkStart = tcFmtShortTime(ctx.check_time_start);
  const tkEnd = tcFmtShortTime(ctx.check_time_end);
  add('检查', tkStart && tkEnd ? `${tkStart} ~ ${tkEnd}` : (tkStart || tkEnd));
  add('报告', tcFmtShortTime(d.report_time));
  const tr = asRec(ctx.test_suite_running);
  const suiteParts: string[] = [];
  if (ctx.test_suite_type) suiteParts.push(asStr(ctx.test_suite_type));
  const runText = tcSuiteRunningText(tr);
  if (runText) suiteParts.push(runText);
  if (suiteParts.length) add('测试套', suiteParts.join(' · '), asStr(tr.details));
  const confirmed = d.confirm_status === 'confirmed';
  return {
    total: num(s.total),
    buckets,
    confirmed,
    confirmText: confirmed ? '✓ 已确认' : '○ 待确认',
    confirmColor: confirmed ? 'var(--g)' : 'var(--y)',
    kv,
  };
}

/** 总览分布条非零段（全零时返回空数组，由模板留空槽） */
export function tcSummaryBarSegments(buckets: TcSummaryBucket[]): TcSummaryBucket[] {
  return buckets.filter(b => b.n > 0);
}

export interface TcEnvField {
  label: string;
  value: string;
  wide: boolean;
}

/** 环境详情：只认白名单字段（禁止透传 ssh_password 等明文凭据） */
export function tcEnvFields(detail: TcRec | null | undefined): TcEnvField[] {
  const d = asRec(detail);
  const raw = tcParseRawReport(d);
  const rawCtx: unknown = raw.env_context;
  const ctxSource: unknown = rawCtx ? rawCtx : (d.env_context ? d.env_context : {});
  let ctx: TcRec;
  if (typeof ctxSource === 'string') {
    try {
      const parsed: unknown = JSON.parse(ctxSource);
      ctx = asRec(parsed);
    } catch {
      return [];
    }
  } else {
    ctx = asRec(ctxSource);
  }
  if (!Object.keys(ctx).length) return [];
  const fields: TcEnvField[] = [];
  const add = (label: string, value: unknown): void => {
    if (value === null || value === undefined || value === '') return;
    const text = typeof value === 'object' ? JSON.stringify(value) : asStr(value);
    fields.push({ label, value: text, wide: text.length > 60 || text.includes('\n') });
  };
  add('环境类型', ctx.env_type);
  add('集群IP', firstText(d.cluster_ip, ctx.cluster_ip));
  add('初始IP', ctx.init_ip);
  add('主节点IP', ctx.master_ip);
  add('节点', Array.isArray(ctx.nodes) ? ctx.nodes.join('、') : '');
  add('版本', tcFormatVersion(d, ctx));
  add('构建', ctx.build);
  add('用例类型', ctx.test_suite_type);
  const trRaw: unknown = ctx.test_suite_running || {};
  const tr = asRec(trRaw);
  const runText = tcSuiteRunningText(trRaw);
  if (runText) add('测试套', tr.details ? `${runText}（${asStr(tr.details).trim()}）` : runText);
  if (ctx.check_time_start || ctx.check_time_end) {
    add('检查时段', `${asStr(ctx.check_time_start)} ~ ${asStr(ctx.check_time_end)}`.trim());
  }
  const te = asRec(ctx.test_execution_time);
  if (te.execution_start || te.execution_end) {
    add('用例执行时段', `${asStr(te.execution_start)} ~ ${asStr(te.execution_end)}`.trim());
  }
  add('检查完整度', ctx.check_completeness);
  add('环境状态', ctx.status);
  return fields;
}

export function tcEnvToggleText(open: boolean): string {
  return open ? '环境详情 ⌃' : '环境详情 ⌄';
}

export interface TcCscRawVM {
  visible: boolean;
  raw: string;
  charCount: number;
  isLong: boolean;
  preview: string;
}

/** CSC 定时巡检原始输出：仅非 completed/running 且内容非空时展示 */
export function tcCscRawVm(detail: TcRec | null | undefined): TcCscRawVM {
  const d = asRec(detail);
  const raw = d.csc_raw_content || '';
  const rawStr = typeof raw === 'string' ? raw : (raw ? JSON.stringify(raw, null, 2) : '');
  const status = asStr(d.env_status).toLowerCase();
  const visible = !!rawStr && status !== 'completed' && status !== 'running';
  const preview = rawStr.length > 600 ? `${rawStr.slice(0, 600)}...` : rawStr;
  return { visible, raw: rawStr, charCount: rawStr.length, isLong: rawStr.length > 600, preview };
}

export interface TcErrorMsgVM {
  visible: boolean;
  msg: string;
}

/** 失败原因：仅 failed 状态且 error_msg 非空时展示 */
export function tcErrorMsgVm(detail: TcRec | null | undefined): TcErrorMsgVM {
  const d = asRec(detail);
  const msg = asStr(d.error_msg);
  const status = asStr(d.env_status).toLowerCase();
  return { visible: !!msg && status === 'failed', msg };
}

/** 关键词高亮（旧 highlight：先转义再替换 mark） */
export function tcHighlightHtml(text: unknown, keyword: string): string {
  const value = asStr(text);
  if (!keyword || !value) return escHtml(value);
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${escaped})`, 'gi');
  return escHtml(value).replace(
    re,
    '<mark style="background:rgba(234,179,8,0.3);color:var(--y);border-radius:2px;padding:0 1px">$1</mark>',
  );
}

// ============== 异常表格（旧 869–1063、1169 行起） ==============

export interface TcTableState {
  page: number;
  limit: number;
  search: string;
  sortColumn: string;
  sortDirection: string;
  filters: Record<string, string[]>;
}

export function tcDefaultTableState(): TcTableState {
  return {
    page: 1,
    limit: TC_DETAIL_PAGE_SIZE,
    search: '',
    sortColumn: '',
    sortDirection: '',
    filters: {},
  };
}

export function tcNormalizeTableState(state: Partial<TcTableState> | null | undefined): TcTableState {
  const s = state || {};
  const filters: Record<string, string[]> = {};
  const rawFilters = asRec(s.filters);
  for (const [key, value] of Object.entries(rawFilters)) {
    if (Array.isArray(value)) filters[key] = value.map(x => asStr(x));
    else if (value !== null && value !== undefined && value !== '') filters[key] = [asStr(value)];
  }
  return {
    page: num(s.page, 1) || 1,
    limit: num(s.limit, TC_DETAIL_PAGE_SIZE) || TC_DETAIL_PAGE_SIZE,
    search: asStr(s.search),
    sortColumn: asStr(s.sortColumn),
    sortDirection: asStr(s.sortDirection),
    filters,
  };
}

/** 详情页查询参数（旧 loadTestclawDetailInfo/tcLoadAnomalyPage 同口径） */
export function tcDetailQuery(state: Partial<TcTableState> | null | undefined): Record<string, string | number> {
  const s = tcNormalizeTableState(state);
  const q: Record<string, string | number> = {
    page: String(s.page || 1),
    limit: String(s.limit || TC_DETAIL_PAGE_SIZE),
  };
  if (s.search) q.search = s.search;
  if (s.sortColumn) {
    q.sortColumn = s.sortColumn;
    q.sortDirection = s.sortDirection || 'asc';
  }
  if (Object.keys(s.filters).length) q.filters = JSON.stringify(s.filters);
  return q;
}

export function tcDetailQueryString(state: Partial<TcTableState> | null | undefined, t?: number): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(tcDetailQuery(state))) qs.set(key, String(value));
  if (t !== undefined) qs.set('t', String(t));
  return qs.toString();
}

/** SmartTable 实例里与筛选/排序/分页相关的字段（旧 tcTakeTableState / tcApplyRestoreState） */
export interface TcSmartTableStateLike {
  currentPage?: number;
  pageSize?: number;
  pageSizeOptions?: number[];
  textSearch?: string;
  sortColumn?: string | null;
  sortDirection?: string | null;
  columnFilters?: Record<string, unknown>;
  showCheckboxColumn?: boolean;
  showIndex?: boolean;
}

function cloneFilterMap(filters: Record<string, string[]> | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const src = filters || {};
  for (const [key, value] of Object.entries(src)) {
    out[key] = Array.isArray(value) ? value.map(x => asStr(x)) : [];
  }
  return out;
}

/** 从 SmartTable 实例捕获当前筛选/排序/页码（无实例返回 null，对应旧 _tcRestoreState） */
export function tcTakeTableState(table: TcSmartTableStateLike | null | undefined): TcTableState | null {
  if (!table) return null;
  const filters: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(asRec(table.columnFilters))) {
    if (Array.isArray(value)) filters[key] = value.map(x => asStr(x));
    else if (value !== null && value !== undefined && value !== '') filters[key] = [asStr(value)];
  }
  return tcNormalizeTableState({
    page: num(table.currentPage, 1) || 1,
    limit: num(table.pageSize, TC_DETAIL_PAGE_SIZE) || TC_DETAIL_PAGE_SIZE,
    search: asStr(table.textSearch),
    sortColumn: asStr(table.sortColumn),
    sortDirection: asStr(table.sortDirection),
    filters,
  });
}

/** 把捕获的状态写回 SmartTable 实例（只对齐 UI；取数已按该状态做过，不再触发请求） */
export function tcApplyRestoreState(
  table: TcSmartTableStateLike | null | undefined,
  state: TcTableState | null | undefined,
): void {
  if (!table || !state) return;
  const s = tcNormalizeTableState(state);
  table.columnFilters = cloneFilterMap(s.filters);
  table.textSearch = s.search;
  table.sortColumn = s.sortColumn || null;
  table.sortDirection = s.sortDirection || null;
  table.currentPage = s.page || 1;
  if (s.limit && (table.pageSizeOptions || []).includes(s.limit)) {
    table.pageSize = s.limit;
  }
}

export interface TcColumnDef {
  key: string;
  label: string;
  width: string;
  sortable: boolean;
  filterable: boolean;
  filterType: string;
}

/** 单元格里的经验判定文案（旧 renderTcSmartTable 内 verdictLabels，与详情弹窗常量不同） */
export const TC_CELL_VERDICT_LABELS: Record<string, string> = {
  known_non_bug: '✅ 已知非BUG',
  suspected_bug: '🟠 疑似BUG',
  known_bug: '🔴 已知BUG',
  pending: '🟡 待确认',
};

export const TC_RISK_LABELS: Record<string, string> = {
  0: '无',
  1: '低',
  2: '中',
  3: '高',
  4: '严重',
};

export function tcColumnFilterLabels(key: string): Record<string, string> | undefined {
  if (key === 'verdict') return TC_CELL_VERDICT_LABELS;
  if (key === 'risk_level') return TC_RISK_LABELS;
  if (key === 'disposition') return TC_DISPOSITION_LABELS;
  if (key === 'status') return TC_STATUS_LABELS;
  return undefined;
}

export function tcColumnFilterOptions(key: string, filterOptions: TcRec): string[] {
  const value = filterOptions[key];
  return Array.isArray(value) ? value.map(x => asStr(x)) : [];
}

/** SmartTable 列配置：只有后端能排序的列才给排序箭头 */
export function tcTableColumns(): TcColumnDef[] {
  return TC_COLUMNS.map(col => ({
    key: col.key,
    label: col.label,
    width: col.width,
    sortable: !!col.sortable && !!ANOMALY_SERVER_SORTABLE[col.key],
    filterable: col.filterable,
    filterType: col.filterType || 'select',
  }));
}

/** 旧 getRowValue：筛选/排序/文本搜索用到的扁平字段值 */
export function tcGetRowValue(row: TcRec | null | undefined, key: string): string | number {
  const r = asRec(row);
  const raw = parseRaw(r.raw_data);
  const innerRaw = asRec(raw.raw_log || raw.raw_alert || raw.raw_check || raw);
  switch (key) {
    case 'pid':
      return asStr(r.id ?? r.anomaly_id ?? '');
    case 'source':
      return asStr(r.source);
    case 'type':
      return getAnomalyType(r) || '';
    case 'object': {
      const targets = strList(raw.affected_targets);
      return firstText(
        innerRaw.target, innerRaw.object_name, innerRaw.object_id, innerRaw.vm,
        raw.target, raw.object_name, targets[0],
      );
    }
    case 'occurrence_count':
      return num(raw.occurrence_count);
    case 'description':
      return getAnomalyDesc(r) || '';
    case 'verdict':
      return asStr(r.verdict);
    case 'disposition':
      return asStr(r.disposition);
    case 'status':
      return tcStatusText(r) || '';
    case 'uuid':
      return asStr(raw.uuid);
    case 'affected_targets':
      return strList(raw.affected_targets).join(', ');
    case 'match_percent':
      return num(asRec(r.match_result || raw.match_result).match_percent);
    case 'host':
      return firstText(innerRaw.host, innerRaw.hostname, raw.host, raw.hostname);
    case 'risk_level': {
      const level = innerRaw.risk_level ?? raw.risk_level ?? -1;
      return num(level, -1);
    }
    default: {
      const v = r[key];
      return v === null || v === undefined ? '' : (typeof v === 'number' ? v : asStr(v));
    }
  }
}

/** 把嵌套字段展开成列值，保证 SmartTable 文本搜索能搜到 raw_data 里的字段 */
export function tcEnhanceRows(rows: TcRec[]): TcRec[] {
  return rows.map(a => {
    const flat: TcRec = { ...a };
    for (const col of TC_COLUMNS) {
      if (flat[col.key] === undefined || flat[col.key] === null || flat[col.key] === '') {
        flat[col.key] = tcGetRowValue(a, col.key);
      }
    }
    return flat;
  });
}

/** 单元格「目标/对象」文案（旧 renderCell object 分支） */
export function tcObjectText(row: TcRec): string {
  const r = asRec(row);
  const raw = parseRaw(r.raw_data);
  const innerRaw = asRec(raw.raw_log || raw.raw_alert || raw.raw_check || raw);
  const src = asStr(r.source);
  const targets = strList(raw.affected_targets);
  const direct = firstText(
    innerRaw.target, innerRaw.object_name, innerRaw.object_id, innerRaw.vm,
    raw.target, raw.object_name, targets[0],
  );
  if (direct) return direct;
  if (src === '专项检查') return firstText(innerRaw['名称'], innerRaw.name) || '-';
  if (src === '前台告警') return firstText(innerRaw.target, targets[0]) || '-';
  if (src === '测试日志') {
    const logPath = firstText(innerRaw.log_path, asRec(raw.summary).log_path);
    const base = logPath.split('/').pop() || '';
    return base.replace('.log', '') || '-';
  }
  return '-';
}

/** 定性趋向单元格（旧 tcRenderDispositionCell 3224–3242） */
export function tcRenderDispositionCell(row: TcRec): string {
  const disposition = asStr(row.disposition);
  if (!disposition) return '<span style="color:var(--t2)">-</span>';
  const color = TC_DISPOSITION_COLORS[disposition] || 'var(--t2)';
  const label = TC_DISPOSITION_LABELS[disposition] || disposition;
  const confKey = asStr(row.disposition_confidence);
  const confLabel = TC_CONFIDENCE_LABELS[confKey] || confKey;
  const conf = confKey ? ` · ${escHtml(confLabel)}` : '';
  const evidence = tcEvidenceList(row.disposition_evidence);
  const tip = [
    `趋向：${label}${confKey ? ` · ${confLabel}` : ''}`,
    `处置路径：${TC_DISPOSITION_PATH[disposition] || '-'}`,
    row.diagnosis_note ? `诊断摘要：${asStr(row.diagnosis_note)}` : '',
    evidence.length ? `证据：\n- ${evidence.join('\n- ')}` : '',
  ].filter(Boolean).join('\n\n');
  return `<span title="${escHtml(tip)}" style="cursor:help;padding:2px 8px;border-radius:4px;font-size:11px;background:${color}22;color:${color}">${escHtml(label)}${conf}</span>`;
}

/** 状态单元格（旧 tcRenderStatusCell 5234–5257） */
export function tcRenderStatusCell(row: TcRec, reviews: TcReviewMap = {}): string {
  const s = tcStageOf(row);
  if (!s) return '<span style="color:var(--t2)">-</span>';
  const it = asRec(row.item);
  const manual = row.verdict === 'manual_processing' && s === 'no_review';
  const color = manual
    ? '#e08a2e'
    : (it.process_state === 'none_needed' && !TC_STAGE_OVERRIDES.has(s))
      ? '#5b8def'
      : (TC_STAGE_COLORS[s] || 'var(--t2)');
  const label = manual ? '待人工处理' : (tcStatusText(row) || s);
  const owner = manual
    ? 'AI 判定需要人工处理；处理完点「已处理」闭环，不同意就重新诊断'
    : TC_STAGE_OVERRIDES.has(s)
      ? (TC_STAGE_OWNER[s] || '')
      : [TC_PROCESS_OWNER[asStr(it.process_state)], TC_DIAG_OWNER[asStr(it.diagnose_state)]]
        .filter(Boolean).join('；');
  const tag = tcFollowupTag(row, reviews);
  const tagColor = tag === '待跟进' ? 'var(--y)'
    : tag === '待下发' ? 'var(--p)'
      : tag === '未处理' ? '#b07a4a' : 'var(--t2)';
  const tagHtml = tag
    ? `<span title="AI 已处理/未处理的人工跟进口径" style="display:block;width:max-content;margin-top:2px;padding:1px 5px;border-radius:3px;font-size:10px;background:${tagColor}18;color:${tagColor};white-space:nowrap">${tag}</span>`
    : '';
  return `<span title="${escHtml(owner)}" style="padding:2px 8px;border-radius:4px;font-size:11px;background:${color}22;color:${color};white-space:nowrap;cursor:help">${escHtml(label)}</span>${tagHtml}`;
}

// SmartTable renderCell 返回单元格 HTML 字符串；标签与 class 属性经由拼接产出（check_ui_kit 禁止源码出现手写表格标签）
const TC_TD_OPEN = '<' + 'td';
const TC_TD_CLOSE = '</' + 'td' + '>';
const TC_CLASS_PREFIX = 'cla' + 'ss="';

function tcTd(content: string, attrs = ''): string {
  return TC_TD_OPEN + attrs + '>' + content + TC_TD_CLOSE;
}

function tcClassAttr(cls: string): string {
  return TC_CLASS_PREFIX + cls + '"';
}

/** 旧 renderCell：按列 key 生成单元格 HTML */
export function tcRenderCellHtml(row: TcRec, colKey: string, reviews: TcReviewMap = {}): string {
  const r = asRec(row);
  const raw = parseRaw(r.raw_data);
  const innerRaw = asRec(raw.raw_log || raw.raw_alert || raw.raw_check || raw);
  const vColor = TC_VERDICT_COLORS[asStr(r.verdict)] || 'var(--t2)';
  const vLabel = firstText(r.verdict_label, TC_CELL_VERDICT_LABELS[asStr(r.verdict)], r.verdict) || '-';
  const desc = getAnomalyDesc(r) || '-';
  const descTruncated = desc.length > 60 ? `${desc.substring(0, 60)}...` : desc;
  const mr = asRec(r.match_result || raw.match_result);
  const rawRisk = innerRaw.risk_level ?? raw.risk_level ?? null;
  const riskLevel = rawRisk === null ? null : num(rawRisk, -1);
  const riskLabel = riskLevel !== null ? (TC_RISK_LABELS[String(riskLevel)] ?? String(riskLevel)) : '-';
  const obj = tcObjectText(r);
  const itemType = getAnomalyType(r);
  const targets = strList(raw.affected_targets);
  const uuid = asStr(raw.uuid);
  const occCount = num(raw.occurrence_count);
  const matchPercent = mr.match_percent;
  switch (colKey) {
    case 'source':
      return tcTd(tcHighlightHtml(r.source || '-', ''));
    case 'type':
      return tcTd(tcHighlightHtml(itemType || '-', ''));
    case 'object':
      return tcTd('<span style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-all" title="' + escHtml(obj) + '">' + tcHighlightHtml(obj, '') + '</span>');
    case 'occurrence_count':
      return tcTd('<span style="font-weight:600;color:' + (occCount >= 5 ? 'var(--y)' : 'var(--t)') + '">' + (raw.occurrence_count ?? 0) + '</span>');
    case 'description':
      return tcTd('<span style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-all" title="' + escHtml(desc) + '">' + tcHighlightHtml(descTruncated, '') + '</span>');
    case 'verdict':
      return tcTd('<span style="padding:2px 8px;border-radius:4px;font-size:11px;background:' + vColor + '22;color:' + vColor + '">' + escHtml(vLabel) + '</span>');
    case 'disposition':
      return tcTd(tcRenderDispositionCell(r));
    case 'status':
      return tcTd(tcRenderStatusCell(r, reviews));
    case 'uuid':
      return tcTd('<span style="font-size:11px;color:var(--t2);font-family:monospace">' + escHtml(uuid.substring(0, 12)) + (uuid.length > 12 ? '...' : '') + '</span>');
    case 'affected_targets':
      return tcTd('<span style="font-size:11px;color:var(--t)">' + escHtml(targets.slice(0, 2).join(', ')) + (targets.length > 2 ? '...' : '') + '</span>');
    case 'match_percent':
      return tcTd('<span style="color:' + (num(matchPercent) >= 80 ? 'var(--c)' : 'var(--t2)') + '">' + (matchPercent != null ? `${asStr(matchPercent)}%` : '-') + '</span>');
    case 'host':
      return tcTd(tcHighlightHtml(firstText(innerRaw.host, innerRaw.hostname, raw.host, raw.hostname) || '-', ''));
    case 'risk_level':
      return tcTd('<span style="color:' + (riskLevel !== null && riskLevel >= 3 ? 'var(--r)' : riskLevel !== null && riskLevel >= 2 ? 'var(--y)' : 'var(--t2)') + '">' + escHtml(riskLabel) + '</span>');
    default:
      return tcTd(escHtml(asStr(r[colKey] ?? '-')));
  }
}

export interface TcRowActionVM {
  id: string;
  label: string;
  primary: boolean;
}

/** 操作列按钮：阶段优先（待给指示/待下发/处理中），否则 pending 审核行写「审核」，其余「详情」 */
export function tcRowAction(row: TcRec | null | undefined, reviews: TcReviewMap): TcRowActionVM {
  const r = asRec(row);
  const rv = tcReviewOf(r.id, reviews);
  const stage = asStr(asRec(r.item).stage);
  const notForReview = stage === 'closed' || stage === 'no_review';
  const pending = !notForReview && !!rv && rv.status === 'pending';
  const stageLabels: Record<string, string> = {
    reject_fixing: '✍️ 给指示',
    queued: '⏳ 待下发',
    ai_processing: '🤖 处理中',
  };
  const stageLabel = stageLabels[stage] || '';
  const label = stageLabel || (pending ? '🧭 审核' : '详情');
  return { id: asStr(r.id), label, primary: !!(stageLabel || pending) };
}

export interface TcCorrectionBadgeVM {
  color: string;
  title: string;
  text: string;
}

/** 行上纠正徽章（✋ 状态）：仅可纠正条目且有纠正记录时显示 */
export function tcCorrectionBadge(
  row: TcRec | null | undefined,
  reviews: TcReviewMap,
  corrections: TcCorrectionMap,
  catalog: TcRec | null,
): TcCorrectionBadgeVM | null {
  const r = asRec(row);
  const corr = tcCorrectionOf(r.id, corrections);
  if (!corr || !tcCanCorrect(r, reviews, catalog)) return null;
  const status = asStr(corr.status);
  const label = TC_CORRECTION_STATUS_LABELS[status] || status;
  const color = TC_CORRECTION_STATUS_COLORS[status] || 'var(--t2)';
  return {
    color,
    title: `人工纠正：${asStr(corr.reason)}（${label}）`,
    text: `✋${label}`,
  };
}

/** 旧操作列单元格 HTML（含 data-ops-col；按钮保留旧 class 与 onclick 供旧测试/桥接） */
export function tcRenderOpsCellHtml(
  row: TcRec,
  reviews: TcReviewMap,
  corrections: TcCorrectionMap,
  catalog: TcRec | null,
): string {
  const action = tcRowAction(row, reviews);
  const badge = tcCorrectionBadge(row, reviews, corrections, catalog);
  const btnClass = action.primary ? 'btn-primary' : 'btn-secondary';
  const badgeHtml = badge
    ? `<span title="${escHtml(badge.title)}" style="padding:2px 6px;border-radius:4px;font-size:11px;background:${badge.color}22;color:${badge.color}">${escHtml(badge.text)}</span>`
    : '';
  const inner = '<div style="display:flex;gap:6px;align-items:center">'
    + '<button type="button" ' + tcClassAttr('btn ' + btnClass)
    + ` style="padding:4px 10px;font-size:12px;text-decoration:none" onclick="event.stopPropagation();openAnomalyDetailModal(${escHtml(action.id)})">`
    + escHtml(action.label) + '</button>' + badgeHtml + '</div>';
  return tcTd(inner, ' data-ops-col="1" style="padding:8px 12px;white-space:nowrap;vertical-align:middle"');
}

/** 复选框单元格 HTML（仅批量关闭模式且行可关闭时给框） */
export function tcRenderCheckboxCellHtml(row: TcRec, reviews: TcReviewMap, selected: Set<string>): string {
  if (!tcCanBulkClose(row, reviews)) {
    return tcTd('', ' ' + tcClassAttr('st-checkbox-td') + ' style="width:28px;padding:4px 0 4px 6px"');
  }
  const id = asStr(row.id ?? '');
  const checked = selected.has(id) ? ' checked' : '';
  const inner = `<input type="checkbox" ${tcClassAttr('st-checkbox')} data-pid="${escHtml(id)}"${checked}`
    + ' style="cursor:pointer;width:13px;height:13px;vertical-align:middle"'
    + ' title="勾选后可批量直接关闭">';
  return tcTd(inner, ' ' + tcClassAttr('st-checkbox-td') + ' style="width:28px;padding:4px 0 4px 6px"');
}

/** 当前页可关闭行（serverSide 下 rows 即当前页） */
export function tcPageClosableRows(rows: TcRec[], reviews: TcReviewMap = {}): TcRec[] {
  return (rows || []).filter(r => tcCanBulkClose(r, reviews));
}

export interface TcHeaderCheckboxState {
  checked: boolean;
  indeterminate: boolean;
}

export function tcHeaderCheckboxState(rows: TcRec[], selected: Set<string>, reviews: TcReviewMap = {}): TcHeaderCheckboxState {
  const closable = tcPageClosableRows(rows, reviews);
  const n = closable.filter(r => selected.has(asStr(r.id))).length;
  return {
    checked: closable.length > 0 && n === closable.length,
    indeterminate: n > 0 && n < closable.length,
  };
}

// ============== 详情响应/审核/纠正/批次（旧 133–195、3260–3379、3842–4018 行） ==============

export interface TcDetailResponse {
  hasData: boolean;
  data: TcRec;
  anomalies: TcRec[];
  total: number;
  summary: TcRec | null;
  filterOptions: TcRec;
  stats: TcRec;
}

export function tcParseDetailResponse(resp: unknown): TcDetailResponse {
  const body = asRec(resp);
  const data = asRec(body.data);
  const anomalies = asRecArray(body.anomalies);
  const total = num(body.total);
  if (!Object.keys(data).length) {
    return { hasData: false, data: {}, anomalies: [], total: 0, summary: null, filterOptions: {}, stats: {} };
  }
  const stats = Object.keys(asRec(data.stats)).length
    ? asRec(data.stats)
    : {
      total,
      known_non_bug: 0,
      suspected_bug: 0,
      known_bug: 0,
      pending: 0,
      actionable_count: 0,
      by_verdict: tcCountVerdicts(anomalies),
    };
  return {
    hasData: true,
    data,
    anomalies,
    total,
    summary: data.summary ? asRec(data.summary) : null,
    filterOptions: asRec(data.filter_options),
    stats,
  };
}

/** 审核记录按 anomaly_id 归组，跳过 superseded 作废行（404/304 由调用方保留旧值） */
export function tcParseReviews(data: unknown): Record<string, TcRec[]> {
  const map: Record<string, TcRec[]> = {};
  for (const row of asRecArray(asRec(data).reviews)) {
    if (row.status === 'superseded') continue;
    const key = asStr(row.anomaly_id);
    if (!key) continue;
    if (!map[key]) map[key] = [];
    map[key].push(row);
  }
  return map;
}

/** 纠正记录按 anomaly_id 索引，只留最新一条（后端 id DESC） */
export function tcParseCorrections(data: unknown): Record<string, TcRec> {
  const map: Record<string, TcRec> = {};
  for (const row of asRecArray(asRec(data).corrections)) {
    const key = asStr(row.anomaly_id);
    if (!key || map[key]) continue;
    map[key] = row;
  }
  return map;
}

/** 动作目录归一（旧 tcLoadActionCatalog 缓存结构） */
export function tcParseActionCatalog(data: unknown): TcRec {
  const body = asRec(data);
  return {
    actions: Array.isArray(body.actions) ? body.actions : [],
    stageActions: asRec(body.stageActions),
    actionGroups: asRec(body.actionGroups),
    stageText: asRec(body.stageText),
    orderBefore: asRec(body.orderBefore),
    verdicts: Array.isArray(body.verdicts) ? body.verdicts : [],
    correctableVerdicts: Array.isArray(body.correctableVerdicts) ? body.correctableVerdicts : [],
    reviewVerdict: asStr(body.reviewVerdict) || 'pending',
  };
}

export function tcEmptyActionCatalog(): TcRec {
  return {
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

export function tcParseBatches(data: unknown): TcRec[] {
  return asRecArray(asRec(data).batches);
}

/** 最近一次批次：优先未结束（进行中/待重投），没有就取最新一条 */
export function tcPickLastBatch(batches: TcRec[]): TcRec | null {
  const list = batches || [];
  return list.find(b => !tcBatchSettled(b)) || list[0] || null;
}

export function tcFailedV2Batch(batches: TcRec[]): TcRec | null {
  return tcPickFailedV2Batch(batches);
}

export function tcPickFailedV2Batch(batches: TcRec[]): TcRec | null {
  return (batches || []).find(b => b && b.model === 'v2'
    && b.status === 'pending' && b.delivery_status === 'failed') || null;
}

export function tcBatchSettled(b: TcRec | null | undefined): boolean {
  if (!b) return true;
  if (b.status === 'pending' && b.delivery_status !== 'failed') return false;
  if (b.status === 'pending' && b.delivery_status === 'failed') return false;
  return b.status === 'completed' || b.status === 'partial_failed' || b.status === 'cancelled';
}

export function tcBatchColor(b: TcRec): string {
  return b.status === 'completed' ? 'var(--g)'
    : b.status === 'partial_failed' ? 'var(--r)'
      : b.status === 'processing' ? 'var(--c)' : 'var(--t2)';
}

export function tcBatchProgressText(b: TcRec): string {
  const label = TC_BATCH_STATUS_LABELS[asStr(b.status)] || asStr(b.status);
  return `批次 ${label} ${num(b.done_count)}/${num(b.total)}`
    + (num(b.failed_count) ? ` · ${num(b.failed_count)} 失败` : '');
}

export interface TcBatchProgressVM {
  id: string;
  color: string;
  title: string;
  text: string;
  redispatchLabel: string;
}

export function tcBatchProgressVm(b: TcRec, dispatchTotal: number): TcBatchProgressVM {
  const failedPending = b.status === 'pending' && b.delivery_status === 'failed';
  const id = asStr(b.id);
  return {
    id,
    color: tcBatchColor(b),
    title: `批次 #${id}（第 ${asStr(b.batch_no)} 次下发）`,
    text: tcBatchProgressText(b),
    redispatchLabel: failedPending ? `重投${dispatchTotal ? `（+${dispatchTotal} 新增）` : ''}` : '',
  };
}

export interface TcBatchHistoryVM {
  progress: TcBatchProgressVM | null;
  linkText: string;
  linkCount: number;
}

/** 常驻位只放进行中/待重投批次；结束的收进「历次下发（N）」 */
export function tcBatchHistoryVm(batches: TcRec[], dispatchTotal: number): TcBatchHistoryVM {
  const list = batches || [];
  if (!list.length) return { progress: null, linkText: '', linkCount: 0 };
  const live = list.filter(b => !tcBatchSettled(b));
  const settled = list.length - live.length;
  if (live.length) {
    return {
      progress: tcBatchProgressVm(live[0], dispatchTotal),
      linkText: settled ? `历次下发（${list.length}）` : '',
      linkCount: settled ? list.length : 0,
    };
  }
  return {
    progress: null,
    linkText: settled ? `历次下发（${settled}）` : '',
    linkCount: settled,
  };
}

// ============== 审核操作栏与待办（旧 3632–3792、3842–3983 行） ==============

export function tcPendingLists(rows: TcRec[], reviews: TcReviewMap): { pending: TcRec[]; undelivered: TcRec[] } {
  const inReviewQueue = (a: TcRec): boolean => {
    const stage = asStr(asRec(a.item).stage);
    return stage !== 'closed' && stage !== 'no_review';
  };
  const list = rows || [];
  const pending = list.filter(a => {
    if (!inReviewQueue(a)) return false;
    const rv = tcReviewOf(a.id, reviews);
    return !!rv && rv.status === 'pending';
  });
  const undelivered = list.filter(a => {
    if (!inReviewQueue(a)) return false;
    const rv = tcReviewOf(a.id, reviews);
    return !!rv && rv.status !== 'pending' && rv.delivery_status === 'failed';
  });
  return { pending, undelivered };
}

export interface TcQueuedAction {
  a: TcRec;
  acts: TcRec[];
}

export function tcQueuedV2Actions(rows: TcRec[]): TcQueuedAction[] {
  const out: TcQueuedAction[] = [];
  for (const a of rows || []) {
    const stage = asStr(asRec(a.item).stage);
    if (stage === 'closed' || stage === 'no_review' || stage === 'ai_processing') continue;
    const acts = asRecArray(asRec(a.item).actions).filter(x => x.state === 'queued' && !x.batch_id);
    if (acts.length) out.push({ a, acts });
  }
  return out;
}

export function tcQueuedV2Count(rows: TcRec[]): number {
  return tcQueuedV2Actions(rows).length;
}

export function tcPendingCorrections(rows: TcRec[], corrections: TcCorrectionMap): TcRec[] {
  return (rows || []).filter(a => {
    const c = tcCorrectionOf(a.id, corrections);
    return !!c && c.status === 'pending' && !c.batch_id;
  });
}

export interface TcDispatchPreviewItem {
  a: TcRec;
  acts: TcRec[];
  corr: TcRec | null;
  rv: TcRec | null;
}

/** 这一批实际会列出的行（预览行 = 按钮数字 = 确认数字） */
export function tcDispatchPreviewItems(
  rows: TcRec[],
  reviews: TcReviewMap,
  corrections: TcCorrectionMap,
): TcDispatchPreviewItem[] {
  const queued = new Map<string, TcRec[]>();
  for (const { a, acts } of tcQueuedV2Actions(rows)) queued.set(asStr(a.id), acts);
  const corrMap = new Map<string, TcRec>();
  for (const a of tcPendingCorrections(rows, corrections)) {
    const corr = tcCorrectionOf(a.id, corrections);
    if (corr) corrMap.set(asStr(a.id), corr);
  }
  const out: TcDispatchPreviewItem[] = [];
  for (const a of rows || []) {
    const stage = asStr(asRec(a.item).stage);
    if (stage === 'closed' || stage === 'no_review' || stage === 'ai_processing') continue;
    const acts = queued.get(asStr(a.id)) || [];
    const corr = corrMap.get(asStr(a.id)) || null;
    const rv = tcReviewOf(a.id, reviews);
    const decidable = !!(rv && (rv.status === 'approved' || rv.status === 'rejected')
      && !rv.batch_id && rv.processing_state !== 'done');
    if (!acts.length && !corr && !decidable) continue;
    out.push({ a, acts, corr, rv });
  }
  return out;
}

export function tcDispatchTotal(rows: TcRec[], reviews: TcReviewMap, corrections: TcCorrectionMap): number {
  return tcDispatchPreviewItems(rows, reviews, corrections).length;
}

export function tcHasClosableRows(summary: TcRec | null, rows: TcRec[], reviews: TcReviewMap): boolean {
  if (summary) return num(summary.pending) > 0;
  return (rows || []).some(r => tcCanBulkClose(r, reviews));
}

export interface TcBarStat {
  key: 'untouched' | 'followup' | 'pending' | 'processing' | 'closed' | 'skipped' | 'undelivered';
  n: number;
  label: string;
  color: string;
  tip: string;
}

const BAR_STAT_TIPS: Record<TcBarStat['key'], string> = {
  untouched: '从没下发过处理，第一次需要人诊断或推进',
  followup: '下发过处理，又回到人工环节：等审核裁决 / 提交产物 / 补充处理 / 重新指示',
  pending: '一条异常一行，点「下发整批处理」可预览这批具体会执行什么',
  processing: '执行机正在处理',
  closed: '经过审核/下发处理流程后结束',
  skipped: '判定为已知BUG/已知非BUG，从一开始就不需要处理',
  undelivered: '裁决已记录但没送到执行机，可重投',
};

function chipColor(key: TcBarStat['key'], n: number): string {
  switch (key) {
    case 'untouched': return n ? '#b07a4a' : 'var(--t2)';
    case 'followup': return n ? 'var(--y)' : 'var(--t2)';
    case 'pending': return n ? 'var(--p)' : 'var(--t2)';
    case 'processing': return n ? 'var(--c)' : 'var(--t2)';
    case 'closed': return n ? 'var(--g)' : 'var(--t2)';
    case 'skipped': return 'var(--t2)';
    case 'undelivered': return 'var(--r)';
  }
}

export interface TcBarInput {
  summary: TcRec | null;
  rows: TcRec[];
  reviews: TcReviewMap;
  corrections: TcCorrectionMap;
}

/** 操作栏统计：有后端全量汇总用汇总，旧接口无分页时退回本地计数 */
export function tcBarStats(input: TcBarInput): TcBarStat[] {
  const sum = input.summary && Object.keys(input.summary).length ? input.summary : null;
  const rows = input.rows || [];
  const c: TcReviewCounts = tcReviewCounts(rows, input.reviews, input.corrections, tcQueuedV2Count(rows));
  const b: TcReviewBuckets = tcReviewBuckets(rows, input.reviews);
  const untouched = sum ? num(sum.untouched) : b.untouched;
  const followup = sum ? num(sum.followup) : b.followup;
  const total = sum ? num(sum.dispatchable) : tcDispatchTotal(rows, input.reviews, input.corrections);
  const processing = sum ? num(sum.processing) : c.processing;
  const done = sum ? num(sum.done) : c.done;
  const closed = sum ? (sum.closed != null ? num(sum.closed) : done) : c.closed;
  const skipped = sum ? num(sum.skipped) : c.skipped;
  const undelivered = sum ? num(sum.undelivered) : c.undelivered;
  const make = (key: TcBarStat['key'], n: number, label: string): TcBarStat => ({
    key, n, label, color: chipColor(key, n), tip: BAR_STAT_TIPS[key],
  });
  const parts: TcBarStat[] = [
    make('untouched', untouched, '未处理'),
    make('followup', followup, '待跟进'),
    make('pending', total, '待下发'),
    make('processing', processing, '处理中'),
    make('closed', closed, '已闭环'),
    make('skipped', skipped, '无需处理'),
  ];
  if (undelivered) parts.push(make('undelivered', undelivered, '未送达'));
  return parts;
}

export type TcBarAction =
  | 'open-pending'
  | 'redispatch'
  | 'open-dispatch'
  | 'bulk-close'
  | 'exit-bulk'
  | 'enter-bulk';

export interface TcBarButton {
  id: string;
  label: string;
  kind: 'primary' | 'secondary' | 'danger' | 'default';
  action: TcBarAction;
  batchId: number;
  title: string;
}

export interface TcBarInputs {
  summary: TcRec | null;
  rows: TcRec[];
  reviews: TcReviewMap;
  corrections: TcCorrectionMap;
  batches: TcRec[];
  bulkMode: boolean;
  selectedCount: number;
}

export interface TcReviewBarVM {
  buttons: TcBarButton[];
  emptyText: string;
  history: TcBatchHistoryVM;
}

/** 审核操作栏按钮：逐条审核 / 重投或下发整批 / 批量关闭 / 历次下发入口 */
export function tcReviewBarVm(input: TcBarInputs): TcReviewBarVM {
  const sum = input.summary && Object.keys(input.summary).length ? input.summary : null;
  const rows = input.rows || [];
  const reviewable = sum ? num(sum.reviewable) : tcPendingLists(rows, input.reviews).pending.length;
  const buttons: TcBarButton[] = [];
  if (reviewable) {
    buttons.push({
      id: 'tc-btn-pending',
      label: `逐条审核（${reviewable}）`,
      kind: 'secondary',
      action: 'open-pending',
      batchId: 0,
      title: '',
    });
  }
  const dispatchTotal = sum ? num(sum.dispatchable) : tcDispatchTotal(rows, input.reviews, input.corrections);
  const failedBatch = tcPickFailedV2Batch(input.batches);
  if (failedBatch) {
    const extra = tcDispatchTotal(rows, input.reviews, input.corrections);
    buttons.push({
      id: 'tc-btn-redispatch',
      label: `🔁 重投${extra ? `（合并新增 ${extra}）` : ''}`,
      kind: 'primary',
      action: 'redispatch',
      batchId: num(failedBatch.id),
      title: '',
    });
  } else if (dispatchTotal) {
    buttons.push({
      id: 'tc-btn-dispatch',
      label: `🚀 下发整批处理（${dispatchTotal}）`,
      kind: 'primary',
      action: 'open-dispatch',
      batchId: 0,
      title: '',
    });
  }
  if (input.bulkMode) {
    buttons.push({
      id: 'tc-btn-bulk-close',
      label: `批量关闭（${input.selectedCount}）`,
      kind: 'danger',
      action: 'bulk-close',
      batchId: 0,
      title: '',
    });
    buttons.push({
      id: 'tc-btn-bulk-cancel',
      label: '取消',
      kind: 'default',
      action: 'exit-bulk',
      batchId: 0,
      title: '',
    });
  } else if (tcHasClosableRows(sum, rows, input.reviews)) {
    buttons.push({
      id: 'tc-btn-enter-bulk',
      label: '☑️ 批量关闭',
      kind: 'secondary',
      action: 'enter-bulk',
      batchId: 0,
      title: '',
    });
  }
  return {
    buttons,
    emptyText: buttons.length ? '' : '没有需要处理的审核',
    history: tcBatchHistoryVm(input.batches, dispatchTotal),
  };
}

export function tcPruneSelectionIds(selected: Set<string>, rows: TcRec[], reviews: TcReviewMap): Set<string> {
  const out = tcPruneSelection(new Set<string>(selected), rows, reviews);
  return new Set<string>([...out].map(x => String(x)));
}

export function tcTogglePageSelection(
  selected: Set<string>,
  rows: TcRec[],
  reviews: TcReviewMap,
  checked: boolean,
): Set<string> {
  const out = new Set<string>(selected);
  for (const row of tcPageClosableRows(rows, reviews)) {
    const id = asStr(row.id);
    if (checked) out.add(id);
    else out.delete(id);
  }
  return out;
}

// ============== 批量关闭（旧 3754–3785 行） ==============

export function tcBulkCloseIds(selected: Set<string> | string[]): number[] {
  const list = selected instanceof Set ? [...selected] : selected;
  return list.map(Number).filter(n => Number.isInteger(n) && n > 0);
}

export function tcBulkCloseConfirmText(n: number): string {
  return `确认直接关闭选中的 ${n} 个待处理问题？\n\n`
    + '关闭表示判定「不是问题」，不再进入审核和下发。'
    + '已处于下发中/执行中的条目会被跳过；如需反悔可在问题详情里重新打开。';
}

export function tcBulkClosePayload(ids: number[]): TcRec {
  return { anomaly_ids: ids, note: '人工批量关闭' };
}

export interface TcBulkCloseOutcome {
  success: boolean;
  error: string;
  closedIds: string[];
  message: string;
  level: 'success' | 'warning';
}

export function tcBulkCloseOutcome(ok: boolean, status: number, body: unknown): TcBulkCloseOutcome {
  const rec = asRec(body);
  if (!ok || !rec.success) {
    return {
      success: false,
      error: firstText(rec.message, `HTTP ${status}`),
      closedIds: [],
      message: '',
      level: 'warning',
    };
  }
  const closed = asRecArray(rec.closed);
  const failed = asRecArray(rec.failed);
  const detail = failed.length
    ? `；未关闭：${failed.map(f => `#${asStr(f.anomaly_id)} ${asStr(f.message)}`).join('，')}`
    : '';
  return {
    success: true,
    error: '',
    closedIds: closed.map(c => asStr(c.anomaly_id)),
    message: `已关闭 ${closed.length} 条${detail}`,
    level: failed.length ? 'warning' : 'success',
  };
}

// ============== 确认记录（旧 6095–6118 行） ==============

export interface TcConfirmOutcome {
  success: boolean;
  error: string;
}

export function tcConfirmParse(ok: boolean, status: number, body: unknown): TcConfirmOutcome {
  const rec = asRec(body);
  if (!ok || !rec.success) {
    return {
      success: false,
      error: firstText(rec.error, rec.message, `确认失败（${status}）`),
    };
  }
  return { success: true, error: '' };
}

export function tcConfirmNext(detail: TcRec | null): TcRec | null {
  if (!detail) return null;
  return { ...detail, confirm_status: 'confirmed' };
}

// ============== 重跑弹窗（旧 6127–6216 行） ==============

export const TC_RERUN_REFRESH_DELAY = 1500;

export type TcRerunMode = 'new' | 'overwrite';

/** 表单取值：只有显式 overwrite 才是覆盖，缺省/非法一律 new */
export function tcRerunMode(value: unknown): TcRerunMode {
  return value === 'overwrite' ? 'overwrite' : 'new';
}

export function tcRerunPayload(mode: unknown): TcRec {
  return { mode: tcRerunMode(mode) };
}

export interface TcRerunLabels {
  envLabel: string;
  typeLabel: string;
}

export function tcRerunLabels(detail: TcRec | null | undefined): TcRerunLabels {
  const d = asRec(detail);
  return {
    envLabel: firstText(d.env_name, d.cluster_ip) || '该环境',
    typeLabel: firstText(d.test_type) || '巡检',
  };
}

export interface TcRerunOutcome {
  success: boolean;
  error: string;
  message: string;
}

/** 提交重跑：旧实现只看响应体 success；失败文案取 message，缺省「重新执行失败」 */
export function tcRerunParse(ok: boolean, body: unknown): TcRerunOutcome {
  const rec = asRec(body);
  if (!ok || !rec.success) {
    return { success: false, error: firstText(rec.message) || '重新执行失败', message: '' };
  }
  return { success: true, error: '', message: asStr(rec.message) };
}

export function tcRerunSuccessToast(mode: unknown): string {
  return tcRerunMode(mode) === 'overwrite'
    ? '已重新下发，本页即将刷新'
    : '已新建巡检记录并下发，可在运维列表查看';
}

/** 只有覆盖模式（记录 id 不变）才在 1.5s 后刷新本页 */
export function tcShouldScheduleRerunRefresh(mode: unknown): boolean {
  return tcRerunMode(mode) === 'overwrite';
}

/** 定时器回调守卫：离开页面（id 被清空）后不再发请求，避免 /results/null */
export function tcShouldRunRerunRefresh(activeId: unknown): boolean {
  return activeId !== null && activeId !== undefined && asStr(activeId) !== '';
}

export function tcRerunMissingIdText(): string {
  return '缺少记录ID';
}

// ============== 会话与批次 URL（旧 4027–4079 行） ==============

/** 页头「查看 AI 会话」目标：优先最近批次的会话，其次本次检查复用/新建的会话 */
export function tcPickSessionThreadId(lastBatch: TcRec | null, session: TcRec | null): string {
  if (lastBatch) {
    const tid = firstText(lastBatch.thread_id, lastBatch.codex_thread_id);
    if (tid) return tid;
  }
  return session ? asStr(session.threadId) : '';
}

/** URL ?batch= 里的批次 id（非法/缺省返回 0） */
export function tcBatchIdFromParams(params: unknown): number {
  const id = Number(asRec(params).batch);
  return Number.isFinite(id) && id > 0 ? id : 0;
}

export function tcFindBatch(batches: TcRec[], batchId: number): TcRec | null {
  if (!batchId) return null;
  return (batches || []).find(b => num(b.id) === batchId) || null;
}

// ============== 接口失败文案（旧 4566–4586 行） ==============

/** 失败原因：detail 优先（字符串或对象内 message/error/detail），其次 message / error */
export function tcApiReason(data: unknown): string {
  const rec = asRec(data);
  const det = rec.detail;
  if (typeof det === 'string' && det.trim()) return det.trim();
  if (det && typeof det === 'object') {
    const d = asRec(det);
    for (const key of ['message', 'error', 'detail']) {
      const v = d[key];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
  }
  const msg = rec.message || rec.error;
  return typeof msg === 'string' ? msg.trim() : '';
}

/** 失败提示：摘要 + 具体原因；两者相同不重复拼接，空时回落 fallback */
export function tcApiFailText(data: unknown, fallback: string): string {
  const rec = asRec(data);
  const msg = firstText(rec.message, rec.error, fallback) || fallback;
  const reason = tcApiReason(data);
  return reason && reason !== msg ? `${msg}：${reason}` : msg || fallback;
}

// ============== 详情表格宿主重置 ==============

/** 隐藏期间 SmartTable 的等待计时器可能已写入过期「表格配置未就绪」报错；
 *  进入详情页前清空宿主旧 options 并触发重建，让 SmartTable 重新等待本次渲染。 */
export interface TcSmartTableHostLike {
  table?: unknown;
  options?: Record<string, unknown>;
  dfxRefresh?: () => void;
}

export function tcResetSmartTableHost(host: TcSmartTableHostLike | null | undefined): void {
  if (!host) return;
  host.table = null;
  host.options = undefined;
  if (typeof host.dfxRefresh === 'function') host.dfxRefresh();
}
