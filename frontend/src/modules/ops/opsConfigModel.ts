/**
 * 环境运维页「运维配置」标签纯逻辑（移植自 Web_UI/pages/ops.js 运维总览部分）。
 *
 * 职责：环境列表与 env-stats 合并、列表列文案/颜色、AI 巡检按钮三态与 legacy 提示、
 * cron 状态与弹窗载荷推导、开关保存载荷与失败文案、分组维度聚合/排序、快捷筛选与分页。
 * 数据来源：getOpsEnvList / getTestclawEnvCrons / getTestclawEnvStats（由组件加载后传入）。
 * 口径：保持旧运维总览 SmartTable + DataView/GroupView 的文案、颜色、交互与错误提示。
 */
import type {
  OpsEnvRow,
  TestclawEnvCronRow,
  TestclawEnvCrondsResponse,
  TestclawEnvStatRow,
} from '../../api/ops';
import { cronFieldOf, cronToDesc } from './opsCronModel';
import type { CronField, CronOpenPayload } from './opsCronModel';

export const OPS_OVERVIEW_PAGE_SIZE = 20;
export const DEFAULT_CRON = '0 3 * * *';
export const GROUP_DIMS_STORAGE_KEY = 'ops_overview_group_dimensions';
export const CRON_NOT_STARTED_TOAST = '该巡检功能未启动，请先在「配置」列开启';
export const TOGGLE_FAILED_PREFIX = '切换配置失败：';
export const LEGACY_AI_HINT = 'TestClaw / CSC(SSH) 通道已下线，这些开关不再触发巡检，请改用 CSC-Codex';
export const FALLBACK_HTTP_STATUS_MESSAGE = 'HTTP status';

export type ConfigViewMode = 'list' | 'group';

export type ToggleField =
  | 'collect_enabled'
  | 'inspect_enabled'
  | 'notify_enabled'
  | 'testclaw_stability_enabled'
  | 'testclaw_reliability_enabled'
  | 'csc_stability_enabled'
  | 'csc_reliability_enabled'
  | 'csc_codex_stability_enabled'
  | 'csc_codex_reliability_enabled';

export type AiTypeKey = 'stability' | 'reliability';
export type AiChannelKey = 'csc_codex' | 'testclaw' | 'csc';
export type GroupDimKey = 'user_info' | 'version' | 'group_info' | 'last_result';
export type QuickFilterKey = 'product' | 'group_info' | 'last_result';
export type LastResult = '成功' | '异常' | '未进行';

/** 合并 env-stats 后的列表行（保留原始环境字段）。 */
export interface OpsConfigRow extends OpsEnvRow {
  last_result: LastResult;
  suspected_bug: number;
  known_bug: number;
  pending: number;
}

export interface QuickFilters {
  product: string;
  group_info: string;
  last_result: string;
}

export type EnvCronEntry = Partial<Record<CronField, string | null>>;
export type EnvCronMap = Record<string, EnvCronEntry>;

export interface CronBundle {
  defaultCron: string;
  map: EnvCronMap;
}

export interface ToggleResponseLike {
  success?: boolean;
  updated?: number;
  error?: string;
  message?: string;
}

// ==================== 加载合并 ====================

function normalizeCronEntry(row: TestclawEnvCronRow): EnvCronEntry {
  return {
    stability_cron: row.stability_cron || null,
    reliability_cron: row.reliability_cron || null,
    csc_stability_cron: row.csc_stability_cron || null,
    csc_reliability_cron: row.csc_reliability_cron || null,
    csc_codex_stability_cron: row.csc_codex_stability_cron || null,
    csc_codex_reliability_cron: row.csc_codex_reliability_cron || null,
  };
}

/** crons 响应 → 默认 cron + 以 env_key（缺省 env_ip）为键的 cron 表。 */
export function normalizeCronBundle(response: TestclawEnvCrondsResponse | null | undefined): CronBundle {
  if (!response || response.success === false) {
    return { defaultCron: DEFAULT_CRON, map: {} };
  }
  const map: EnvCronMap = {};
  for (const row of response.data ?? []) {
    const key = row.env_key || row.env_ip;
    if (!key) continue;
    map[key] = normalizeCronEntry(row);
  }
  return { defaultCron: response.defaultCron || DEFAULT_CRON, map };
}

/** 环境列表 + env-stats 合并：completed→成功、其它 truthy→异常、空→未进行。 */
export function mergeEnvStats(envs: OpsEnvRow[], stats: TestclawEnvStatRow[]): OpsConfigRow[] {
  return envs.map((env) => {
    const stat: TestclawEnvStatRow = stats.find((item) => item.cluster_ip === env.cluster_ip) ?? {};
    const status = typeof stat.status === 'string' ? stat.status : '';
    const lastResult: LastResult = status === 'completed' ? '成功' : status ? '异常' : '未进行';
    return {
      ...env,
      last_result: lastResult,
      suspected_bug: stat.suspected_bug || 0,
      known_bug: stat.bug || 0,
      pending: stat.pending || 0,
    };
  });
}

// ==================== 行展示 ====================

export function envIdOf(row: OpsEnvRow): string {
  return row.env_key || row.cluster_ip || '';
}

export function rowKeyOf(row: OpsEnvRow): string {
  return envIdOf(row) || `env-${String(row.env_id ?? row.id ?? '')}`;
}

export function isSingleEnv(row: OpsEnvRow): boolean {
  return row.env_type === 'SINGLE'
    || (!row.cluster_ip && !!row.env_key && String(row.env_key).startsWith('single-'));
}

export function singleDisplayOf(row: OpsEnvRow): string {
  return row.display_name
    || row.manage_ip
    || row.env_name
    || (isSingleEnv(row) ? `单节点 #${row.env_id || '-'}` : '-');
}

export function envDisplayIp(row: OpsEnvRow): string {
  return row.cluster_ip || (isSingleEnv(row) ? singleDisplayOf(row) : '-');
}

export function productText(row: OpsEnvRow): string {
  return (row.product || '').toUpperCase() || '-';
}

export function productColor(row: OpsEnvRow): string {
  return (row.product || '').toLowerCase() === 'scp' ? 'var(--p)' : 'var(--g)';
}

export function groupInfoText(row: OpsEnvRow): string {
  return row.group_info || '未配置';
}

export function groupInfoColorValue(value: string): string {
  if (value === '稳定性') return '#4f8fcf';
  if (value === '可靠性') return '#06b6d4';
  return 'var(--t2)';
}

export function groupInfoColor(row: OpsEnvRow): string {
  return groupInfoColorValue(groupInfoText(row));
}

export function lastResultOf(row: OpsEnvRow): LastResult {
  const value = row.last_result;
  return value === '成功' || value === '异常' ? value : '未进行';
}

export function lastResultColorOf(result: string): string {
  if (result === '成功') return 'var(--g)';
  if (result === '异常') return 'var(--r)';
  return 'var(--t2)';
}

export function suspectedBugColor(value: number): string {
  return value > 0 ? 'var(--r)' : 'var(--t2)';
}

export function knownBugColor(value: number): string {
  return value > 0 ? 'var(--o)' : 'var(--t2)';
}

export function pendingColor(value: number): string {
  return value > 0 ? 'var(--o)' : 'var(--t2)';
}

export function findRowByEnvId<T extends OpsEnvRow>(rows: T[], envId: string): T | undefined {
  return rows.find((row) => (!!row.env_key && row.env_key === envId) || row.cluster_ip === envId);
}

// ==================== AI 巡检按钮 / 浮层 ====================

export function isScpRow(row: OpsEnvRow): boolean {
  return (row.product || '').toLowerCase() === 'scp';
}

export function isFlagEnabled(row: OpsEnvRow | null | undefined, field: ToggleField): boolean {
  if (!row) return false;
  const value: unknown = row[field];
  return value === 1 || value === true;
}

export interface AiButtonState {
  isScp: boolean;
  codexStability: boolean;
  codexReliability: boolean;
  legacyLabels: string[];
  enabledLabels: string[];
  tone: 'enabled' | 'legacy' | 'idle';
  suffix: string;
  text: string;
  title: string;
}

/** AI 巡检按钮三态：启用绿 / 仅 legacy 橙（带旧提示）/ 均未启用灰。 */
export function describeAiButton(row: OpsEnvRow): AiButtonState {
  const codexStability = isFlagEnabled(row, 'csc_codex_stability_enabled');
  const codexReliability = isFlagEnabled(row, 'csc_codex_reliability_enabled');
  const legacyLabels: string[] = [];
  if (isFlagEnabled(row, 'testclaw_stability_enabled')) legacyLabels.push('TestClaw稳定性');
  if (isFlagEnabled(row, 'csc_stability_enabled')) legacyLabels.push('CSC稳定性');
  if (isFlagEnabled(row, 'testclaw_reliability_enabled')) legacyLabels.push('TestClaw可靠性');
  if (isFlagEnabled(row, 'csc_reliability_enabled')) legacyLabels.push('CSC可靠性');
  const enabledLabels: string[] = [];
  if (codexStability) enabledLabels.push('CSC-Codex稳定性');
  if (codexReliability) enabledLabels.push('CSC-Codex可靠性');
  const enabled = codexStability || codexReliability;
  const suffix = enabledLabels.length
    ? `(${enabledLabels.join('/')})`
    : legacyLabels.length
      ? `(旧通道已停用:${legacyLabels.join('/')})`
      : '';
  return {
    isScp: isScpRow(row),
    codexStability,
    codexReliability,
    legacyLabels,
    enabledLabels,
    tone: enabled ? 'enabled' : legacyLabels.length ? 'legacy' : 'idle',
    suffix,
    text: `AI巡检${suffix}`,
    title: legacyLabels.length ? LEGACY_AI_HINT : '',
  };
}

const ACTION_BTN_BASE: Record<string, string> = {
  padding: '4px 8px',
  fontSize: '11px',
};

export function switchButtonStyle(enabled: boolean): Record<string, string> {
  return enabled
    ? { ...ACTION_BTN_BASE, background: 'rgba(16,185,129,0.15)', color: 'var(--g)' }
    : { ...ACTION_BTN_BASE, color: 'var(--t2)' };
}

export function aiButtonStyle(state: AiButtonState): Record<string, string> {
  if (state.tone === 'enabled') {
    return { ...ACTION_BTN_BASE, background: 'rgba(16,185,129,0.15)', color: 'var(--g)' };
  }
  if (state.tone === 'legacy') {
    return { ...ACTION_BTN_BASE, background: 'rgba(245,158,11,0.15)', color: '#f59e0b' };
  }
  return { ...ACTION_BTN_BASE, color: 'var(--t2)' };
}

export function cronButtonStyle(display: string): Record<string, string> {
  return {
    ...ACTION_BTN_BASE,
    color: display === '未启动' ? 'var(--t2)' : 'var(--c)',
  };
}

export function promptButtonStyle(): Record<string, string> {
  return { ...ACTION_BTN_BASE, color: 'var(--t2)' };
}

export function aiChannelField(channel: AiChannelKey, type: AiTypeKey): ToggleField {
  const isStab = type === 'stability';
  if (channel === 'testclaw') {
    return isStab ? 'testclaw_stability_enabled' : 'testclaw_reliability_enabled';
  }
  if (channel === 'csc') {
    return isStab ? 'csc_stability_enabled' : 'csc_reliability_enabled';
  }
  return isStab ? 'csc_codex_stability_enabled' : 'csc_codex_reliability_enabled';
}

export function aiChannelTitle(channel: AiChannelKey): string {
  if (channel === 'csc_codex') return '☁️ CSC-Codex';
  if (channel === 'testclaw') return '⏰ TestClaw（已下线）';
  return '🖥️ CSC（SSH，已下线）';
}

export interface AiTypeOption {
  key: AiTypeKey;
  label: string;
}

export function aiTypeOptions(isScp: boolean): AiTypeOption[] {
  if (isScp) return [{ key: 'stability', label: '稳定性' }];
  return [
    { key: 'stability', label: '稳定性' },
    { key: 'reliability', label: '可靠性' },
  ];
}

export function isAiTypeEnabled(
  row: OpsEnvRow | null | undefined,
  channel: AiChannelKey,
  type: AiTypeKey,
): boolean {
  if (!row) return false;
  return isFlagEnabled(row, aiChannelField(channel, type));
}

export interface AiChannelSummary {
  count: number;
  labels: string[];
}

/** 某个通道下已启用的类型摘要（SCP 仅稳定性）。 */
export function describeAiChannel(
  row: OpsEnvRow | null | undefined,
  channel: AiChannelKey,
  isScp: boolean,
): AiChannelSummary {
  if (!row) return { count: 0, labels: [] };
  const labels: string[] = [];
  for (const option of aiTypeOptions(isScp)) {
    if (isAiTypeEnabled(row, channel, option.key)) labels.push(option.label);
  }
  return { count: labels.length, labels };
}

/** 通道项后缀（旧实现含前导空格）。 */
export function aiChannelSuffix(summary: AiChannelSummary): string {
  return summary.count ? ` (${summary.labels.join('/')})` : '';
}

// ==================== cron ====================

export interface CronInfo {
  enabled: boolean;
  isScp: boolean;
  codexStability: boolean;
  codexReliability: boolean;
  testType: string;
  cronKey: CronField;
  rawCron: string | null;
  effectiveCron: string | null;
  display: string;
  active: boolean;
}

export function cronMapEntry(cronMap: EnvCronMap, row: OpsEnvRow): EnvCronEntry {
  const envId = envIdOf(row);
  return cronMap[envId] || (row.cluster_ip ? cronMap[row.cluster_ip] : undefined) || {};
}

/** 行开关 + cron 表 → 定时按钮展示与弹窗目标（stab 优先，SCP 仅稳定性）。 */
export function resolveCronInfo(row: OpsEnvRow, cronMap: EnvCronMap, defaultCron: string): CronInfo {
  const codexStability = isFlagEnabled(row, 'csc_codex_stability_enabled');
  const codexReliability = isFlagEnabled(row, 'csc_codex_reliability_enabled');
  const isScp = isScpRow(row);
  const enabled = codexStability || codexReliability;
  let testType = '';
  if (codexStability) testType = 'csc-codex-stab';
  else if (!isScp && codexReliability) testType = 'csc-codex-reli';
  const cronKey: CronField = testType
    ? cronFieldOf(testType)
    : codexReliability
      ? 'csc_codex_reliability_cron'
      : 'csc_codex_stability_cron';
  const entry = cronMapEntry(cronMap, row);
  const rawCron = enabled ? entry[cronKey] || null : null;
  const effectiveCron = rawCron || (enabled ? defaultCron : null);
  const display = effectiveCron ? cronToDesc(effectiveCron) : '未启动';
  return {
    enabled,
    isScp,
    codexStability,
    codexReliability,
    testType,
    cronKey,
    rawCron,
    effectiveCron,
    display,
    active: display !== '未启动',
  };
}

function resolveCronDisplayIp(row: OpsEnvRow, envId: string): string {
  if (row.cluster_ip) return row.cluster_ip;
  if (row.env_type === 'SINGLE') {
    return row.display_name
      || row.manage_ip
      || row.env_name
      || `单节点 #${row.env_id || '-'}`;
  }
  return envId;
}

/** 定时弹窗打开载荷；两个 codex 开关均未开启时返回 null（不下发）。 */
export function buildCronOpenPayload(
  row: OpsEnvRow,
  cronMap: EnvCronMap,
  defaultCron: string,
): CronOpenPayload | null {
  const info = resolveCronInfo(row, cronMap, defaultCron);
  if (!info.enabled) return null;
  const envId = envIdOf(row);
  const entry = cronMapEntry(cronMap, row);
  return {
    envId,
    displayIp: resolveCronDisplayIp(row, envId),
    testType: info.testType,
    cronKey: info.cronKey,
    defaultCron,
    cronExpr: entry[info.cronKey] || null,
  };
}

export interface CronSavedPayload {
  envId: string;
  cronKey: CronField;
  cron: string | null;
}

/** 定时保存回写：返回新 cron 表（浅拷贝，供 shallowRef 整块替换）。 */
export function applyCronSaved(cronMap: EnvCronMap, payload: CronSavedPayload): EnvCronMap {
  const prev = cronMap[payload.envId] || {};
  return {
    ...cronMap,
    [payload.envId]: { ...prev, [payload.cronKey]: payload.cron },
  };
}

// ==================== 开关保存 ====================

/** 关闭开关时需要清空 cron 缓存的字段映射（旧 cronClearMap 逐字）。 */
export function cronClearField(field: ToggleField): CronField | null {
  const map: Partial<Record<ToggleField, CronField>> = {
    testclaw_stability_enabled: 'stability_cron',
    testclaw_reliability_enabled: 'reliability_cron',
    csc_stability_enabled: 'csc_stability_cron',
    csc_reliability_enabled: 'csc_reliability_cron',
    csc_codex_stability_enabled: 'csc_codex_stability_cron',
    csc_codex_reliability_enabled: 'csc_codex_reliability_cron',
  };
  return map[field] ?? null;
}

/** 开关保存载荷：env_key/env_ip 兜底来自 cluster-<ip>，其余键沿用旧实现只带当前字段。 */
export function buildTogglePayload(
  envId: string,
  field: ToggleField,
  value: number,
  env?: OpsEnvRow | null,
): Record<string, unknown> {
  const rawId = envId || '';
  const envKey = env?.env_key || (rawId.startsWith('cluster-') ? rawId : '');
  const clusterIp = env?.cluster_ip || (rawId.startsWith('cluster-') ? rawId.slice('cluster-'.length) : rawId);
  return {
    env_key: envKey || undefined,
    env_ip: clusterIp || undefined,
    [field]: value,
  };
}

export function applyToggleToRows(
  rows: OpsConfigRow[],
  envId: string,
  field: ToggleField,
  value: number,
): OpsConfigRow[] {
  return rows.map((row) => (
    (!!row.env_key && row.env_key === envId) || row.cluster_ip === envId
      ? { ...row, [field]: value }
      : row
  ));
}

export function clearCronCache(
  cronMap: EnvCronMap,
  cacheKey: string,
  field: ToggleField,
): EnvCronMap {
  const cronField = cronClearField(field);
  if (!cronField || !cacheKey || !cronMap[cacheKey]) return cronMap;
  return {
    ...cronMap,
    [cacheKey]: { ...cronMap[cacheKey], [cronField]: null },
  };
}

export function toggleFailureMessage(response: ToggleResponseLike): string {
  return response.error || response.message || FALLBACK_HTTP_STATUS_MESSAGE;
}

export function toggleErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ==================== 快捷筛选 / 分页 / 汇总 ====================

export const QUICK_FILTER_KEYS: readonly QuickFilterKey[] = ['product', 'group_info', 'last_result'];

export const QUICK_FILTER_ALL_LABELS: Record<QuickFilterKey, string> = {
  product: '全部产品',
  group_info: '全部巡检类型',
  last_result: '全部执行结果',
};

export const QUICK_FILTER_ARIA_LABELS: Record<QuickFilterKey, string> = {
  product: '按产品筛选',
  group_info: '按巡检类型筛选',
  last_result: '按最近执行筛选',
};

export function emptyQuickFilters(): QuickFilters {
  return { product: '', group_info: '', last_result: '' };
}

export function quickFilterValue(row: OpsConfigRow, key: QuickFilterKey): string {
  if (key === 'product') return row.product || '';
  if (key === 'group_info') return row.group_info || '未配置';
  return lastResultOf(row);
}

export function quickFilterOptions(rows: OpsConfigRow[], key: QuickFilterKey): string[] {
  const values = new Set<string>();
  for (const row of rows) {
    const value = quickFilterValue(row, key);
    if (value && value !== '-') values.add(value);
  }
  return Array.from(values).sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
}

export function filterRows(rows: OpsConfigRow[], filters: QuickFilters): OpsConfigRow[] {
  return rows.filter((row) => QUICK_FILTER_KEYS.every(
    (key) => !filters[key] || quickFilterValue(row, key) === filters[key],
  ));
}

export function pageCount(total: number, pageSize: number = OPS_OVERVIEW_PAGE_SIZE): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

export function paginateRows<T>(
  rows: T[],
  page: number,
  pageSize: number = OPS_OVERVIEW_PAGE_SIZE,
): T[] {
  const safePage = Math.max(1, Math.floor(page) || 1);
  const start = (safePage - 1) * pageSize;
  return rows.slice(start, start + pageSize);
}

export interface OpsConfigSummary {
  total: number;
  success: number;
  abnormal: number;
  pending: number;
}

export function summarizeRows(rows: OpsConfigRow[]): OpsConfigSummary {
  let success = 0;
  let abnormal = 0;
  let pending = 0;
  for (const row of rows) {
    const result = lastResultOf(row);
    if (result === '成功') success += 1;
    else if (result === '异常') abnormal += 1;
    else pending += 1;
  }
  return { total: rows.length, success, abnormal, pending };
}

export function nextViewMode(mode: ConfigViewMode): ConfigViewMode {
  return mode === 'list' ? 'group' : 'list';
}

export function viewToggleLabel(mode: ConfigViewMode): string {
  return mode === 'list' ? '🗂️ 分组' : '📋 列表';
}

// ==================== 分组 ====================

export interface GroupDimension {
  key: GroupDimKey;
  label: string;
  getValue(row: OpsConfigRow): string;
}

export const OPS_CONFIG_GROUP_DIMS: readonly GroupDimension[] = [
  {
    key: 'user_info',
    label: '使用人',
    getValue: (row) => row.user_info || '无',
  },
  {
    key: 'version',
    label: '版本',
    getValue: (row) => {
      const match = (row.version || '').match(/(\d+\.\d+\.\d+)/);
      return match ? match[1] : row.version || '未知版本';
    },
  },
  {
    key: 'group_info',
    label: '巡检类型',
    getValue: (row) => row.group_info || '未配置',
  },
  {
    key: 'last_result',
    label: '最近执行',
    getValue: (row) => lastResultOf(row),
  },
];

export const DEFAULT_GROUP_DIMENSIONS: readonly GroupDimKey[] = ['user_info'];

export function isGroupDimKey(value: unknown): value is GroupDimKey {
  return typeof value === 'string' && OPS_CONFIG_GROUP_DIMS.some((dim) => dim.key === value);
}

export function normalizeGroupDimensions(raw: unknown): GroupDimKey[] {
  if (!Array.isArray(raw)) return [...DEFAULT_GROUP_DIMENSIONS];
  return raw.filter(isGroupDimKey);
}

export function groupDimensionOf(key: GroupDimKey): GroupDimension {
  return OPS_CONFIG_GROUP_DIMS.find((dim) => dim.key === key) ?? OPS_CONFIG_GROUP_DIMS[0];
}

export function groupDisplayParts(row: OpsConfigRow, dims: GroupDimKey[]): string[] {
  return dims.map((dim) => groupDimensionOf(dim).getValue(row));
}

export function groupKeyOf(row: OpsConfigRow, dims: GroupDimKey[]): string {
  return groupDisplayParts(row, dims).join('||');
}

export function toggleGroupDimension(selected: GroupDimKey[], key: GroupDimKey): GroupDimKey[] {
  return selected.includes(key)
    ? selected.filter((item) => item !== key)
    : [...selected, key];
}

export interface OpsConfigGroup {
  key: string;
  dims: GroupDimKey[];
  displayParts: string[];
  items: OpsConfigRow[];
  successCount: number;
  abnormalCount: number;
  pendingCount: number;
}

function compareGroupParts(a: OpsConfigGroup, b: OpsConfigGroup, dims: GroupDimKey[]): number {
  for (let i = 0; i < dims.length; i += 1) {
    const dim = dims[i];
    let diff: number;
    if (dim === 'version') {
      const va = a.displayParts[i] === '未知版本' ? '' : a.displayParts[i];
      const vb = b.displayParts[i] === '未知版本' ? '' : b.displayParts[i];
      diff = vb.localeCompare(va, undefined, { numeric: true });
    } else {
      diff = a.displayParts[i].localeCompare(b.displayParts[i], undefined, { numeric: true });
    }
    if (diff !== 0) return diff;
  }
  return 0;
}

export function buildGroups(rows: OpsConfigRow[], dims: GroupDimKey[]): OpsConfigGroup[] {
  if (dims.length === 0) return [];
  const map = new Map<string, OpsConfigGroup>();
  for (const row of rows) {
    const displayParts = groupDisplayParts(row, dims);
    const key = displayParts.join('||');
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        dims: [...dims],
        displayParts,
        items: [],
        successCount: 0,
        abnormalCount: 0,
        pendingCount: 0,
      };
      map.set(key, group);
    }
    group.items.push(row);
    const result = lastResultOf(row);
    if (result === '成功') group.successCount += 1;
    else if (result === '异常') group.abnormalCount += 1;
    else group.pendingCount += 1;
  }
  const groups = Array.from(map.values());
  groups.sort((a, b) => compareGroupParts(a, b, dims));
  return groups;
}

export function groupDimValueColor(dim: GroupDimKey, value: string): string {
  if (dim === 'group_info') return groupInfoColorValue(value);
  if (dim === 'last_result') return lastResultColorOf(value);
  return 'var(--t)';
}

export interface GroupHeaderPart {
  key: GroupDimKey;
  label: string;
  value: string;
  color: string;
}

export function groupHeaderParts(group: OpsConfigGroup): GroupHeaderPart[] {
  return group.dims.map((dimKey, index) => {
    const value = group.displayParts[index];
    return {
      key: dimKey,
      label: groupDimensionOf(dimKey).label,
      value,
      color: groupDimValueColor(dimKey, value),
    };
  });
}

export function loadGroupDimensions(storage: Pick<Storage, 'getItem'> | null): GroupDimKey[] {
  if (!storage) return [...DEFAULT_GROUP_DIMENSIONS];
  try {
    const raw = storage.getItem(GROUP_DIMS_STORAGE_KEY);
    if (!raw) return [...DEFAULT_GROUP_DIMENSIONS];
    return normalizeGroupDimensions(JSON.parse(raw) as unknown);
  } catch {
    return [...DEFAULT_GROUP_DIMENSIONS];
  }
}

export function saveGroupDimensions(
  storage: Pick<Storage, 'setItem'> | null,
  dims: GroupDimKey[],
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(GROUP_DIMS_STORAGE_KEY, JSON.stringify(dims));
    return true;
  } catch {
    return false;
  }
}
