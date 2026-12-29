/**
 * opsImportModel.ts — 环境运维「从环境管理平台导入」弹窗纯逻辑。
 * 数据来源：/api/hardware/clusters/search、/api/environments/nodes、/api/environments/imported-nodes。
 * 口径：严格沿用旧 Web_UI/pages/ops.js 的筛选参数、选择 Map 语义（null=未指定，[]=全量，数组=子集）、
 * 节点默认勾选与导入 payload 结构、结果/错误提示文案；本文件不依赖 Vue 与 DOM。
 */
import type { ImportClusterRow, ImportNodeRow } from '../../api/ops';

/** 导入弹窗结果区状态，对应 #import-result 的 data-state */
export type ImportResultState = '' | 'success' | 'warning' | 'error';

/** 选择值：null 未指定节点范围；[] 全量；number[] 指定子集 */
export type ImportSelectionValue = number[] | null;

export type ImportSelectionMap = Map<string, ImportSelectionValue>;

export interface ImportFilterValues {
  keyword: string;
  userInfo: string;
  imported: string;
  group: string;
  purpose: string;
  status: string;
}

export const IMPORT_PAGE_SIZE = 20;

export const IMPORT_GROUP_OPTIONS = [
  '稳定性',
  '性能',
  '可靠性',
  '大集群',
  '兼容性',
  '计算&平台',
  '自动化',
];

export const IMPORT_STATUS_OPTIONS = [
  { label: '全部', value: '' },
  { label: '空闲', value: 'idle' },
  { label: '使用中', value: 'busy' },
  { label: '异常', value: 'warning' },
];

export const IMPORT_IMPORTED_OPTIONS = [
  { label: '全部', value: '' },
  { label: '未导入', value: 'no' },
  { label: '已导入', value: 'yes' },
];

export function createImportFilters(): ImportFilterValues {
  return { keyword: '', userInfo: '', imported: '', group: '', purpose: '', status: '' };
}

/** 环境键：env_key 优先，其次 cluster-{ip}，最后 single-{id} */
export function importEnvironmentKey(row: ImportClusterRow): string {
  if (row.env_key) return row.env_key;
  if (row.cluster_ip) return `cluster-${row.cluster_ip}`;
  if (row.id !== undefined && row.id !== null) return `single-${row.id}`;
  return '';
}

/** 环境显示名：cluster_ip > manage_ip > env_name > 环境键 > — */
export function importEnvironmentLabel(row: ImportClusterRow): string {
  return row.cluster_ip || row.manage_ip || row.env_name || importEnvironmentKey(row) || '—';
}

/** 集群状态中文映射：idle 空闲 / busy 使用中 / warning、error 异常 / 其它原样 */
export function importClusterStatusLabel(status?: string): string {
  const labels: Record<string, string> = {
    idle: '空闲',
    busy: '使用中',
    error: '异常',
    warning: '异常',
  };
  return (status && labels[status]) || status || '—';
}

/** 普通列文本：缺省回退 — */
export function importCellText(row: ImportClusterRow, key: string): string {
  const value = row[key];
  return value === undefined || value === null || value === '' ? '—' : String(value);
}

/** 构造搜索参数：keyword 小写 trim；各字段非空才传入 */
export function buildImportSearchQuery(filters: ImportFilterValues): Record<string, string> {
  const query: Record<string, string> = {};
  const keyword = filters.keyword.trim().toLowerCase();
  if (keyword) query.keyword = keyword;
  const userInfo = filters.userInfo.trim();
  if (userInfo) query.user_info = userInfo;
  const group = filters.group.trim();
  if (group) query.group_info = group;
  const purpose = filters.purpose.trim();
  if (purpose) query.purpose = purpose;
  const status = filters.status.trim();
  if (status) query.cluster_status = status;
  const imported = filters.imported.trim();
  if (imported) query.imported = imported;
  return query;
}

/** 本地再过滤：imported 与 keyword（匹配 cluster_ip/manage_ip/env_name，忽略大小写） */
export function filterImportClusters(
  rows: ImportClusterRow[],
  filters: ImportFilterValues,
): ImportClusterRow[] {
  const keyword = filters.keyword.trim().toLowerCase();
  const imported = filters.imported.trim();
  return rows.filter((row) => {
    if (imported && Boolean(row.exists) !== (imported === 'yes')) return false;
    if (!keyword) return true;
    return [row.cluster_ip, row.manage_ip, row.env_name].some((value) =>
      String(value || '').toLowerCase().includes(keyword),
    );
  });
}

/** 环境计数文案：`${PRODUCT} · N 个环境 · 未导入 M` + 已过滤提示 */
export function importCountText(params: {
  scope: string | null | undefined;
  rows: ImportClusterRow[];
  filteredProductCount: number;
}): string {
  const { scope, rows, filteredProductCount } = params;
  const imported = rows.filter((row) => row.exists).length;
  const filtered = filteredProductCount ? ` · 已过滤 ${filteredProductCount} 个非当前产品` : '';
  const count = `${rows.length} 个环境 · 未导入 ${rows.length - imported}${filtered}`;
  return scope ? `${scope.toUpperCase()} · ${count}` : count;
}

/** 自动过滤提示：`已自动过滤 N 个非当前产品环境（mix；当前产品 X）` */
export function importFilteredMessage(
  filteredCount: number,
  filteredProducts: Record<string, number> | undefined,
  scope: string | null | undefined,
): { message: string; state: ImportResultState } {
  const count = Number(filteredCount) || 0;
  if (!count) return { message: '', state: '' };
  const mix = Object.entries(filteredProducts || {})
    .map(([code, n]) => `${code === 'unknown' ? '未知' : code.toUpperCase()} ${n}`)
    .join('、');
  const detail = [mix, scope ? `当前产品 ${scope.toUpperCase()}` : ''].filter(Boolean).join('；');
  return {
    message: `已自动过滤 ${count} 个非当前产品环境${detail ? `（${detail}）` : ''}`,
    state: 'warning',
  };
}

/** 清理选择中已不在当前列表里的 key */
export function pruneImportSelection(selection: ImportSelectionMap, rows: ImportClusterRow[]): void {
  const keys = new Set(rows.map(importEnvironmentKey).filter(Boolean));
  for (const key of [...selection.keys()]) {
    if (!keys.has(key)) selection.delete(key);
  }
}

/** 单行勾选：勾上保留已有节点子集（已存在不改写），否则置 null；取消删除 */
export function setImportSelectionRow(
  selection: ImportSelectionMap,
  key: string,
  checked: boolean,
): void {
  if (!key) return;
  if (checked) {
    if (!selection.has(key)) selection.set(key, null);
  } else {
    selection.delete(key);
  }
}

/** 全选只作用于当前筛选结果 */
export function toggleImportSelectionAll(
  selection: ImportSelectionMap,
  rows: ImportClusterRow[],
  checked: boolean,
): void {
  for (const row of rows) {
    const key = importEnvironmentKey(row);
    if (!key) continue;
    if (checked) {
      if (!selection.has(key)) selection.set(key, null);
    } else {
      selection.delete(key);
    }
  }
}

/** 当前筛选结果中已被选中的行 */
export function selectedImportRows(
  rows: ImportClusterRow[],
  selection: ImportSelectionMap,
): ImportClusterRow[] {
  return rows.filter((row) => {
    const key = importEnvironmentKey(row);
    return Boolean(key) && selection.has(key);
  });
}

/** 表头全选复选框状态（仅看当前筛选结果） */
export function headerSelectionState(
  rows: ImportClusterRow[],
  selection: ImportSelectionMap,
): { checked: boolean; indeterminate: boolean } {
  const keys = rows.map(importEnvironmentKey).filter(Boolean);
  const selectedCount = keys.filter((key) => selection.has(key)).length;
  const checked = selectedCount > 0 && selectedCount === keys.length;
  return { checked, indeterminate: selectedCount > 0 && !checked };
}

/** 「移除选中」是否可用：至少一个已导入（exists）选中项 */
export function canRemoveSelectedImport(
  rows: ImportClusterRow[],
  selection: ImportSelectionMap,
): boolean {
  return rows.some((row) => row.exists && selection.has(importEnvironmentKey(row)));
}

/** 节点默认勾选：选择里已有数组则用之（空数组=全选），否则已导入节点，否则全选 */
export function resolveImportNodeSelection(
  picked: number[] | null | undefined,
  saved: number[],
  allIds: number[],
): number[] {
  if (Array.isArray(picked)) return picked.length ? [...picked] : [...allIds];
  if (saved.length) return [...saved];
  return [...allIds];
}

/** 节点复选框当前勾选数量（按当前节点列表统计） */
export function countSelectedNodes(nodes: ImportNodeRow[], selected: ReadonlySet<number>): number {
  return nodes.reduce(
    (count, node) => count + (selected.has(Number(node.node_id)) ? 1 : 0),
    0,
  );
}

/** 保存节点选择：全选存 []，否则存选中数组 */
export function nodesSavingValue(selectedIds: number[], allNodeCount: number): number[] {
  return selectedIds.length === allNodeCount ? [] : selectedIds;
}

/** 节点类型文案：缺省 —，虚拟节点追加（虚拟） */
export function formatNodeType(node: ImportNodeRow): string {
  return `${node.node_type || '—'}${node.is_virtual ? '（虚拟）' : ''}`;
}

/** 品牌型号文案：brand + model，缺省 — */
export function formatNodeBrandModel(node: ImportNodeRow): string {
  const parts = [node.brand, node.model].filter((part): part is string => Boolean(part));
  return parts.join(' ') || '—';
}

/** 导入 payload 单条：nodes 为 null/undefined 时不带 selected_node_ids */
export function buildImportClusterPayload(
  row: ImportClusterRow,
  nodes: ImportSelectionValue | undefined,
): Record<string, unknown> {
  const envKey = importEnvironmentKey(row);
  return {
    env_key: envKey,
    env_id: row.id,
    env_type: row.env_type || row.env_scale || (row.cluster_ip ? 'CLUSTER' : 'SINGLE'),
    cluster_ip: row.cluster_ip || null,
    source_product: row.sourceProduct || row.product || null,
    ...(nodes === null || nodes === undefined ? {} : { selected_node_ids: nodes }),
  };
}

/** 导入成功提示文案 */
export function importSuccessMessage(result: {
  imported?: number;
  updated?: number;
  failed?: number;
  filtered?: number;
  filtered_items?: Array<{ env_key?: string }>;
}): string {
  const filtered = result.filtered || 0;
  const names = (result.filtered_items || [])
    .slice(0, 3)
    .map((item) => item.env_key)
    .filter((key): key is string => Boolean(key));
  const detail =
    filtered && names.length
      ? `（${names.join('、')}${filtered > names.length ? ' 等' : ''}）`
      : '';
  return (
    `导入完成 · 新增 ${result.imported || 0} 个 · 更新 ${result.updated || 0} 个` +
    `${filtered ? ` · 自动过滤 ${filtered} 个非当前产品${detail}` : ''}` +
    ` · 失败 ${result.failed || 0} 个`
  );
}

/** 导入结果状态：有失败或自动过滤为 warning，否则 success */
export function importSuccessState(result: { failed?: number; filtered?: number }): 'success' | 'warning' {
  return result.failed || result.filtered ? 'warning' : 'success';
}

/** 批量移除成功提示文案 */
export function batchRemoveSuccessMessage(result: { removed?: number; failed?: number }): string {
  return `移除完成 · 已移除 ${result.removed || 0} 个 · 失败 ${result.failed || 0} 个`;
}

/** 移除结果状态：有失败为 warning，否则 success */
export function removeSuccessState(result: { failed?: number }): 'success' | 'warning' {
  return result.failed ? 'warning' : 'success';
}

/** 操作失败文案：`${action}失败：${message}` */
export function importFailureMessage(action: string, message: string): string {
  return `${action}失败：${message}`;
}

/** 从 unknown 错误取消息，无法取得时用兜底文案 */
export function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return fallback;
}
