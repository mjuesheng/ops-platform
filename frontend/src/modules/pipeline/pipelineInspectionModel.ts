/**
 * 流水线巡检页模型（迁移自旧 Web_UI/pages/pipeline-inspection.js 的纯逻辑）。
 * 不依赖 Vue/DOM，便于单测；组件只做编排与渲染。
 */

export type PipelineInspectionRow = Record<string, unknown>;
export type InspectionTab = 'failures' | 'ai';

export type PipelineInspColumnKey =
  | 'pipeline_name'
  | 'case_name'
  | 'failure_reason'
  | 'failure_count'
  | 'last_occurrence'
  | 'test_result'
  | 'failure_type'
  | 'handle_result'
  | 'actions';

export interface PipelineInspColumnDef {
  key: PipelineInspColumnKey;
  label: string;
  width: number;
  sortable: boolean;
  filterKind: 'none' | 'select' | 'text';
}

/** 列定义与旧脚本 PIPELINE_INSP_COLUMNS 一致（key/label/width/sort/filter）。 */
export const PIPELINE_INSP_COLUMNS: readonly PipelineInspColumnDef[] = [
  { key: 'pipeline_name', label: '测试套名称', width: 150, sortable: true, filterKind: 'select' },
  { key: 'case_name', label: '用例名称', width: 150, sortable: true, filterKind: 'text' },
  { key: 'failure_reason', label: '失败原因', width: 200, sortable: true, filterKind: 'text' },
  { key: 'failure_count', label: '失败次数', width: 80, sortable: true, filterKind: 'none' },
  { key: 'last_occurrence', label: '构建创建时间', width: 150, sortable: true, filterKind: 'none' },
  { key: 'test_result', label: '测试结果', width: 100, sortable: true, filterKind: 'select' },
  { key: 'failure_type', label: '失败分类', width: 100, sortable: true, filterKind: 'select' },
  { key: 'handle_result', label: '处理结果', width: 120, sortable: true, filterKind: 'select' },
  { key: 'actions', label: '操作', width: 120, sortable: false, filterKind: 'none' },
];

export const PIPELINE_INSP_ALL_KEYS: string[] = PIPELINE_INSP_COLUMNS.map((c) => c.key);
export const PIPELINE_INSP_DEFAULT_COLUMNS: string[] = [...PIPELINE_INSP_ALL_KEYS];
export const PIPELINE_INSP_STORAGE_KEY = 'pipeline-insp-fail-cols';
export const PIPELINE_INSP_PAGE_SIZE = 50;

export const TEST_RESULT_OPTIONS = ['auto_failed', 'block', 'debug_successed'] as const;
export const TEST_RESULT_FILTER_LABELS: Record<string, string> = {
  auto_failed: '自动化失败',
  block: '阻塞',
  debug_successed: '调试成功',
};

export const TEST_RESULT_MAP: Record<string, { label: string; cls: string }> = {
  auto_failed: { label: '自动化失败', cls: 'status-running' },
  block: { label: '阻塞', cls: 'status-warning' },
  debug_successed: { label: '调试成功', cls: 'status-success' },
};

export const FAILURE_TYPE_MAP: Record<string, string> = {
  待确认: 'tag-pending',
  产品bug: 'tag-bug',
  产品变更: 'tag-bug',
  缺少环境: 'tag-env',
  基础设施: 'tag-env',
  测试设计: 'tag-auto',
  环境故障: 'tag-env',
  自动化问题: 'tag-auto',
};

export const HANDLE_RESULT_MAP: Record<string, { label: string; cls: string }> = {
  handling: { label: '处理中', cls: 'tag-other' },
  waiting_bug_to_fixed: { label: '等待bug解决', cls: 'tag-bug' },
  waiting_resource: { label: '等待资源', cls: 'tag-env' },
  waiting_others_to_fixed: { label: '等待他人解决', cls: 'tag-env' },
  rerun_for_local: { label: '本地重跑中', cls: 'tag-auto' },
  rerun_for_ci: { label: 'CI重跑中', cls: 'tag-auto' },
  unmodified_and_local_rerun_passed: { label: '未修改&本地重跑通过', cls: 'tag-auto' },
  unmodified_and_ci_rerun_passed: { label: '未修改&CI重跑通过', cls: 'tag-auto' },
  modified_and_local_rerun_passed: { label: '修改&本地重跑通过', cls: 'tag-auto' },
  modified_and_ci_rerun_passed: { label: '修改&CI重跑通过', cls: 'tag-auto' },
  manual_passed: { label: '人工执行通过', cls: 'tag-auto' },
  delete_case: { label: '删除用例', cls: 'tag-other' },
  waiting_modify: { label: '等待测试设计修改', cls: 'tag-env' },
  unhandle: { label: '未处理', cls: 'tag-pending' },
};

export const HANDLE_RESULT_CN_MAP: Record<string, string> = {
  待确认: 'tag-pending',
  处理中: 'tag-other',
  等待bug解决: 'tag-bug',
  等待资源: 'tag-env',
  等待他人解决: 'tag-env',
  本地重跑中: 'tag-auto',
  CI重跑中: 'tag-auto',
  人工执行通过: 'tag-auto',
};

export const AI_STEP_LABELS: Record<string, string> = {
  check_existing: '检查已有记录',
  crh_log: '获取 CRH 日志',
  git_fix: '查找修复 commit',
  llm: 'LLM 分析根因',
  db_write: '写入数据库',
};

export const AI_STATUS_ICONS: Record<string, string> = {
  start: '⏳',
  success: '✓',
  skipped: '↪',
  failed: '✗',
};

export interface InspectionInfoView {
  id: string;
  envText: string;
  typeText: string;
  timeText: string;
  rangeText: string;
}

function toText(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

/** 旧脚本 loadInfo 的字段格式（env_ip:port / env_type / start_time / 时间范围）。 */
export function buildInspectionInfoView(data: Record<string, unknown> | null | undefined): InspectionInfoView {
  const d = data || {};
  const start = d.start_time ? new Date(d.start_time as string).toLocaleString('zh-CN') : '-';
  const endRaw = d.inspect_end_date || d.end_time;
  const end = endRaw ? new Date(endRaw as string).toLocaleString('zh-CN') : '-';
  return {
    id: toText(d.id),
    envText: `${toText(d.env_ip)}:${toText(d.port || 443)}`,
    typeText: toText(d.env_type) || '-',
    timeText: start,
    rangeText: `${start} ~ ${end}`,
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 旧脚本 truncate：空返回 '-'，超长截断加 '...'。 */
export function truncateText(value: unknown, len: number): string {
  if (!value) return '-';
  const s = String(value);
  return s.length > len ? `${s.substring(0, len)}...` : s;
}

/** 表格时间格式化（YYYY-MM-DD HH:mm；无效/空返回 '-'）。 */
export function formatDateTime(value: unknown): string {
  if (!value) return '-';
  const d = new Date(value as string);
  if (Number.isNaN(d.getTime())) return '-';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** AI 卡片时间格式化：无效值原样返回字符串（与旧脚本 fmtTime 一致）。 */
export function formatAiTime(value: unknown): string {
  if (!value) return '-';
  const d = new Date(value as string);
  if (Number.isNaN(d.getTime())) return String(value);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function failureTypeTag(type: unknown): { label: string; cls: string } {
  const key = typeof type === 'string' ? type : '';
  return { label: key || '待确认', cls: FAILURE_TYPE_MAP[key] || 'tag-other' };
}

export function testResultBadge(value: unknown): { label: string; cls: string } {
  const key = typeof value === 'string' ? value : '';
  return TEST_RESULT_MAP[key] || TEST_RESULT_MAP.auto_failed;
}

export function handleResultTag(value: unknown): { label: string; cls: string } {
  const key = value === null || value === undefined ? '' : String(value);
  const mapped = HANDLE_RESULT_MAP[key];
  if (mapped) return mapped;
  return { label: key || '待确认', cls: HANDLE_RESULT_CN_MAP[key] || 'tag-pending' };
}

export function isFailureRecordClassifiable(row: PipelineInspectionRow | null | undefined): boolean {
  if (!row) return false;
  const id = row.id;
  return Boolean(id) && !String(id).startsWith('tmp-');
}

export function rowCaseName(row: PipelineInspectionRow): string {
  return String(row.real_case_name || row.case_name || '-');
}

/** 详情跳转参数（与旧 showPipelineInspDetail 一致）。 */
export function buildDetailNavParams(row: PipelineInspectionRow): {
  ok: boolean;
  error?: string;
  params?: Record<string, string>;
} {
  if (!row) return { ok: false, error: '未找到对应的失败记录' };
  const pipelineId = row.pipeline_id;
  if (!pipelineId) return { ok: false, error: '该失败记录缺少流水线ID，无法跳转' };
  const fullCaseName = row.real_case_name || row.case_name || '';
  const caseName = String(fullCaseName).split(' (')[0].trim();
  const reasonFilter = row.failure_reason || row.group_signature || '';
  return {
    ok: true,
    params: {
      pipeline_id: String(pipelineId),
      case_filter: caseName,
      reason_filter: String(reasonFilter),
      from_failure: '1',
    },
  };
}

export interface ColumnFilterState {
  [key: string]: string[] | string | undefined;
}

export function isActiveColumnFilter(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.length > 0;
  return false;
}

/** 旧 SmartTable.getFilteredData 的等价筛选与排序（搜索 + 列筛选 + 排序）。 */
export function filterInspectionRows(
  rows: PipelineInspectionRow[],
  textSearch: string,
  filters: ColumnFilterState,
  sortColumn: string | null,
  sortDirection: 'asc' | 'desc' | null,
): PipelineInspectionRow[] {
  const kw = String(textSearch || '').toLowerCase().trim();
  const columns: PipelineInspColumnDef[] = PIPELINE_INSP_COLUMNS.slice();

  const filtered = rows.filter((row) => {
    if (kw) {
      const raw = columns
        .map((c) => String(row[c.key] ?? ''))
        .join(' ')
        .toLowerCase();
      if (raw.indexOf(kw) === -1) return false;
    }
    for (const col of columns) {
      if (col.filterKind === 'none') continue;
      const fv = filters[col.key];
      if (!fv) continue;
      const val = row[col.key] ?? '';
      if (col.filterKind === 'text') {
        if (String(val).toLowerCase().indexOf(String(fv).toLowerCase()) === -1) return false;
      } else {
        if (!Array.isArray(fv) || fv.length === 0) continue;
        const own = Array.isArray(val) ? val.map(String) : [String(val)];
        if (!own.some((v) => fv.indexOf(v) !== -1)) return false;
      }
    }
    return true;
  });

  if (sortColumn && sortDirection) {
    filtered.sort((a, b) => {
      const aVal = a[sortColumn] ?? '';
      const bVal = b[sortColumn] ?? '';
      if (typeof aVal === 'number' && typeof bVal === 'number') {
        return sortDirection === 'asc' ? aVal - bVal : bVal - aVal;
      }
      const cmp = String(aVal).localeCompare(String(bVal), 'zh-CN', { numeric: true });
      return sortDirection === 'asc' ? cmp : -cmp;
    });
  }
  return filtered;
}

/** 旧 SmartTable.getColumnOptions：自定义 getOptions 优先，否则从源数据去重排序。 */
export function columnFilterOptions(key: string, rows: PipelineInspectionRow[]): string[] {
  if (key === 'test_result') return [...TEST_RESULT_OPTIONS];
  const flat: unknown[] = [];
  rows.forEach((row) => {
    const v = row[key];
    (Array.isArray(v) ? v : [v]).forEach((x) => flat.push(x));
  });
  const unique = new Set(
    flat.filter((v) => v !== '' && v !== '-' && v !== null && v !== undefined).map(String),
  );
  return [...unique].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
}

export interface FilterChip {
  key: string;
  label: string;
}

export function buildFilterChips(filters: ColumnFilterState): FilterChip[] {
  const chips: FilterChip[] = [];
  for (const col of PIPELINE_INSP_COLUMNS) {
    const value = filters[col.key];
    if (!isActiveColumnFilter(value)) continue;
    let summary: string;
    if (Array.isArray(value)) {
      const labels = col.key === 'test_result' ? TEST_RESULT_FILTER_LABELS : {};
      summary = value.map((v) => labels[v] || v).join('、');
    } else {
      summary = String(value);
    }
    chips.push({ key: col.key, label: `${col.label}：${summary}` });
  }
  return chips;
}

export function filterCount(filters: ColumnFilterState, textSearch: string): number {
  return buildFilterChips(filters).length + (textSearch ? 1 : 0);
}

/** 列可见性持久化（v2：{visible, known}）；新列默认展示，非法回退全部列。 */
export function parseVisibleColumns(raw: string | null): string[] {
  if (!raw) return [...PIPELINE_INSP_DEFAULT_COLUMNS];
  try {
    const parsed: unknown = JSON.parse(raw);
    const payload = parsed as { visible?: unknown; known?: unknown } | unknown[];
    if (Array.isArray(payload)) {
      const visible = payload.filter((k): k is string => typeof k === 'string' && PIPELINE_INSP_ALL_KEYS.includes(k));
      PIPELINE_INSP_ALL_KEYS.forEach((k) => {
        if (!visible.includes(k)) visible.push(k);
      });
      return visible;
    }
    if (payload && typeof payload === 'object' && Array.isArray((payload as { visible?: unknown }).visible)) {
      const visible = ((payload as { visible: unknown[] }).visible || [])
        .filter((k): k is string => typeof k === 'string' && PIPELINE_INSP_ALL_KEYS.includes(k));
      const known = Array.isArray((payload as { known?: unknown }).known)
        ? ((payload as { known: unknown[] }).known).map(String)
        : [];
      PIPELINE_INSP_ALL_KEYS.forEach((k) => {
        if (!known.includes(k) && !visible.includes(k)) visible.push(k);
      });
      if (visible.length) return visible;
    }
  } catch {
    /* ignore invalid storage */
  }
  return [...PIPELINE_INSP_DEFAULT_COLUMNS];
}

export function loadVisibleColumns(): string[] {
  try {
    return parseVisibleColumns(localStorage.getItem(PIPELINE_INSP_STORAGE_KEY));
  } catch {
    return [...PIPELINE_INSP_DEFAULT_COLUMNS];
  }
}

export function saveVisibleColumns(keys: string[]): void {
  try {
    localStorage.setItem(
      PIPELINE_INSP_STORAGE_KEY,
      JSON.stringify({ visible: keys, known: PIPELINE_INSP_ALL_KEYS }),
    );
  } catch {
    /* ignore storage errors */
  }
}

/** 至少保留一列；返回 null 表示拒绝（保持原样）。 */
export function applyVisibleColumnsChange(picked: Array<string | number>): string[] | null {
  const next = picked
    .map(String)
    .filter((key) => PIPELINE_INSP_ALL_KEYS.includes(key));
  if (!next.length) return null;
  // 按列定义顺序归一，避免勾选历史导致列顺序漂移
  return PIPELINE_INSP_ALL_KEYS.filter((k) => next.includes(k));
}

/** 旧 SmartTable 两态排序：同列切换 asc/desc，新列从 asc 开始；返回新的状态。 */
export function nextSortState(
  currentColumn: string | null,
  currentDirection: 'asc' | 'desc' | null,
  key: string,
): { sortColumn: string | null; sortDirection: 'asc' | 'desc' | null } {
  if (!key) return { sortColumn: null, sortDirection: null };
  if (currentColumn === key) {
    return { sortColumn: key, sortDirection: currentDirection === 'asc' ? 'desc' : 'asc' };
  }
  return { sortColumn: key, sortDirection: 'asc' };
}

// ==================== AI 分析 ====================

export interface AiAnalysisRowView {
  raw: Record<string, unknown>;
}

export interface AiProgressGroupView {
  stepLabel: string;
  icon: string;
  caseName: string;
  error: string;
}

export interface AiProgressView {
  finished: number;
  total: number;
  percent: number;
  elapsedSec: number;
  analyzed: number;
  skipped: number;
  failed: number;
  groups: AiProgressGroupView[];
}

export function buildAiProgressView(progress: Record<string, unknown> | null | undefined, now = Date.now()): AiProgressView {
  const p = progress || {};
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const analyzed = num(p.analyzed);
  const skipped = num(p.skipped);
  const failed = num(p.failed);
  const finished = analyzed + skipped + failed;
  const total = num(p.total);
  const percent = total > 0 ? Math.round((finished / total) * 100) : 0;
  const startedAt = p.startedAt;
  const startedMs = startedAt ? new Date(startedAt as string).getTime() : 0;
  const elapsedSec = startedAt && Number.isFinite(startedMs) ? Math.floor((now - startedMs) / 1000) : 0;
  const rawGroups = Array.isArray(p.currentGroups) ? (p.currentGroups as unknown[]) : [];
  const groups: AiProgressGroupView[] = rawGroups.map((g) => {
    const item = (g && typeof g === 'object' ? g : {}) as Record<string, unknown>;
    const step = String(item.step ?? '');
    const stepStatus = String(item.stepStatus ?? '');
    const extra = (item.extra && typeof item.extra === 'object' ? item.extra : {}) as Record<string, unknown>;
    return {
      stepLabel: AI_STEP_LABELS[step] || step,
      icon: AI_STATUS_ICONS[stepStatus] || '⏳',
      caseName: String(item.case_name || item.signature || ''),
      error: typeof extra.error === 'string' ? extra.error : '',
    };
  });
  return { finished, total, percent, elapsedSec, analyzed, skipped, failed, groups };
}

export interface AiCardView {
  caseName: string;
  failureCountText: string;
  fixLabel: string;
  fixCls: string;
  analysisLabel: string;
  analysisCls: string;
  errorMsg: string;
  reasonText: string;
  reasonTitle: string;
  suspectedRootCause: string;
  errorType: string;
  testFile: string;
  testFileLine: string;
  testFileDesc: string;
  testMethod: string;
  fixCommitShort: string;
  fixCommitMessage: string;
  fixAuthor: string;
  fixDate: string;
  testRepo: string;
  testBranch: string;
  analysisTime: string;
  errorLine: string;
}

export function buildAiCardView(row: Record<string, unknown>): AiCardView {
  const s = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
  const fixStatus = s(row.fix_status);
  const fix =
    fixStatus === 'fixed'
      ? { label: '已修复', cls: 'tag-auto' }
      : fixStatus === 'unfixed'
        ? { label: '未修复', cls: 'tag-bug' }
        : { label: '未知', cls: 'tag-warn' };
  const analysisStatus = s(row.analysis_status);
  const analysis =
    analysisStatus === 'failed'
      ? { label: '分析失败', cls: 'tag-bug' }
      : analysisStatus === 'success'
        ? { label: '分析成功', cls: 'tag-auto' }
        : { label: '待分析', cls: 'tag-pending' };
  const reason = row.failure_reason;
  const errorMsg = s(row.error_msg);
  return {
    caseName: s(row.case_name) || '-',
    failureCountText: `失败 ${Number(row.failure_count) || 0} 次`,
    fixLabel: fix.label,
    fixCls: fix.cls,
    analysisLabel: analysis.label,
    analysisCls: analysis.cls,
    errorMsg,
    reasonText: truncateText(reason || '', 200),
    reasonTitle: s(reason),
    suspectedRootCause: s(row.suspected_root_cause),
    errorType: s(row.error_type),
    testFile: s(row.test_file),
    testFileLine: row.last_step_line ? String(row.last_step_line) : '',
    testFileDesc: s(row.last_step_desc),
    testMethod: s(row.test_method),
    fixCommitShort: s(row.fix_commit).substring(0, 8),
    fixCommitMessage: s(row.fix_commit_message),
    fixAuthor: s(row.fix_author),
    fixDate: formatAiTime(row.fix_date),
    testRepo: s(row.test_repo),
    testBranch: s(row.test_branch),
    analysisTime: formatAiTime(row.analysis_time),
    errorLine: errorMsg && analysisStatus === 'failed' ? errorMsg : '',
  };
}

export interface TriggerResult {
  alreadyRunning: boolean;
  progress?: Record<string, unknown>;
  analyzed: number;
  skipped: number;
  failed: number;
  total: number;
  error?: string;
}

export function buildTriggerToast(view: { analyzed: number; skipped: number; failed: number; total: number }): {
  message: string;
  type: 'success' | 'warn';
} {
  const type: 'success' | 'warn' = view.failed > 0 ? 'warn' : 'success';
  const message = `分析完成: 新增 ${view.analyzed || 0}，跳过 ${view.skipped || 0}，失败 ${view.failed || 0}，共 ${view.total || 0} 组`;
  return { message, type };
}

export function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const m = (error as { message?: unknown }).message;
    if (typeof m === 'string' && m) return m;
  }
  return String(error);
}

/** 局部 Window 类型（旧全局能力，由 shell/其他模块注入）。 */
export interface PipelineInspWindow {
  getPageParams?: (pageName?: string) => Record<string, string> | undefined;
  switchPage?: (page: string, params?: Record<string, string> | null) => void;
  showToast?: (message: string, type?: string) => void;
  openClassifyModal?: (
    failureId: string,
    failureType: string,
    processStatus: string,
    rowData?: unknown,
  ) => Promise<void> | void;
}

export function getPipelineInspWindow(): PipelineInspWindow {
  return window as unknown as PipelineInspWindow;
}

export function showPipelineInspToast(message: string, type?: string): void {
  const fn = getPipelineInspWindow().showToast;
  if (typeof fn === 'function') fn(message, type);
}

export function readInspectionId(): string {
  const params = getPipelineInspWindow().getPageParams?.('pipeline-inspection');
  return params && params.id ? String(params.id) : '';
}
