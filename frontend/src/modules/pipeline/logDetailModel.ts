/**
 * 日志详情页纯逻辑（原 Web_UI/pages/log-detail.js）。
 *
 * 职责：日志类型/列定义、状态与级别徽标、巡检概览视图模型、日志详情字段表、
 * 列可见性持久化、日志/诊断 Issue 草稿构造、诊断匹配载荷。
 * 口径：接口字段、展示文案、徽标语义与旧页面保持一致；不改写旧 localStorage 键与存储格式。
 */
import type { InspectionLogRow, OpsLogDetail, SimilarLogItem } from '../../api/ops';
import type { IssueDraftPayload } from '../issues/issueDraft';

export const LOG_TYPES = ['hci_ulog', 'hci_alert', 'scp_ulog', 'scp_alert'] as const;
export type LogType = (typeof LOG_TYPES)[number];

export const LOG_TAB_LABELS: Record<LogType, string> = {
  hci_ulog: 'HCI 操作日志',
  hci_alert: 'HCI 告警',
  scp_ulog: 'SCP 操作日志',
  scp_alert: 'SCP 告警',
};

export function isValidLogType(value: unknown): value is LogType {
  return typeof value === 'string' && (LOG_TYPES as readonly string[]).includes(value);
}

export function logTypeLabel(type: unknown): string {
  const map: Record<string, string> = {
    hci_ulog: 'HCI操作',
    hci_alert: 'HCI告警',
    scp_ulog: 'SCP操作',
    scp_alert: 'SCP告警',
  };
  const key = String(type ?? '');
  return map[key] || key;
}

export interface LogColumnDef {
  key: string;
  label: string;
  width?: string;
  sortable?: boolean;
  filterable?: boolean;
  filterType?: 'select' | 'text';
  /** 生成筛选选项（不含空值） */
  getOptions?: (rows: Record<string, unknown>[]) => string[];
  /** 自定义筛选匹配（输入为选中值字符串） */
  filterFn?: (value: string, row: Record<string, unknown>) => boolean;
}

const LOG_COL_DATETIME: LogColumnDef = { key: 'datetime', label: '时间', width: '160px', sortable: true };

const LOG_COLUMNS_HCI_ULOG: LogColumnDef[] = [
  {
    key: 'type',
    label: '行为',
    width: '160px',
    filterable: true,
    filterType: 'select',
    getOptions: (all) => [...new Set(all.map((l) => (l.type as string) || '').filter(Boolean))].sort(),
  },
  { key: 'target', label: '对象', width: '180px', filterable: true },
  { key: 'start_time', label: '开始时间', width: '160px', sortable: true },
  {
    key: 'errcode_tracing',
    label: '错误码',
    width: '140px',
    filterable: true,
    getOptions: (all) => {
      const opts = new Set<string>();
      all.forEach((l) => {
        const v = String(l.errcode_tracing ?? '').trim();
        opts.add(v || '(无错误码)');
      });
      return [...opts].sort((a, b) => {
        if (a === '(无错误码)') return -1;
        if (b === '(无错误码)') return 1;
        return a.localeCompare(b);
      });
    },
    filterFn: (value, row) => {
      const v = String(row.errcode_tracing ?? '').trim();
      if (value === '(无错误码)') return v === '';
      return v === value;
    },
  },
  { key: 'description', label: '描述', width: '', filterable: true },
  { key: 'actions', label: '操作', width: '180px' },
];

const LOG_COLUMNS_HCI_ALERT: LogColumnDef[] = [
  LOG_COL_DATETIME,
  { key: 'hostname', label: '主机名', width: '140px', filterable: true },
  { key: 'target', label: '目标', width: '160px', filterable: true },
  {
    key: 'type',
    label: '类型',
    width: '140px',
    filterable: true,
    filterType: 'select',
    getOptions: (all) => [...new Set(all.map((l) => (l.type as string) || '').filter(Boolean))].sort(),
  },
  { key: 'description', label: '描述', width: '', filterable: true },
  {
    key: 'status',
    label: '状态',
    width: '80px',
    sortable: true,
    filterable: true,
    filterType: 'select',
    getOptions: (all) => [...new Set(all.map((l) => l.status ?? '').filter((v) => v !== ''))].map(String).sort(),
  },
  { key: 'actions', label: '操作', width: '180px' },
];

const LOG_COLUMNS_SCP_ULOG: LogColumnDef[] = [
  LOG_COL_DATETIME,
  {
    key: 'object_type',
    label: '对象类型',
    width: '120px',
    filterable: true,
    filterType: 'select',
    getOptions: (all) => [...new Set(all.map((l) => (l.object_type as string) || '').filter(Boolean))].sort(),
  },
  { key: 'object_name', label: '对象名称', width: '160px', filterable: true },
  {
    key: 'action',
    label: '操作',
    width: '120px',
    filterable: true,
    filterType: 'select',
    getOptions: (all) => [...new Set(all.map((l) => (l.action as string) || '').filter(Boolean))].sort(),
  },
  { key: 'description', label: '描述', width: '', filterable: true },
  {
    key: 'state',
    label: '状态',
    width: '80px',
    sortable: true,
    filterable: true,
    filterType: 'select',
    getOptions: (all) => [...new Set(all.map((l) => l.state ?? '').filter((v) => v !== ''))].map(String).sort(),
  },
  { key: 'error_code', label: '错误码', width: '120px', filterable: true },
  { key: 'actions', label: '操作', width: '180px' },
];

const LOG_COLUMNS_SCP_ALERT: LogColumnDef[] = [
  LOG_COL_DATETIME,
  { key: 'alarm_name', label: '告警名称', width: '180px', filterable: true },
  {
    key: 'severity_level',
    label: '告警级别',
    width: '100px',
    filterable: true,
    filterType: 'select',
    getOptions: (all) => [...new Set(all.map((l) => l.severity_level ?? '').filter((v) => v !== ''))].map(String).sort(),
  },
  {
    key: 'status',
    label: '状态',
    width: '80px',
    sortable: true,
    filterable: true,
    filterType: 'select',
    getOptions: (all) => [...new Set(all.map((l) => l.status ?? '').filter((v) => v !== ''))].map(String).sort(),
  },
  {
    key: 'object_type',
    label: '对象类型',
    width: '120px',
    filterable: true,
    filterType: 'select',
    getOptions: (all) => [...new Set(all.map((l) => (l.object_type as string) || '').filter(Boolean))].sort(),
  },
  { key: 'object_name', label: '对象名称', width: '160px', filterable: true },
  { key: 'description', label: '描述', width: '', filterable: true },
  { key: 'actions', label: '操作', width: '180px' },
];

export const LOG_COLUMNS_BY_TYPE: Record<LogType, LogColumnDef[]> = {
  hci_ulog: LOG_COLUMNS_HCI_ULOG,
  hci_alert: LOG_COLUMNS_HCI_ALERT,
  scp_ulog: LOG_COLUMNS_SCP_ULOG,
  scp_alert: LOG_COLUMNS_SCP_ALERT,
};

export const LOG_DEFAULT_VISIBLE_BY_TYPE: Record<LogType, string[]> = {
  hci_ulog: LOG_COLUMNS_HCI_ULOG.map((c) => c.key),
  hci_alert: LOG_COLUMNS_HCI_ALERT.filter((c) => c.key !== 'description').map((c) => c.key),
  scp_ulog: LOG_COLUMNS_SCP_ULOG.filter((c) => c.key !== 'description').map((c) => c.key),
  scp_alert: LOG_COLUMNS_SCP_ALERT.filter((c) => c.key !== 'description').map((c) => c.key),
};

export const LOG_STORAGE_KEY_BY_TYPE: Record<LogType, string> = {
  hci_ulog: 'log-detail-visible-columns-hci-ulog',
  hci_alert: 'log-detail-visible-columns-hci-alert',
  scp_ulog: 'log-detail-visible-columns-scp-ulog',
  scp_alert: 'log-detail-visible-columns-scp-alert',
};

export interface LogDetailFieldDef {
  field: string;
  label: string;
  full?: boolean;
}

const DESCRIPTION_FIELD: LogDetailFieldDef = { field: 'description', label: '描述', full: true };
const TIME_PERIOD_FIELD: LogDetailFieldDef = { field: 'time_period', label: '时间段', full: true };

export const LOG_DETAIL_FIELDS_BY_TYPE: Record<LogType, LogDetailFieldDef[]> = {
  hci_ulog: [
    { field: 'type', label: '行为' },
    { field: 'target', label: '对象' },
    { field: 'object_type', label: '对象类型' },
    { field: 'operator', label: '操作人' },
    { field: 'hostname', label: '主机名' },
    { field: 'start_time', label: '开始时间' },
    { field: 'end_time', label: '结束时间' },
    { field: 'status', label: '状态' },
    { field: 'errcode_tracing', label: '错误码' },
    DESCRIPTION_FIELD,
    TIME_PERIOD_FIELD,
  ],
  hci_alert: [
    { field: 'hostname', label: '主机名' },
    { field: 'target', label: '目标' },
    { field: 'type', label: '类型' },
    DESCRIPTION_FIELD,
    { field: 'status', label: '状态' },
    TIME_PERIOD_FIELD,
  ],
  scp_ulog: [
    { field: 'object_type', label: '对象类型' },
    { field: 'object_name', label: '对象名称' },
    { field: 'action', label: '操作' },
    DESCRIPTION_FIELD,
    { field: 'state', label: '状态' },
    { field: 'error_code', label: '错误码' },
    TIME_PERIOD_FIELD,
  ],
  scp_alert: [
    { field: 'alarm_name', label: '告警名称' },
    { field: 'severity_level', label: '告警级别' },
    { field: 'status', label: '状态' },
    { field: 'object_type', label: '对象类型' },
    { field: 'object_name', label: '对象名称' },
    DESCRIPTION_FIELD,
    TIME_PERIOD_FIELD,
  ],
};

/** 统一时间展示：兼容 UTC ISO 字符串与数据库本地时间字符串（原 Web_UI/common/utils.js formatDateTime）。 */
export function formatDateTime(value: unknown, fallback = '-'): string {
  if (value === null || value === undefined || value === '') return fallback;
  const source = typeof value === 'string' ? value.replace(' ', 'T') : value;
  const d = source instanceof Date ? source : new Date(source as string | number);
  if (isNaN(d.getTime())) return String(value);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export interface LogBadge {
  text: string;
  cls: string;
}

const TONE_CLASS: Record<string, string> = {
  ok: 'tag tag-auto',
  fail: 'tag tag-bug',
  warn: 'tag tag-pending',
  info: 'tag tag-other',
  primary: 'tag tag-env',
  muted: 'tag tag-muted',
};

export function badgeClass(tone: 'ok' | 'fail' | 'warn' | 'info' | 'primary' | 'muted'): string {
  return TONE_CLASS[tone];
}

/** 状态/结果徽标（与旧 renderCell 的 status/state 分支一致）。 */
export function statusBadge(value: unknown): LogBadge {
  const raw = value ?? '-';
  if (raw === 0 || raw === '正常' || raw === '成功') return { text: '正常', cls: badgeClass('ok') };
  if (raw === 1 || raw === '失败') return { text: '失败', cls: badgeClass('fail') };
  if (raw === 2 || raw === '超时') return { text: '超时', cls: badgeClass('warn') };
  if (raw === 3 || raw === '跳过') return { text: '跳过', cls: badgeClass('muted') };
  if (raw === '告警') return { text: '告警', cls: badgeClass('warn') };
  return { text: String(raw || '-'), cls: badgeClass('muted') };
}

/** 告警级别徽标。 */
export function severityBadge(value: unknown): LogBadge {
  const level = value ?? '-';
  if (level === '紧急' || level === 'critical') return { text: String(level), cls: badgeClass('fail') };
  if (level === '主要' || level === 'major') return { text: String(level), cls: badgeClass('warn') };
  if (level === '次要' || level === 'minor') return { text: String(level), cls: badgeClass('info') };
  if (level === '警告' || level === 'warning') return { text: String(level), cls: badgeClass('muted') };
  return { text: String(level), cls: badgeClass('muted') };
}

/** 操作/告警类型/名称徽标：颜色按当前 tab 大类。 */
export function logTypeBadge(tab: LogType): LogBadge {
  const tone = tab === 'hci_ulog' ? 'info' : tab === 'hci_alert' ? 'warn' : tab === 'scp_ulog' ? 'primary' : 'fail';
  return { text: '', cls: badgeClass(tone) };
}

/** 读取列可见性（兼容 v2 {visible, known} 与旧纯数组格式）。 */
export function loadVisibleColumns(
  type: LogType,
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage,
): string[] {
  const allKeys = LOG_COLUMNS_BY_TYPE[type].map((c) => c.key);
  const defaults = LOG_DEFAULT_VISIBLE_BY_TYPE[type];
  if (!storage) return defaults.filter((k) => allKeys.includes(k));
  try {
    const saved = storage.getItem(LOG_STORAGE_KEY_BY_TYPE[type]);
    if (!saved) return defaults.filter((k) => allKeys.includes(k));
    const parsed: unknown = JSON.parse(saved);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const data = parsed as { visible?: unknown; known?: unknown };
      if (Array.isArray(data.visible)) {
        const known = Array.isArray(data.known) ? (data.known as string[]) : [];
        const visible = (data.visible as string[]).filter((k) => allKeys.includes(k));
        allKeys.forEach((k) => {
          if (!known.includes(k) && !visible.includes(k)) visible.push(k);
        });
        return visible;
      }
    }
    if (Array.isArray(parsed)) {
      const visible = (parsed as string[]).filter((k) => allKeys.includes(k));
      defaults.forEach((k) => {
        if (allKeys.includes(k) && !visible.includes(k)) visible.push(k);
      });
      return visible;
    }
  } catch {
    // 非法存储内容按默认列处理
  }
  return defaults.filter((k) => allKeys.includes(k));
}

/** 保存列可见性（v2 格式，同时记录保存时已知列）。 */
export function saveVisibleColumns(
  type: LogType,
  visible: string[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage,
): void {
  if (!storage) return;
  try {
    storage.setItem(
      LOG_STORAGE_KEY_BY_TYPE[type],
      JSON.stringify({ visible, known: LOG_COLUMNS_BY_TYPE[type].map((c) => c.key) }),
    );
  } catch {
    // 隐私模式等无 localStorage
  }
}

/** 生成筛选选项（含自定义选项；按旧规则排序）。 */
export function columnFilterOptions(type: LogType, key: string, rows: Record<string, unknown>[]): string[] {
  const col = LOG_COLUMNS_BY_TYPE[type].find((c) => c.key === key);
  if (!col) return [];
  if (col.getOptions) return col.getOptions(rows);
  const flat: string[] = [];
  rows.forEach((r) => {
    const v = r[key];
    if (v !== '' && v !== '-' && v !== null && v !== undefined) flat.push(String(v));
  });
  return [...new Set(flat)].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
}

/** 判断行是否命中某列选中值（旧 SmartTable select 语义）。 */
export function matchColumnFilter(type: LogType, key: string, row: Record<string, unknown>, selected: string[]): boolean {
  const col = LOG_COLUMNS_BY_TYPE[type].find((c) => c.key === key);
  if (col?.filterFn) return selected.some((v) => col.filterFn?.(v, row));
  const raw = row[key];
  const own = Array.isArray(raw) ? raw.map(String) : [String(raw ?? '')];
  return own.some((v) => selected.includes(v));
}

export type LogColumnFilterState = Record<string, string[]>;

/** 多列筛选（全部列以 AND 组合，与旧 SmartTable getFilteredData 一致）。 */
export function filterLogRows(
  type: LogType,
  rows: InspectionLogRow[],
  filters: LogColumnFilterState,
): InspectionLogRow[] {
  const active = Object.entries(filters).filter(([, selected]) => Array.isArray(selected) && selected.length > 0);
  if (!active.length) return rows;
  return rows.filter((row) => active.every(([key, selected]) => (
    matchColumnFilter(type, key, row as Record<string, unknown>, selected)
  )));
}

/** 列值比较（与旧 SmartTable 排序一致：双数值相减，否则 zh-CN numeric 排序）。 */
export function compareLogValues(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a ?? '').localeCompare(String(b ?? ''), 'zh-CN', { numeric: true });
}

/** 按列排序副本；未指定列或方向时返回原数据顺序。 */
export function sortLogRows(
  rows: InspectionLogRow[],
  key: string | null,
  direction: 'asc' | 'desc' | null,
): InspectionLogRow[] {
  if (!key || !direction) return rows;
  const sign = direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const cmp = compareLogValues(a[key], b[key]);
    return cmp * sign;
  });
}

/** 工具栏全局搜索（与旧 SmartTable textSearch 一致：按当前类型所有列值拼接后不区分大小写包含）。 */
export function searchLogRows(type: LogType, rows: InspectionLogRow[], keyword: string): InspectionLogRow[] {
  const kw = keyword.toLowerCase().trim();
  if (!kw) return rows;
  const keys = LOG_COLUMNS_BY_TYPE[type].map((c) => c.key);
  return rows.filter((row) => {
    const source = row as Record<string, unknown>;
    return keys.some((key) => String(source[key] ?? '').toLowerCase().includes(kw));
  });
}

export interface LogInspectionInfoVM {
  id: string;
  envText: string;
  failText: string;
  alertText: string;
  timeoutText: string;
  typeText: string;
  timeText: string;
  report: string;
}

/** 巡检信息概览视图模型（原 loadLogDetailInspectionInfo）。 */
export function buildInspectionInfoView(data: Record<string, unknown> | null | undefined): LogInspectionInfoVM {
  const source = data ?? {};
  const envIp = String(source.env_ip ?? '-');
  const port = source.port ?? 443;
  const startTime = source.start_time ?? source.create_time;
  return {
    id: source.id === undefined || source.id === null || source.id === '' ? '-' : String(source.id),
    envText: envIp === '-' ? '-' : `${envIp}:${String(port)}`,
    failText: String(source.fail_ulog ?? '-'),
    alertText: String(source.total_alert ?? '-'),
    timeoutText: String(source.timeout_ulog ?? '-'),
    typeText: String(source.env_type ?? '-'),
    timeText: startTime ? new Date(startTime as string).toLocaleString('zh-CN') : '-',
    report: String(source.report ?? ''),
  };
}

export interface LogDetailFieldVM {
  label: string;
  value: string;
  full: boolean;
}

/** 日志详情字段视图模型（base 4 项 + 按类型字段表 + 问题模板）。 */
export function buildLogDetailFieldViews(log: OpsLogDetail): LogDetailFieldVM[] {
  const items: LogDetailFieldVM[] = [
    { label: '日志ID', value: String(log.id ?? '-'), full: false },
    { label: '日志类型', value: logTypeLabel(log.log_type) || '-', full: false },
    { label: '出现次数', value: String(log.occurrence_count || 1), full: false },
    { label: '时间段', value: String(log.time_period || '-'), full: false },
  ];
  const type: LogType = isValidLogType(log.log_type) ? log.log_type : 'hci_ulog';
  LOG_DETAIL_FIELDS_BY_TYPE[type].forEach((def) => {
    let value: unknown = log[def.field];
    if (value === undefined || value === null || value === '') value = '-';
    else if (def.field === 'start_time' || def.field === 'end_time') value = formatDateTime(value);
    items.push({
      label: def.label,
      value: String(value),
      full: def.full ?? (def.field === 'description' || def.field === 'time_period'),
    });
  });
  if (log.td_template) {
    items.push({ label: '问题模板', value: String(log.td_template), full: true });
  }
  return items;
}

export interface SimilarLogVM {
  typeLabel: string;
  hostname: string;
  timeText: string;
  issueUrl: string;
}

/** 相似历史日志视图模型。 */
export function buildSimilarLogViews(logs: SimilarLogItem[] | undefined): SimilarLogVM[] {
  return (logs || []).map((sl) => ({
    typeLabel: logTypeLabel(sl.log_type),
    hostname: String(sl.hostname || '-'),
    timeText: sl.create_time ? new Date(sl.create_time).toLocaleString('zh-CN') : '-',
    issueUrl: String(sl.issue_url || ''),
  }));
}

/** 诊断按钮匹配请求体（与旧 loadLogDetailDiagnosisButtons 一致）。 */
export function buildMatchPayload(log: Record<string, unknown>): { log_type?: string; description?: string; type?: string } {
  return {
    log_type: log.log_type as string | undefined,
    description: log.description as string | undefined,
    type: (log.type ?? log.action) as string | undefined,
  };
}

/** 诊断脚本展示文本。 */
export function diagnosisScriptText(matches: { name?: string; script_description?: string }[]): string {
  return matches.map((m) => `${m.name ?? ''} - ${m.script_description ?? ''}`).join('\n');
}

/** 诊断结果展示文本（成功输出 + 可选警告）。 */
export function diagnosisResultText(output: string | undefined, error?: string): string {
  return (output || '无输出') + (error ? `\n\n[警告] ${error}` : '');
}

export interface GitlabConfigLite {
  base_url?: string;
  project?: string;
  assignee?: string;
  labels?: string[];
}

/** 构造日志 Issue 草稿（原 createLogDetailIssue）。 */
export function buildLogIssueDraft(
  log: OpsLogDetail,
  gitlab: GitlabConfigLite | undefined,
  logId: number | string,
): Partial<IssueDraftPayload> {
  const links = (log.collect_links || []).map((i) => `${i.date}日志: ${i.link}`).join('  \n');
  const prefix = links ? `**采集日志链接：**  \n${links}  \n\n` : '';
  const description = prefix + (log.td_template || '');
  const opType = String(log.type || log.action || log.alarm_name || '未知操作');
  const desc = String(log.description || '');
  const shortDesc = desc.length > 50 ? `${desc.slice(0, 50)}...` : desc;
  const cfg = gitlab || {};
  return {
    sourceType: 'log',
    failureId: String(logId),
    title: `[${String(log.hostname || '未知')}] ${opType}失败: ${shortDesc}`,
    description,
    baseUrl: cfg.base_url || 'http://code.sangfor.org',
    project: cfg.project || '',
    assignee: cfg.assignee || '',
    labels: Array.isArray(cfg.labels) ? cfg.labels.join(', ') : String(cfg.labels || ''),
    loadConfig: false,
  };
}
