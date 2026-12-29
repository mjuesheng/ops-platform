/**
 * opsCollectModel.ts — 运维页「环境配置 / 已采集日志 / 采集记录 / 采集详情」弹窗纯逻辑。
 * 数据来源：api/ops.ts（getCollectEnvConfigRaw、saveCollectEnvConfigs、getCollectLogsByEnv、
 * getAllCollectLogsRaw、triggerCollect、getOpsEnvList）；旧实现见 Web_UI/pages/ops.js 3358-3897。
 * 口径：保留旧备注文案、状态映射、core_files JSON 解析规则、表单校验与 toast 文案。
 */
import type { CollectEnvConfigRow, CollectLogRow, OpsEnvRow } from '../../api/ops';

export const COLLECT_CONFIG_PAGE_SIZE = 50;
export const COLLECT_LOGS_PAGE_SIZE = 20;
export const COPY_SUCCESS_MESSAGE = '链接已复制到剪贴板';
export const COPY_MANUAL_MESSAGE = '复制失败，请手动复制';

export type CollectToggleKey = 'collect_enabled' | 'inspect_enabled' | 'notify_enabled';

export interface CollectToggleState {
  collect_enabled: boolean;
  inspect_enabled: boolean;
  notify_enabled: boolean;
}

export type CollectConfigPayloadItem = {
  env_ip: string;
  collect_enabled: number;
  inspect_enabled: number;
  notify_enabled: number;
};

export interface CollectConfigFilters {
  env_ip: string;
  product_type: string;
  version: string;
  remarks: string;
}

export type CollectConfigSortKey = 'env_ip' | 'product_type' | 'version' | 'ssh_port';
export type CollectConfigSortOrder = 'asc' | 'desc';

export interface PageResult<T> {
  rows: T[];
  page: number;
  totalPages: number;
  total: number;
}

export interface CollectStatusDisplay {
  text: string;
  color: string;
}

export interface CollectedCoreFilesSummary {
  text: string;
  color: string;
  title: string;
}

export interface LogCoreFilesSummary {
  kind: 'detail' | 'has' | 'none';
  count: number;
  text: string;
  color: string;
}

export interface CoreFileEntry {
  key: string;
  filename: string;
  hostname: string;
  typeLabel: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function collectErrorMessage(error: unknown): string {
  return errorMessage(error);
}

const pad2 = (value: number): string => String(value).padStart(2, '0');

/** 与旧 initOps.formatDateTime 一致：yyyy-MM-ddTHH:mm。 */
export function formatDateTimeLocal(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 默认采集区间：昨天同刻 → 现在。 */
export function defaultCollectRange(now: Date = new Date()): { start: string; end: string } {
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  return {
    start: formatDateTimeLocal(yesterday),
    end: formatDateTimeLocal(now),
  };
}

export function formatCollectTime(value?: string | null): string {
  if (!value) return '-';
  return new Date(value).toLocaleString('zh-CN');
}

/** 密码是否无效（旧口径：空 / '(未找到密码)' / '(获取失败)'）。 */
export function isCollectPasswordInvalid(password?: string | null): boolean {
  return !password || password === '(未找到密码)' || password === '(获取失败)';
}

/** 环境配置备注：密码无效、collect_error、今日采集失败用全角分号拼接。 */
export function buildCollectRemarks(
  row: Pick<CollectEnvConfigRow, 'password' | 'collect_error' | 'last_collect_status'>,
): string {
  const remarks: string[] = [];
  if (isCollectPasswordInvalid(row.password)) remarks.push('密码获取失败');
  if (row.collect_error) remarks.push(String(row.collect_error));
  if (row.last_collect_status === 'failed') remarks.push('今日采集失败');
  return remarks.length ? remarks.join('；') : '-';
}

export function getCollectRemarkColor(
  row: Pick<CollectEnvConfigRow, 'password' | 'collect_error' | 'last_collect_status'>,
): string {
  if (
    isCollectPasswordInvalid(row.password) ||
    row.collect_error ||
    row.last_collect_status === 'failed'
  ) {
    return 'var(--r)';
  }
  return 'var(--t2)';
}

export function collectProductTypeDisplay(productType?: string | null): { text: string; color: string } {
  return {
    text: (productType || 'hci').toUpperCase(),
    color: productType === 'scp' ? 'var(--p)' : 'var(--g)',
  };
}

/** 已采集日志 / 采集记录列表的状态展示。 */
export function collectStatusDisplay(status?: string | null): CollectStatusDisplay {
  switch (status) {
    case 'success':
      return { text: '✓ 成功', color: 'var(--g)' };
    case 'failed':
      return { text: '✗ 失败', color: 'var(--r)' };
    case 'timeout':
      return { text: '⏱ 超时', color: 'var(--y)' };
    case 'running':
      return { text: '⏳ 进行中', color: 'var(--c)' };
    default:
      return { text: status || '-', color: 'var(--t2)' };
  }
}

/** 详情弹窗的状态展示（旧口径只有成功 / 失败 / 进行中）。 */
export function collectDetailStatusDisplay(status?: string | null): CollectStatusDisplay {
  if (status === 'success') return { text: '成功', color: 'var(--g)' };
  if (status === 'failed') return { text: '失败', color: 'var(--r)' };
  return { text: '进行中', color: 'var(--c)' };
}

function parseCoreFilesRaw(raw: unknown): unknown {
  if (typeof raw === 'string') return JSON.parse(raw || '[]');
  return raw;
}

function coreFileName(item: unknown): string {
  if (typeof item === 'string') return item;
  if (isRecord(item) && typeof item.filename === 'string') return item.filename;
  return String(item ?? '');
}

/** 解析 core_files：数组或 { app_core, kernel_core } 对象，返回文件名称数组；不匹配返回 null。 */
function extractCoreFileNames(parsed: unknown): string[] | null {
  if (Array.isArray(parsed)) return parsed.map(coreFileName);
  if (!isRecord(parsed)) return null;
  const appFiles = parsed.app_core;
  const kernelFiles = parsed.kernel_core;
  if (!appFiles && !kernelFiles) return null;
  const names: string[] = [];
  for (const group of [appFiles, kernelFiles]) {
    if (!isRecord(group)) continue;
    for (const list of Object.values(group)) {
      if (Array.isArray(list)) names.push(...list.map(coreFileName));
    }
  }
  return names;
}

function collectTypesFallback(
  row: Pick<CollectLogRow, 'collect_core' | 'collect_kernel_core'>,
  color: string,
): CollectedCoreFilesSummary | null {
  const parts: string[] = [];
  if (row.collect_core) parts.push('应用');
  if (row.collect_kernel_core) parts.push('内核');
  if (!parts.length) return null;
  return { text: `${parts.join(',')}core`, color, title: '' };
}

const EMPTY_COLLECTED_CORE: CollectedCoreFilesSummary = { text: '-', color: '', title: '' };

/** 已采集日志弹窗的 Core文件 单元格。 */
export function summarizeCollectedCoreFiles(
  row: Pick<CollectLogRow, 'core_files' | 'collect_core' | 'collect_kernel_core'>,
): CollectedCoreFilesSummary {
  const fallback = collectTypesFallback(row, 'var(--c)');
  if (row.core_files) {
    try {
      const names = extractCoreFileNames(parseCoreFilesRaw(row.core_files));
      if (names && names.length > 0) {
        const display = names.slice(0, 3).join(', ');
        const remaining = names.length - 3;
        return {
          text: `${display}${remaining > 0 ? `...(+${remaining})` : ''}`,
          title: names.join('\n'),
          color: 'var(--c)',
        };
      }
    } catch {
      // 解析失败回落到采集专项标记，与旧实现一致
    }
  }
  return fallback || EMPTY_COLLECTED_CORE;
}

const EMPTY_LOG_CORE: LogCoreFilesSummary = { kind: 'none', count: 0, text: '-', color: '' };

/** 采集记录列表的 Core文件 单元格：有明细给可点击数量，否则按专项标记给「有core」。 */
export function summarizeLogCoreFiles(
  row: Pick<CollectLogRow, 'core_files' | 'collect_core' | 'collect_kernel_core'>,
): LogCoreFilesSummary {
  if (row.core_files) {
    try {
      const names = extractCoreFileNames(parseCoreFilesRaw(row.core_files));
      if (names && names.length > 0) {
        return { kind: 'detail', count: names.length, text: `${names.length}个core`, color: 'var(--c)' };
      }
    } catch {
      // 解析失败回落「有core」
    }
  }
  if (row.collect_core || row.collect_kernel_core) {
    return { kind: 'has', count: 0, text: '有core', color: 'var(--y)' };
  }
  return EMPTY_LOG_CORE;
}

/** 详情弹窗的 Core 文件列表解析（异常返回空数组，不抛出）。 */
export function parseDetailCoreFiles(raw: unknown): CoreFileEntry[] {
  let parsed: unknown;
  try {
    parsed = parseCoreFilesRaw(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Map<string, number>();
  const entries: CoreFileEntry[] = [];
  for (const item of parsed) {
    if (!isRecord(item)) continue;
    const filename = typeof item.filename === 'string' ? item.filename : '';
    const hostname = typeof item.hostname === 'string' && item.hostname ? item.hostname : '-';
    const typeLabel = item.type === 'kernel' ? '内核' : '应用';
    const baseKey = `${filename}|${hostname}|${typeLabel}`;
    const count = seen.get(baseKey) ?? 0;
    seen.set(baseKey, count + 1);
    entries.push({ key: `${baseKey}|${count}`, filename, hostname, typeLabel });
  }
  return entries;
}

export function collectConfigRowKey(row: CollectEnvConfigRow): string {
  return row.env_key || row.env_ip || '';
}

export function buildCollectToggleState(rows: CollectEnvConfigRow[]): Record<string, CollectToggleState> {
  const state: Record<string, CollectToggleState> = {};
  for (const row of rows) {
    const key = collectConfigRowKey(row);
    if (!key) continue;
    state[key] = {
      collect_enabled: Boolean(row.collect_enabled),
      inspect_enabled: Boolean(row.inspect_enabled),
      notify_enabled: Boolean(row.notify_enabled),
    };
  }
  return state;
}

/** 构造保存 payload；未加载/未渲染的行沿用原开关值（旧 pick 逻辑）。 */
export function buildCollectConfigPayload(
  rows: CollectEnvConfigRow[],
  state: Record<string, CollectToggleState>,
): CollectConfigPayloadItem[] {
  return rows.map((row) => {
    const key = collectConfigRowKey(row);
    const current = key ? state[key] : undefined;
    return {
      env_ip: String(row.env_ip ?? ''),
      collect_enabled: (current ? current.collect_enabled : Boolean(row.collect_enabled)) ? 1 : 0,
      inspect_enabled: (current ? current.inspect_enabled : Boolean(row.inspect_enabled)) ? 1 : 0,
      notify_enabled: (current ? current.notify_enabled : Boolean(row.notify_enabled)) ? 1 : 0,
    };
  });
}

export function filterCollectConfigRows(
  rows: CollectEnvConfigRow[],
  filters: Partial<CollectConfigFilters>,
): CollectEnvConfigRow[] {
  const envIp = (filters.env_ip || '').trim().toLowerCase();
  const productType = (filters.product_type || '').trim().toLowerCase();
  const version = (filters.version || '').trim().toLowerCase();
  const remarks = (filters.remarks || '').trim().toLowerCase();
  return rows.filter((row) => {
    if (envIp && !String(row.env_ip || '').toLowerCase().includes(envIp)) return false;
    if (productType && !(row.product_type || 'hci').toLowerCase().includes(productType)) return false;
    if (version && !String(row.version || '').toLowerCase().includes(version)) return false;
    if (remarks && !buildCollectRemarks(row).toLowerCase().includes(remarks)) return false;
    return true;
  });
}

export function sortCollectConfigRows(
  rows: CollectEnvConfigRow[],
  key: CollectConfigSortKey | null,
  order: CollectConfigSortOrder,
): CollectEnvConfigRow[] {
  if (!key) return rows;
  const direction = order === 'desc' ? -1 : 1;
  if (key === 'ssh_port') {
    return [...rows].sort(
      (a, b) => (Number(a.ssh_port || 22) - Number(b.ssh_port || 22)) * direction,
    );
  }
  const valueOf = (row: CollectEnvConfigRow): string => {
    switch (key) {
      case 'env_ip':
        return String(row.env_ip || '');
      case 'product_type':
        return (row.product_type || 'hci').toUpperCase();
      case 'version':
        return String(row.version || '');
    }
  };
  return [...rows].sort((a, b) =>
    valueOf(a).localeCompare(valueOf(b), 'zh-CN', { numeric: true }) * direction,
  );
}

export function paginateRows<T>(rows: T[], page: number, pageSize: number): PageResult<T> {
  const size = pageSize > 0 ? pageSize : 1;
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / size));
  const requested = Number.isFinite(page) ? Math.floor(page) : 1;
  const safePage = Math.min(Math.max(1, requested), totalPages);
  const start = (safePage - 1) * size;
  return { rows: rows.slice(start, start + size), page: safePage, totalPages, total };
}

export function validateCollectForm(envIp: string, start: string, end: string): string | null {
  if (!String(envIp || '').trim()) return '请输入或选择环境IP';
  const startDate = String(start || '').replace('T', ' ');
  const endDate = String(end || '').replace('T', ' ');
  if (!startDate || !endDate) return '请选择开始时间和结束时间';
  if (startDate > endDate) return '开始时间不能大于结束时间';
  return null;
}

export function buildCollectTriggerPayload(envIp: string, start: string, end: string) {
  return {
    env_ip: String(envIp || '').trim(),
    start_date: String(start || '').replace('T', ' '),
    end_date: String(end || '').replace('T', ' '),
  };
}

export function extractCollectEnvIpOptions(rows: OpsEnvRow[]): string[] {
  const seen = new Set<string>();
  const options: string[] = [];
  for (const env of rows) {
    const ip = env.cluster_ip || env.manage_ip || '';
    if (ip && !seen.has(ip)) {
      seen.add(ip);
      options.push(ip);
    }
  }
  return options;
}

/** 详情查找：先查采集记录列表，再查当前已采集日志数据。 */
export function findCollectLogRecord(
  list: CollectLogRow[],
  collected: CollectLogRow[],
  id: number | string | undefined | null,
): CollectLogRow | null {
  if (id === undefined || id === null) return null;
  const match = (row: CollectLogRow): boolean =>
    row.id !== undefined && row.id !== null && String(row.id) === String(id);
  return list.find(match) || collected.find(match) || null;
}
