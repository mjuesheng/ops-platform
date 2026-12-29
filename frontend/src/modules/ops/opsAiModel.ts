/**
 * AI 运维页签纯逻辑：旧 Web_UI/pages/ops.js（522–1070、2405–2927）的
 * TestClaw 巡检表单与巡检记录表口径。
 *
 * 职责：模板生成/占位符渲染、环境自动填值、时间范围、提交校验、
 * 会话下发文案、表格列定义/筛选/查询串、快捷筛选（我的/今天）、
 * 状态/判定/审核 chip 与进度 tooltip 的口径。
 * 约定：不触碰 DOM（组件通过 ref/state 桥接），不直接发请求；文案与旧实现逐字一致。
 */
import type { OpsEnvRow, TestclawFilterOptions, TestclawResultRow } from '../../api/ops';

export type InspectType = 'stability' | 'reliability';

export type OpsAiFilterType = 'select' | 'searchselect' | 'text' | 'daterange';

export interface OpsAiColumnDef {
  key: string;
  label: string;
  width: number;
  sortable: boolean;
  filterable: boolean;
  filterType: OpsAiFilterType;
  pinned?: boolean;
}

export const TESTCLAW_PAGE_SIZE = 20;
export const TESTCLAW_PAGE_SIZES: readonly number[] = [20, 50, 100, 200, 500];
export const TH_VISIBLE_COLUMNS_KEY = 'th_visible_columns_v5';
export const TH_QUICK_PREF_KEY = 'ops_testclaw_quick_filters_v2';
const TH_QUICK_PREF_KEY_V1 = 'ops_testclaw_quick_filters_v1';
export const HW_WARN_INTERVAL_MS = 5 * 60 * 1000;
export const THREAD_BASE_HASH = '#ai-assistant';

export const REVIEW_FILTER_STAGES: readonly string[] = ['untouched', 'followup', 'queued', 'processing'];

export const REVIEW_STAGE_LABELS: Record<string, string> = {
  untouched: '未处理',
  followup: '待跟进',
  queued: '待下发',
  processing: 'AI处理中',
};

/** 列定义沿用旧 TH_COLUMNS（宽度由 '76px' 口径改为数字） */
export const TH_COLUMNS: readonly OpsAiColumnDef[] = [
  { key: 'test_status', label: '状态', width: 76, sortable: true, filterable: true, filterType: 'select', pinned: true },
  { key: 'cluster_ip', label: '集群IP', width: 122, sortable: true, filterable: true, filterType: 'searchselect' },
  { key: 'version', label: '版本', width: 66, sortable: true, filterable: true, filterType: 'select' },
  { key: 'test_type', label: '测试类型', width: 118, sortable: true, filterable: true, filterType: 'select' },
  { key: 'verdict_counts', label: '经验判定', width: 208, sortable: true, filterable: false, filterType: 'text' },
  { key: 'review_status', label: '审核状态', width: 178, sortable: false, filterable: true, filterType: 'select' },
  { key: 'total', label: '总检查项', width: 70, sortable: true, filterable: false, filterType: 'text' },
  { key: 'report_time', label: '巡检时间', width: 104, sortable: true, filterable: true, filterType: 'daterange' },
  { key: 'maintainer', label: '维护人', width: 76, sortable: false, filterable: true, filterType: 'select' },
  { key: 'actions', label: '操作', width: 124, sortable: false, filterable: false, filterType: 'text', pinned: true },
];

export const TH_COLUMNS_DEFAULT: readonly string[] = [
  'test_status',
  'cluster_ip',
  'version',
  'test_type',
  'verdict_counts',
  'review_status',
  'report_time',
  'maintainer',
  'actions',
];

export const OPS_STEPS: readonly { key: string; label: string }[] = [
  { key: 'all-check', label: '全量检查' },
  { key: 'experience-match', label: '经验匹配' },
  { key: 'complex-verify', label: '复杂验证' },
  { key: 'unmatched-diagnose', label: '未匹配诊断' },
  { key: 'report', label: '报告生成' },
];

/** 旧 statusLabels（状态与测试类型共用） */
export const TESTCLAW_STATUS_LABELS: Record<string, string> = {
  stability: '稳定性',
  reliability: '可靠性',
  completed: '巡检完成',
  running: '巡检中',
  failed: '失败',
  pending: '查询中',
  timeout: '超时',
  confirmed: '已审核',
  unknown: '未执行',
  ready: '未执行',
  partial: '部分完成',
};

export const TESTCLAW_TASK_TYPE_LABELS: Record<string, string> = {
  csc_codex_stability_check: 'CSC-Codex稳定性巡检',
  csc_codex_reliability_check: 'CSC-Codex可靠性巡检',
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asText(value: unknown): string {
  return value === undefined || value === null ? '' : String(value);
}

// ==================== 环境 ====================

/** 环境下拉展示文案：`IP (产品 | 版本 | 状态)` */
export function opsAiEnvLabel(env: OpsEnvRow | null | undefined, fallback = ''): string {
  if (!env) return fallback || '';
  const type = String(env.platform_product_code || env.product || env.product_type || 'hci').toUpperCase();
  const version = String(env.version || '').trim();
  const status = String(env.cluster_status || env.status || '').trim();
  const ip = env.cluster_ip || env.display_name || env.manage_ip || env.env_name || fallback || '-';
  const details = [type, version && version !== '-' && version.toUpperCase() !== type ? version : '', status];
  return `${ip} (${details.filter(Boolean).join(' | ')})`;
}

/** 环境下拉值可能是 cluster_ip / env_key / 显示名，统一按这三种找记录 */
export function findOpsEnvRecord(envIp: string, envs: readonly OpsEnvRow[]): OpsEnvRow | undefined {
  return envs.find(
    (e) =>
      (e.cluster_ip && e.cluster_ip === envIp) ||
      (e.env_key && e.env_key === envIp) ||
      (e.display_name && e.display_name === envIp),
  );
}

export function opsCurrentProduct(): string {
  const pp = typeof window !== 'undefined' ? window.PlatformProduct : undefined;
  const cur = pp && typeof pp.current === 'function' ? pp.current() : '';
  return String(cur || 'hci').toLowerCase();
}

export function opsEnvProduct(env: OpsEnvRow | null | undefined, currentProduct = opsCurrentProduct()): string {
  const code = (env && (env.platform_product_code || env.product)) || currentProduct;
  return String(code || 'hci').toLowerCase();
}

export function opsEnvMaintainer(env: OpsEnvRow | null | undefined): string {
  return String((env && (env.user_info || env.maintainer)) || '').trim();
}

export function opsEnvKey(env: OpsEnvRow | null | undefined): string {
  return String((env && (env.cluster_ip || env.env_key || env.display_name)) || '');
}

// ==================== 时间范围 ====================

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 昨天 0 点 ~ 今天 0 点（本地时间，YYYY-MM-DDTHH:mm） */
export function defaultOpsAiTimeRange(now: Date = new Date()): { start: string; end: string } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  const today = new Date(y, m, d);
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  return { start: formatLocalInput(yesterday), end: formatLocalInput(today) };
}

export function getInspectionTimeRange(start: string, end: string, now: Date = new Date()): string {
  if (start && end) return `${start.replace('T', ' ')} ~ ${end.replace('T', ' ')}`;
  const def = defaultOpsAiTimeRange(now);
  return `${def.start.replace('T', ' ')} ~ ${def.end.replace('T', ' ')}`;
}

export function todayStr(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

// ==================== 巡检类型 / 模板 ====================

export function getOpsInspectItemCode(type: InspectType | string): string {
  return `csc_codex_${type || 'stability'}_check`;
}

export function inspectTypeLabel(type: InspectType | string): string {
  return String(type).endsWith('reliability_check') || type === 'reliability' ? '可靠性' : '稳定性';
}

export function buildOpsAiPromptTemplate(inspectType: InspectType): string {
  const isReliability = getOpsInspectItemCode(inspectType).endsWith('reliability_check');
  const lines = [
    '请使用env-ops下的技能根据测试类型进行巡检',
    '给这套{{product_type}}集群做一次{{type_label}}运维检查',
    '巡检时间范围：{{time_range}}',
    '',
    '【环境1：{{env_ip}}（{{product_type}}）】',
    '测试类型：{{type_label}}检查',
    '前台账户/密码：{{user}}/{{password}}',
    '后台账户/密码：{{ssh_user}}/{{full_password}}',
  ];
  if (isReliability) lines.push('当前环境执行的测试套类型是：{{test_suite}}');
  return lines.join('\n');
}

export interface PromptRenderContext {
  inspectType: InspectType;
  envIp: string;
  envRecord?: OpsEnvRow | null;
  user: string;
  sshUser: string;
  password: string;
  sshPassword: string;
  timeRange: string;
  currentProduct?: string;
}

/** 用当前表单值渲染占位符；未知占位符原样保留 */
export function renderOpsAiPromptTemplate(tpl: string, ctx: PromptRenderContext): string {
  const item = getOpsInspectItemCode(ctx.inspectType);
  const typeLabel = item.endsWith('reliability_check') ? '可靠性' : '稳定性';
  const product = opsEnvProduct(ctx.envRecord, ctx.currentProduct).toUpperCase();
  const user = ctx.user || 'admin';
  const sshUser = ctx.sshUser || 'root';
  const password = ctx.password || '';
  // SSH 密码留空时，HCI/SCP 按「前台密码 + 后缀」补齐；ACG 的 SSH 口令与前台口令各自登记
  const sshPassword = ctx.sshPassword || (password && product !== 'ACG' ? `${password}sangfornetwork` : '');
  return tpl
    .replace(/\{\{index\}\}/g, '1')
    .replace(/\{\{env_ip\}\}/g, ctx.envIp)
    .replace(/\{\{product_type\}\}/g, product)
    .replace(/\{\{type_label\}\}/g, typeLabel)
    .replace(/\{\{test_type\}\}/g, `${typeLabel}检查`)
    .replace(/\{\{user\}\}/g, user)
    .replace(/\{\{password\}\}/g, password)
    .replace(/\{\{ssh_user\}\}/g, sshUser)
    .replace(/\{\{full_password\}\}/g, sshPassword)
    .replace(/\{\{time_range\}\}/g, ctx.timeRange)
    .replace(/\{\{test_suite\}\}/g, 'vstone.t');
}

// ==================== 环境自动填值 ====================

export interface OpsAiAutofillCurrent {
  inspectType: InspectType;
  port: string;
  sshUser: string;
  user: string;
  password: string;
  sshPassword: string;
}

export interface OpsAiDirtyFlags {
  password: boolean;
  sshPassword: boolean;
}

export interface OpsAiAutofillResult {
  inspectType: InspectType;
  reliabilityDisabled: boolean;
  port: string;
  sshUser: string;
  user: string;
  password: string;
  sshPassword: string;
}

/** ACG 控制台代际：3.2.0_P 起新控制台用 front_password，否则老控制台用 acg_password */
export function acgNewConsole(version: string): boolean {
  const avm = /(\d+)\.(\d+)\.(\d+)(?:_([A-Za-z]+)(\d*))?/.exec(String(version || ''));
  if (!avm) return false;
  const avk: Array<number | string> = [
    Number(avm[1]),
    Number(avm[2]),
    Number(avm[3]),
    String(avm[4] || '').toUpperCase(),
    Number(avm[5] || 0),
  ];
  const acgMinVer: Array<number | string> = [3, 2, 0, 'P', 0];
  for (let i = 0; i < acgMinVer.length; i += 1) {
    if (avk[i] === acgMinVer[i]) continue;
    return avk[i] > acgMinVer[i];
  }
  return true;
}

/**
 * 选中环境后的自动填值规则（旧 filterTestclawOptionsByEnv）：
 * 端口/SSH 用户/前台用户只在「还是默认值」时覆盖，密码看 dirty 标记。
 */
export function resolveEnvAutofill(
  env: OpsEnvRow | null | undefined,
  current: OpsAiAutofillCurrent,
  dirty: OpsAiDirtyFlags,
  currentProduct = opsCurrentProduct(),
): OpsAiAutofillResult {
  const product = opsEnvProduct(env, currentProduct);
  const isScp = product === 'scp';
  const isAcg = product === 'acg';

  // SCP 不支持可靠性：禁用并隐藏该选项，已选中则回落到稳定性
  let inspectType = current.inspectType;
  if (isScp && inspectType === 'reliability') inspectType = 'stability';

  // SSH 端口：优先用环境登记的，没有则按产品默认（SCP 22345，其余 22）
  let port = current.port;
  const regPort = env && env.ssh_port ? String(env.ssh_port) : '';
  if (!port || port === '22' || port === '22345') port = regPort || (isScp ? '22345' : '22');

  // SSH 用户：优先用环境登记的，没有则按产品默认（SCP sysadm，其余 root）
  let sshUser = current.sshUser;
  const regSshUser = env && env.ssh_user ? String(env.ssh_user) : '';
  if (!sshUser || sshUser === 'root' || sshUser === 'sysadm') sshUser = regSshUser || (isScp ? 'sysadm' : 'root');

  // 前台用户：ACG 用环境登记的 XASSOS 账号，其余 admin
  let user = current.user;
  if (!user || user === 'admin') {
    user = isAcg && env && env.acg_username ? String(env.acg_username) : 'admin';
  }

  // 前台密码：ACG 按控制台代际取列；其余产品取硬件库 node_password
  let password = current.password;
  if (!dirty.password) {
    const newConsole = acgNewConsole(String((env && env.product_version) || ''));
    const acgFrontPwd = String((env && env.front_password) || '');
    const acgLegacyPwd = String((env && env.acg_password) || '');
    password = isAcg
      ? newConsole
        ? acgFrontPwd || acgLegacyPwd
        : acgLegacyPwd || acgFrontPwd
      : env && env.node_password
        ? String(env.node_password)
        : '';
  }

  // SSH 密码只有 ACG 单独登记（collect_password）
  let sshPassword = current.sshPassword;
  if (!dirty.sshPassword) {
    sshPassword = isAcg && env && env.collect_password ? String(env.collect_password) : '';
  }

  return {
    inspectType,
    reliabilityDisabled: isScp,
    port,
    sshUser,
    user,
    password,
    sshPassword,
  };
}

// ==================== 提交校验与下发 ====================

export interface OpsAiFormValues {
  envIp: string;
  start: string;
  end: string;
  password: string;
  sshPassword: string;
}

export type InspectionValidation = { ok: true } | { ok: false; message: string };

export function validateInspectionForm(
  form: OpsAiFormValues,
  envRecord: OpsEnvRow | null | undefined,
  currentProduct = opsCurrentProduct(),
): InspectionValidation {
  const envIp = (form.envIp || '').trim();
  if (!envIp) return { ok: false, message: '请输入或选择环境IP' };
  if (!form.start || !form.end) return { ok: false, message: '请选择巡检时间范围' };
  if (!form.password) return { ok: false, message: '请输入前台密码（在 AI 巡检表单的"高级选项"里填写）' };
  if (!form.sshPassword && opsEnvProduct(envRecord, currentProduct) === 'acg') {
    return { ok: false, message: 'ACG 环境请填写 SSH 密码（在"高级选项"里填写）' };
  }
  return { ok: true };
}

export function testclawTaskTypeLabel(itemCode: string): string {
  return TESTCLAW_TASK_TYPE_LABELS[itemCode] || itemCode;
}

export interface TestclawTaskPayloadInput {
  envIp: string;
  envName: string;
  inspectType: InspectType;
  prompt: string;
}

export function buildTaskPayload(input: TestclawTaskPayloadInput): Record<string, unknown> {
  const item = getOpsInspectItemCode(input.inspectType);
  return {
    env_name: input.envName,
    cluster_ip: input.envIp.trim(),
    test_type: testclawTaskTypeLabel(item),
    init_prompt: input.prompt,
    trigger_type: 'manual',
  };
}

export function buildInspectionSessionTitle(envIp: string, now: Date = new Date()): string {
  return `${envIp} ${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
}

/** 从接口错误体里取设备侧原因（detail.error.message / detail.error.code） */
export function extractDeviceError(data: unknown): string {
  if (!isRecord(data)) return '';
  const detail = data.detail;
  if (!isRecord(detail)) return '';
  const err = detail.error;
  if (isRecord(err)) {
    const msg = asText(err.message);
    if (msg) return msg;
    const code = asText(err.code);
    if (code) return code;
    return '';
  }
  return typeof err === 'string' ? err : '';
}

export function resolveSessionId(data: unknown): string {
  if (!isRecord(data)) return '';
  const id = data.id ?? data.session_id ?? data.cid;
  return id === undefined || id === null ? '' : String(id);
}

export function buildPromptText(prompt: string, taskId: string | null, reportBase: string): string {
  const base = (reportBase || '').replace(/\/+$/, '');
  const reportHint = base
    ? `\n\n【报告上报】报告写完后 POST ${base}/api/reports/json（body 带 task_id 与 content），不要推给其它环境。`
    : '';
  return taskId ? `${prompt}${reportHint}\n\ntask_id: ${taskId}` : `${prompt}${reportHint}`;
}

// ==================== 记录表 ====================

export interface TestclawFilters {
  operator?: string[];
  report_time?: { from?: string; to?: string } | null;
  [key: string]: unknown;
}

export interface TestclawQueryInput {
  page?: number;
  limit?: number;
  search?: string;
  sortColumn?: string;
  sortDirection?: string;
  filters?: TestclawFilters | null;
}

export interface TestclawQueryParams {
  page: number;
  limit: number;
  search?: string;
  sortColumn?: string;
  sortDirection?: string;
  filters?: string;
}

/** 去掉空筛选值后再序列化 */
export function compactFilters(filters: TestclawFilters | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!filters) return out;
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      if (!value.length) continue;
      out[key] = value;
    } else if (isRecord(value)) {
      const keys = Object.keys(value).filter((k) => value[k] !== undefined && value[k] !== null && value[k] !== '');
      if (!keys.length) continue;
      out[key] = value;
    } else {
      const text = String(value).trim();
      if (!text) continue;
      out[key] = value;
    }
  }
  return out;
}

export function buildTestclawQuery(input: TestclawQueryInput): TestclawQueryParams {
  const page = input.page && input.page > 0 ? input.page : 1;
  const limit = input.limit && input.limit > 0 ? input.limit : TESTCLAW_PAGE_SIZE;
  const query: TestclawQueryParams = { page, limit };
  const search = (input.search || '').trim();
  if (search) query.search = search;
  if (input.sortColumn) {
    query.sortColumn = input.sortColumn;
    query.sortDirection = input.sortDirection || 'asc';
  }
  const filters = compactFilters(input.filters);
  if (Object.keys(filters).length) query.filters = JSON.stringify(filters);
  return query;
}

export function columnFilterOptions(
  columnKey: string,
  options: TestclawFilterOptions | null | undefined,
): string[] {
  if (columnKey === 'review_status') return REVIEW_FILTER_STAGES.slice();
  if (!options) return [];
  const raw = options[columnKey];
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === 'string');
}

export function filterOptionLabel(columnKey: string, value: string): string {
  if (columnKey === 'review_status') return REVIEW_STAGE_LABELS[value] || value;
  if (columnKey === 'test_status' || columnKey === 'test_type') {
    return TESTCLAW_STATUS_LABELS[value] || value;
  }
  return value;
}

export function testclawStatusText(status: string | null | undefined): string {
  return TESTCLAW_STATUS_LABELS[status || ''] || status || '-';
}

export function findHwWarning(warnings: unknown): string {
  if (!Array.isArray(warnings)) return '';
  for (const item of warnings) {
    if (isRecord(item) && item.code === 'HARDWARE_DB_UNAVAILABLE') {
      const msg = asText(item.message).trim();
      if (msg) return msg;
    }
  }
  return '';
}

export function normalizeVisibleColumns(value: unknown): string[] {
  const known = new Set(TH_COLUMNS.map((c) => c.key));
  if (!Array.isArray(value)) return TH_COLUMNS_DEFAULT.slice();
  const picked = value.filter((v): v is string => typeof v === 'string' && known.has(v));
  return picked.length ? picked : TH_COLUMNS_DEFAULT.slice();
}

export function loadVisibleColumns(storage: Pick<Storage, 'getItem'> = localStorage): string[] {
  try {
    const raw = storage.getItem(TH_VISIBLE_COLUMNS_KEY);
    if (!raw) return TH_COLUMNS_DEFAULT.slice();
    return normalizeVisibleColumns(JSON.parse(raw));
  } catch {
    // 存储不可用或内容损坏时按默认列展示
    return TH_COLUMNS_DEFAULT.slice();
  }
}

export function saveVisibleColumns(columns: readonly string[], storage: Pick<Storage, 'setItem'> = localStorage): void {
  try {
    storage.setItem(TH_VISIBLE_COLUMNS_KEY, JSON.stringify(columns));
  } catch {
    // 存储不可用时忽略持久化，本次会话仍生效
  }
}

// ==================== 快捷筛选（我的 / 今天） ====================

export interface QuickFilterPref {
  mine: boolean;
  today: boolean;
}

export const DEFAULT_QUICK_FILTER_PREF: QuickFilterPref = { mine: true, today: true };

export interface CurrentUserInfo {
  userid?: string;
  username?: string;
  name?: string;
}

export function loadQuickFilterPref(
  storage: Pick<Storage, 'getItem' | 'removeItem'> = localStorage,
): QuickFilterPref {
  try {
    storage.removeItem(TH_QUICK_PREF_KEY_V1);
  } catch {
    // 旧键清理失败不影响读取
  }
  try {
    const raw = storage.getItem(TH_QUICK_PREF_KEY);
    if (!raw) return { ...DEFAULT_QUICK_FILTER_PREF };
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { ...DEFAULT_QUICK_FILTER_PREF };
    return { mine: parsed.mine !== false, today: parsed.today !== false };
  } catch {
    // 存储不可用或内容损坏时按默认值（默认只看我的+今天）
    return { ...DEFAULT_QUICK_FILTER_PREF };
  }
}

export function saveQuickFilterPref(
  pref: QuickFilterPref,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  try {
    storage.setItem(TH_QUICK_PREF_KEY, JSON.stringify(pref));
  } catch {
    // 存储不可用时忽略持久化，状态仍在内存中生效
  }
}

export function resolveCurrentUser(resp: unknown, fallback?: CurrentUserInfo | null): CurrentUserInfo {
  const rec = isRecord(resp) ? resp : null;
  const data = rec && isRecord(rec.data) ? rec.data : null;
  const src: Record<string, unknown> = data || rec || (isRecord(fallback) ? fallback : {});
  const out: CurrentUserInfo = { userid: asText(src.userid) || undefined, username: asText(src.username) || undefined, name: asText(src.name) || undefined };
  return out;
}

export function quickMineValue(
  currentUser?: CurrentUserInfo | null,
  windowUser?: CurrentUserInfo | null,
): string {
  const u = currentUser || windowUser || {};
  return String(u.userid || u.username || '').trim();
}

export function legacyMaintainerNames(user?: CurrentUserInfo | null): string[] {
  const u = user || {};
  return [String(u.name || '') + String(u.username || ''), String(u.username || ''), String(u.name || '')].filter(Boolean);
}

export function thQuickMineMatches(filters: TestclawFilters, mine: string): boolean {
  if (!mine) return false;
  const fv = filters.operator;
  if (Array.isArray(fv)) return fv.length === 1 && String(fv[0]) === mine;
  if (typeof fv === 'string') return fv === mine;
  return false;
}

export function thQuickTodayMatches(filters: TestclawFilters, today: string): boolean {
  const fv = filters.report_time;
  if (!fv || typeof fv !== 'object' || Array.isArray(fv)) return false;
  return fv.from === today && fv.to === today;
}

export interface QuickApplyResult {
  filters: TestclawFilters;
  pref: QuickFilterPref;
}

export function applyQuickFilters(
  filters: TestclawFilters,
  pref: QuickFilterPref,
  mine: string,
  today: string,
  legacyNames: readonly string[] = [],
): QuickApplyResult {
  const next: TestclawFilters = { ...filters };
  const nextPref: QuickFilterPref = { ...pref };
  if (nextPref.mine) {
    if (mine) {
      next.operator = [mine];
      const fv = next.maintainer;
      const vals = Array.isArray(fv) ? fv.map(String) : typeof fv === 'string' ? [fv] : [];
      if (vals.length === 1 && legacyNames.includes(vals[0])) delete next.maintainer;
    } else {
      nextPref.mine = false;
    }
  } else {
    delete next.operator;
  }
  if (nextPref.today) next.report_time = { from: today, to: today };
  else delete next.report_time;
  return { filters: next, pref: nextPref };
}

export function syncQuickFromFilters(
  filters: TestclawFilters,
  pref: QuickFilterPref,
  mine: string,
  today: string,
): QuickFilterPref {
  const mineMatch = mine ? thQuickMineMatches(filters, mine) : false;
  const todayMatch = thQuickTodayMatches(filters, today);
  if (mineMatch === pref.mine && todayMatch === pref.today) return pref;
  return { mine: mineMatch, today: todayMatch };
}

// ==================== 单元格口径 ====================

export function opsProgressTooltip(row: TestclawResultRow, nowMs: number = Date.now()): string {
  const stage = row.ops_progress_stage;
  if (!stage || stage === 'init' || row.test_status === 'completed' || row.test_status === 'failed') return '';
  const idx = OPS_STEPS.findIndex((s) => s.key === stage);
  if (idx < 0) return '';
  const lines = OPS_STEPS.map((s, i) => {
    if (i < idx) return `✓ ${s.label}`;
    if (i === idx) return `▶ ${s.label}（进行中）`;
    return `· ${s.label}`;
  });
  let out = `巡检进度 ${idx + 1}/${OPS_STEPS.length}\n${lines.join('\n')}`;
  if (row.last_progress_at) {
    const ts = new Date(row.last_progress_at).getTime();
    if (Number.isFinite(ts)) {
      const sec = Math.round((nowMs - ts) / 1000);
      if (sec >= 0) out += `\n最后更新：${sec < 60 ? `${sec} 秒前` : `${Math.round(sec / 60)} 分钟前`}`;
    }
  }
  if (Number(row.ops_nudge_count || 0) > 0) out += `\n已自动提醒：${row.ops_nudge_count} 次`;
  return out;
}

export interface StatusMeta {
  label: string;
  color: string;
  tip: string;
}

export function statusMeta(row: TestclawResultRow): StatusMeta {
  const reviewed = row.confirm_status === 'confirmed';
  const label = reviewed ? '已审核' : TESTCLAW_STATUS_LABELS[row.test_status || ''] || row.test_status || '-';
  let color = 'var(--t2)';
  if (!reviewed) {
    if (row.test_status === 'completed') color = 'var(--b)';
    else if (row.test_status === 'failed') color = 'var(--r)';
    else if (row.test_status === 'running') color = 'var(--y)';
    else if (row.test_status === 'pending') color = 'var(--c)';
    else if (row.test_status === 'timeout') color = 'var(--o)';
  }
  const tip = opsProgressTooltip(row) || (reviewed ? '该巡检记录已确认审核' : '');
  return { label, color, tip };
}

export interface ChipItem {
  n: number;
  label: string;
  color: string;
  tip: string;
}

export interface ChipGroup {
  rows: ChipItem[][];
  empty: boolean;
  tail: string;
}

function buildChipGroup(rows: ChipItem[][], tail = ''): ChipGroup {
  const empty = !rows.some((row) => row.some((item) => Number(item.n) > 0));
  return { rows, empty, tail };
}

export function verdictChips(row: TestclawResultRow): ChipGroup {
  return buildChipGroup([
    [
      { n: Number(row.suspected_bug || 0), label: '疑似BUG', color: 'var(--r)', tip: '疑似BUG' },
      { n: Number(row.pending || 0), label: '待确认', color: 'var(--y)', tip: '待确认' },
      { n: Number(row.manual_processing || 0), label: '待人工处理', color: 'var(--pl)', tip: '待人工处理' },
    ],
    [
      { n: Number(row.bug || 0), label: '已知BUG', color: 'var(--b)', tip: '已知BUG' },
      { n: Number(row.not_bug || 0), label: '已知非BUG', color: 'var(--g)', tip: '已知非BUG' },
    ],
  ]);
}

export function reviewChips(row: TestclawResultRow): ChipGroup {
  const withoutItem = Number(row.review_without_item || 0);
  const tail = withoutItem > 0
    ? `${withoutItem} 条为早期数据（问题项机制上线前，无处理记录），已按未处理计`
    : '';
  const closed = row.review_closed != null ? Number(row.review_closed) : Number(row.review_done || 0);
  return buildChipGroup(
    [
      [
        {
          n: Number(row.review_untouched || 0),
          label: '未处理',
          color: '#b07a4a',
          tip: '从没下发过处理，第一次需要人诊断或推进',
        },
        {
          n: Number(row.review_followup || 0),
          label: '待跟进',
          color: 'var(--o)',
          tip: '下发过处理，又回到人工环节，等你继续',
        },
        {
          n: Number(row.review_queued || 0),
          label: '待下发',
          color: 'var(--p)',
          tip: '已裁决或已选动作，等待下发执行',
        },
      ],
      [
        {
          n: Number(row.review_processing || 0),
          label: 'AI处理中',
          color: 'var(--b)',
          tip: '已下发执行机，等回执',
        },
        { n: closed, label: '已闭环', color: 'var(--g)', tip: '经过审核/下发处理流程后结束' },
        {
          n: Number(row.review_skipped || 0),
          label: '无需处理',
          color: 'var(--t2)',
          tip: '判定为已知BUG/已知非BUG，从一开始就不需要处理',
        },
      ],
    ],
    tail,
  );
}

export function clusterIpDisplay(row: TestclawResultRow): string {
  return row.cluster_ip || row.manage_ip || row.env_name || row.display_name || '-';
}

export function formatReportTime(row: TestclawResultRow): string {
  if (row.report_time) return new Date(row.report_time).toLocaleString('zh-CN');
  if (row.create_time) return new Date(row.create_time).toLocaleString('zh-CN');
  return '-';
}

export function thSessionUrl(
  threadId: string,
  loc: { origin: string; pathname: string } = {
    origin: typeof location !== 'undefined' ? location.origin : '',
    pathname: typeof location !== 'undefined' ? location.pathname : '/',
  },
): string {
  const q = new URLSearchParams({ tab: 'runtime', thread: threadId });
  return `${loc.origin}${loc.pathname}${THREAD_BASE_HASH}?${q.toString()}`;
}
