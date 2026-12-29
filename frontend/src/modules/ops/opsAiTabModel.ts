/**
 * AI 运维页签表格适配层：opsAiModel 之外的列/筛选/状态口径补充。
 *
 * 数据来源：api/ops 的 TestclawResultRow / TestclawFilterOptions。
 * 口径：与旧 Web_UI/pages/ops.js 一致；仅修正两处与旧实现不一致的细节：
 *   1) 已审核记录的状态色为 var(--g)（opsAiModel.statusMeta 给成了 var(--t2)）；
 *   2) review_pending 为 null（降级）时审核状态整格显示 —，不渲染 chip。
 * 约定：纯函数、不触碰 DOM，方便单测。
 */
import type { TestclawFilterOptions, TestclawResultRow } from '../../api/ops';
import {
  TH_COLUMNS,
  columnFilterOptions,
  filterOptionLabel,
  isRecord,
  reviewChips,
  statusMeta,
  type ChipGroup,
  type OpsAiColumnDef,
  type StatusMeta,
  type TestclawFilters,
} from './opsAiModel';

declare global {
  interface Window {
    /** 旧 AI 运维表格桥接：cluster_ip → 产品（其余模块/旧脚本可能读取） */
    _thProductMap?: Record<string, string>;
    /** 硬件库不可用告警节流时间戳（5 分钟） */
    _thHwWarnedAt?: number;
  }
}

export interface FilterSelectOption {
  label: string;
  value: string;
}

/** 状态列：已审核一律绿色（旧实现口径） */
export function tableStatusMeta(row: TestclawResultRow): StatusMeta {
  const meta = statusMeta(row);
  if (row.confirm_status === 'confirmed') return { ...meta, color: 'var(--g)' };
  return meta;
}

/** 审核状态 chip：降级（review_pending == null）整格显示 — */
export function tableReviewChips(row: TestclawResultRow): ChipGroup | null {
  if (row.review_pending == null) return null;
  return reviewChips(row);
}

/** 按 TH_COLUMNS 顺序取可见列定义（忽略未知 key，保证列顺序固定） */
export function visibleColumnDefs(keys: readonly string[]): OpsAiColumnDef[] {
  const set = new Set(keys);
  return TH_COLUMNS.filter((col) => set.has(col.key));
}

/** 两列 chip 较多，按最小宽度加宽避免两排徽章挤压换行 */
export function tableColumnWidth(key: string, fallback: number): number {
  if (key === 'verdict_counts') return Math.max(fallback, 236);
  if (key === 'review_status') return Math.max(fallback, 204);
  return fallback;
}

export function tableScrollWidth(keys: readonly string[]): number {
  return visibleColumnDefs(keys).reduce((sum, col) => sum + tableColumnWidth(col.key, col.width), 0);
}

/** 列筛选下拉候选：值转 {label, value}，label 沿用旧映射（状态/类型/审核阶段中文） */
export function buildFilterSelectOptions(
  columnKey: string,
  options: TestclawFilterOptions | null | undefined,
): FilterSelectOption[] {
  return columnFilterOptions(columnKey, options).map((value) => ({
    label: filterOptionLabel(columnKey, value),
    value,
  }));
}

export function selectedFilterValue(filters: TestclawFilters, key: string): string | null {
  const raw = filters[key];
  if (Array.isArray(raw)) return raw.length ? String(raw[0]) : null;
  if (typeof raw === 'string' && raw) return raw;
  return null;
}

export function setSelectFilter(filters: TestclawFilters, key: string, value: string | null): TestclawFilters {
  const next: TestclawFilters = { ...filters };
  if (value === null || value === '') delete next[key];
  else next[key] = [value];
  return next;
}

export interface ReportTimeValues {
  from: string;
  to: string;
}

/** 读取 report_time 筛选区间（法定格式 YYYY-MM-DD） */
export function reportTimeValues(filters: TestclawFilters): ReportTimeValues {
  const raw = filters.report_time;
  if (!isRecord(raw)) return { from: '', to: '' };
  const from = typeof raw.from === 'string' ? raw.from : '';
  const to = typeof raw.to === 'string' ? raw.to : '';
  return { from, to };
}

export function setReportTimeRange(filters: TestclawFilters, from: string, to: string): TestclawFilters {
  const next: TestclawFilters = { ...filters };
  const range: { from?: string; to?: string } = {};
  if (from) range.from = from;
  if (to) range.to = to;
  if (range.from || range.to) next.report_time = range;
  else delete next.report_time;
  return next;
}
