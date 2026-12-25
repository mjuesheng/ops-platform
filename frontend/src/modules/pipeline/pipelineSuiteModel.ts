/**
 * 「按流水线」列表模型（迁移自旧 Web_UI/pages/test-suite.js 的流水线列表/筛选/批量逻辑）。
 *
 * 职责：
 *  - 列定义、环境/定时任务/状态/日期等文本与 HTML 片段格式化；
 *  - 场景/状态/关键词/环境筛选与分页；
 *  - 详情弹窗与「批量改环境」弹窗的可信 HTML 片段；
 *  - 批量动作分组、批量定时任务载荷构建与结果解析。
 * 数据来源：GET /api/pipelines 返回的 PipelineRow 列表；GET /api/test-scenes 的场景列表。
 * 口径：字段名、筛选语义与错误提示与旧实现保持一致；定时任务徽标允许简化但保留分支/时间/环境语义。
 * 约定：不依赖 Vue 与组件，纯函数便于单测；HTML 片段由父级 v-html 渲染，所有外部文本先转义。
 */
import type { BatchEditResult, PipelineRow, TestSceneRow } from '../../api/pipeline';
import {
  ALL_WEEKDAYS,
  WEEKDAY_LABELS,
  getTypeName,
  type TimedTaskEntry,
  type TimedTaskVariable,
} from './sceneWorkspaceModel';

export const SUITE_BATCH_LIMIT = 200;
export const SUITE_PAGE_SIZE = 20;
export const SUITE_COLUMNS_STORAGE_KEY = 'test-suite-columns';
export const DEFAULT_SUITE_COLUMNS: readonly string[] = [
  'name',
  'version',
  'timed_tasks',
  'env_version',
  'actions',
];
export const CRH_SUITE_BASE_URL =
  'https://crh.sangfor.com/#/ares/test-manage/assembly-line-manage/components/standardlinetab/detail';
export const DEFAULT_EXECUTOR_LABEL_FILTER = '稳定性';
export const DEFAULT_EXECUTOR_LABEL = '稳定性-CI执行机';

const IP_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const TIME_PATTERN = /^\d{2}:\d{2}:\d{2}$/;

/** 流水线列表行（旧 test-suite.js 套件行字段的宽松类型）。 */
export interface SuiteRow extends PipelineRow {
  pipeline_num?: string | number;
  status?: string;
  progress?: number;
  success_rate?: string;
  last_execution_time?: string;
  issue_count?: number;
  config_type?: string;
  ecloud_branch?: string;
  testclaw_branch?: string;
  testclaw_product_branch?: string;
  testclaw_product_url?: string;
  git_repo?: string;
  epoch_branch?: string;
  concurrency?: number | string;
  xdist?: string | number;
  run_set?: string | number;
  config_catalog?: string;
  config_cpu_type?: string;
  cpu_type?: string;
  config_tlx_tag?: string;
  tlx_tag?: string;
  desc?: string;
  config_description?: string;
  env_ip?: string;
  config_env_version?: string;
  build_info?: Record<string, unknown>;
  path?: string;
  feature?: string;
}

export type SuiteColumnAlign = 'left' | 'center' | 'right';

export interface SuiteColumnDef {
  key: string;
  label: string;
  width?: number;
  align?: SuiteColumnAlign;
}

export const SUITE_COLUMN_DEFS: readonly SuiteColumnDef[] = [
  { key: 'name', label: '测试套名称', width: 320, align: 'left' },
  { key: 'version', label: '版本', width: 90, align: 'center' },
  { key: 'timed_tasks', label: '定时任务', width: 250, align: 'left' },
  { key: 'env_version', label: '环境', width: 220, align: 'left' },
  { key: 'actions', label: '操作', width: 230, align: 'center' },
  { key: 'suite_type', label: '类型', width: 90, align: 'center' },
  { key: 'status', label: '状态', width: 90, align: 'center' },
  { key: 'tester', label: '责任人', width: 200, align: 'left' },
  { key: 'config_type', label: '流水線类型', width: 110, align: 'left' },
  { key: 'is_active', label: '启用', width: 70, align: 'center' },
  { key: 'ecloud_branch', label: 'ecloud分支', width: 200, align: 'left' },
  { key: 'testclaw_branch', label: 'testclaw分支', width: 200, align: 'left' },
  { key: 'testclaw_product_branch', label: '产品仓库分支', width: 150, align: 'left' },
  { key: 'testclaw_product_url', label: '产品仓库地址', width: 220, align: 'left' },
  { key: 'git_repo', label: '测试框架', width: 220, align: 'left' },
  { key: 'epoch_branch', label: 'epoch分支', width: 100, align: 'left' },
  { key: 'concurrency', label: '并发数', width: 80, align: 'center' },
  { key: 'xdist', label: 'xdist', width: 100, align: 'left' },
  { key: 'run_set', label: '运行集合', width: 90, align: 'left' },
  { key: 'config_catalog', label: '用例目录', width: 260, align: 'left' },
  { key: 'config_cpu_type', label: 'CPU类型', width: 90, align: 'center' },
  { key: 'config_tlx_tag', label: 'TL级别', width: 90, align: 'center' },
  { key: 'progress', label: '进度', width: 80, align: 'center' },
  { key: 'last_execution_time', label: '最近执行时间', width: 170, align: 'left' },
  { key: 'issue_count', label: '问题数', width: 80, align: 'center' },
];

/** 从 localStorage 读到的值恢复可见列：过滤未知 key、按列定义顺序排列，空则回退默认列。 */
export function normalizeVisibleColumns(value: unknown): string[] {
  const known = new Set(SUITE_COLUMN_DEFS.map((def) => def.key));
  const raw = Array.isArray(value) ? value : [];
  const selected = new Set(
    raw.filter((key): key is string => typeof key === 'string' && known.has(key)),
  );
  const ordered = SUITE_COLUMN_DEFS.map((def) => def.key).filter((key) => selected.has(key));
  return ordered.length > 0 ? ordered : [...DEFAULT_SUITE_COLUMNS];
}

/** 未知 JSON 值转普通对象（非对象返回空对象），用于收窄 unknown 响应字段。 */
export function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/** 异常转用户可读消息（旧实现 e.message 口径）。 */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** HTML 转义（旧 escapeHtml 等价）。 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function plainOrDash(value: unknown): string {
  if (value === null || value === undefined || value === '') return '-';
  return String(value);
}

function escapedOrDash(value: unknown): string {
  return escapeHtml(plainOrDash(value));
}

/** 文本拆分为 IP 列表（旧 getPipelineEnvIps 的正则规则，空则 []）。 */
export function parseIpList(value: unknown): string[] {
  if (typeof value !== 'string' || !value.trim()) return [];
  return value
    .split(/[,\s]+/)
    .map((part) => part.trim())
    .filter((part) => IP_PATTERN.test(part));
}

/** 流水线所有环境来源：定时任务 variables 中的 ENV_VERSION 优先，空时回退 env_version。 */
export function getPipelineEnvIps(suite: SuiteRow): string[] {
  const result = new Set<string>();
  const tasks = Array.isArray(suite.timed_tasks) ? suite.timed_tasks : [];
  for (const raw of tasks) {
    const task = asRecord(raw);
    const variables = Array.isArray(task.variables) ? task.variables : [];
    for (const rawVariable of variables) {
      const variable = asRecord(rawVariable);
      if (variable.name === 'ENV_VERSION' && typeof variable.value === 'string') {
        for (const ip of parseIpList(variable.value)) result.add(ip);
      }
    }
  }
  if (result.size === 0) {
    for (const ip of parseIpList(suite.env_version)) result.add(ip);
  }
  return [...result];
}

/** 「环境」列文本（旧 env_version 列 getValue 等价）：仅取 env_version 中合法 IP。 */
export function envVersionText(row: SuiteRow): string {
  return parseIpList(row.env_version).join(',');
}

/** 状态样式类（旧 getStatusClass 映射）。 */
export function getStatusClass(status: unknown): string {
  const map: Record<string, string> = {
    执行中: 'running',
    已完成: 'success',
    待执行: 'pending',
    失败: 'failed',
    中断: 'interrupted',
    使用中: 'running',
    空闲: 'idle',
    异常: 'error',
    离线: 'maintenance',
  };
  return map[String(status ?? '')] ?? '';
}

/** 最近执行时间展示（toLocaleString('zh-CN')，空显示 '-'，非法值原样）。 */
export function formatDate(value: unknown): string {
  if (value === null || value === undefined || value === '') return '-';
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN');
}

/** 定时任务合并展示项（旧 mergeTimedTasksForDisplay 口径）。 */
export interface MergedTimedTaskDisplay {
  text: string;
  envIp: string;
  times: string[];
  days: number[];
  type: string;
}

function normalizeTaskVariables(value: unknown): TimedTaskVariable[] {
  const list = Array.isArray(value) ? value : [];
  return list.map((entry) => {
    const variable = asRecord(entry);
    return { name: String(variable.name ?? ''), value: String(variable.value ?? '') };
  });
}

/** 同配置（repo_url/branch/日期/variables 相同）不同触发时间的定时任务合并为一项展示。 */
export function mergeTimedTasksForDisplay(tasks: unknown): MergedTimedTaskDisplay[] {
  const list = Array.isArray(tasks) ? tasks : [];
  if (list.length === 0) return [];
  const groups = new Map<string, { task: Record<string, unknown>; days: number[]; times: string[] }>();
  for (const raw of list) {
    const task = asRecord(raw);
    const td = asRecord(task.trigger_datetime);
    const rawDays = Array.isArray(td.trigger_date) ? td.trigger_date : [];
    const days = rawDays
      .map((day) => Number(day))
      .filter((day) => Number.isFinite(day))
      .sort((a, b) => a - b);
    const variables = normalizeTaskVariables(task.variables);
    const varsText = [...variables]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((v) => `${v.name}=${v.value}`)
      .join(';');
    const key = `${String(task.repo_url ?? '')}|${String(task.branch ?? '')}|${days.join(',')}|${varsText}`;
    const time = typeof td.trigger_time === 'string' ? td.trigger_time : '';
    const group = groups.get(key);
    if (group) {
      if (time && !group.times.includes(time)) group.times.push(time);
    } else {
      groups.set(key, { task, days, times: time ? [time] : [] });
    }
  }
  return [...groups.values()].map(({ task, days, times }) => {
    const sortedTimes = [...times].sort();
    const type = typeof task.trigger_datetime_type === 'string' ? task.trigger_datetime_type : '';
    const timeText = sortedTimes.join(',');
    let text = timeText;
    if (type === 'week' && days.length > 0) {
      text =
        days.length === 7
          ? `每天 ${timeText}`
          : `${days.map((day) => `周${WEEKDAY_LABELS[day] ?? ''}`).join('')} ${timeText}`;
    } else if (type === 'day') {
      text = `每天 ${timeText}`;
    }
    const variables = normalizeTaskVariables(task.variables);
    const envIp = variables.find((v) => v.name === 'ENV_VERSION')?.value ?? '';
    return { text, envIp, times: sortedTimes, days, type };
  });
}

function timedBadgeHtml(tasks: unknown): string {
  const merged = mergeTimedTasksForDisplay(tasks);
  if (merged.length === 0) return '<span style="color:var(--t2)">-</span>';
  return merged
    .map((item) => {
      const display = item.envIp
        ? `${escapeHtml(item.text)}(<span style="color:var(--t2)">${escapeHtml(item.envIp)}</span>)`
        : escapeHtml(item.text);
      return `<span style="display:inline-block;background:color-mix(in srgb, var(--c) 15%, transparent);color:var(--c);padding:2px 8px;border-radius:12px;font-size:12px;margin:2px;white-space:nowrap">${display}</span>`;
    })
    .join(' ');
}

/** 详情弹窗「定时任务」值（旧 formatTimedTasksForDetail 的徽标口径）。 */
export function buildTimedTaskBadgesHtml(tasks: unknown): string {
  return timedBadgeHtml(tasks);
}

function envTagsHtml(suite: SuiteRow): string {
  const raw = suite.env_ip || suite.env_version || suite.config_env_version;
  const ips = parseIpList(raw);
  if (ips.length === 0) return '-';
  return ips.map((ip) => `<span class="env-tag">${escapeHtml(ip)}</span>`).join('');
}

function issueCountValue(value: unknown): number {
  const parsed = Number(value || 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function issueCountHtml(value: unknown): string {
  const count = issueCountValue(value);
  const color = count > 0 ? 'var(--r)' : 'var(--g)';
  return `<span style="color:${color};font-weight:600">${count}</span>`;
}

function detailItem(label: string, valueHtml: string, full = false): string {
  return `<div class="detail-item${full ? ' full' : ''}"><label>${escapeHtml(label)}</label><span>${valueHtml}</span></div>`;
}

/** 流水线详情弹窗 body（旧 showTsSuiteDetail 的字段与排版口径）。 */
export function buildSuiteDetailHtml(suite: SuiteRow): string {
  const buildInfo = asRecord(suite.build_info);
  const items: string[] = [];
  items.push(detailItem('流水线ID', escapedOrDash(suite.pipeline_id)));
  items.push(detailItem('流水线编号', escapedOrDash(suite.pipeline_num)));
  items.push(detailItem('版本', escapedOrDash(suite.version)));
  items.push(detailItem('类型', escapeHtml(getTypeName(suite.suite_type))));
  items.push(detailItem('流水線类型', escapedOrDash(suite.config_type)));
  items.push(detailItem('启用', suite.is_active ? '启用' : '禁用'));
  items.push(detailItem('路径', escapedOrDash(suite.path), true));
  items.push(detailItem('特性', escapedOrDash(suite.feature)));
  items.push(detailItem('ecloud分支', escapedOrDash(suite.ecloud_branch)));
  items.push(detailItem('testclaw分支', escapedOrDash(suite.testclaw_branch)));
  items.push(
    detailItem(
      '产品仓库分支',
      escapedOrDash(suite.testclaw_product_branch || buildInfo.testclaw_product_branch),
    ),
  );
  items.push(
    detailItem(
      '产品仓库地址',
      escapedOrDash(suite.testclaw_product_url || buildInfo.testclaw_product_url),
      true,
    ),
  );
  items.push(detailItem('测试框架', escapedOrDash(suite.git_repo || buildInfo.git_repo), true));
  items.push(detailItem('epoch分支', escapedOrDash(suite.epoch_branch)));
  items.push(detailItem('并发数', escapedOrDash(suite.concurrency)));
  items.push(detailItem('xdist', escapedOrDash(suite.xdist)));
  items.push(detailItem('运行集合', escapedOrDash(suite.run_set)));
  items.push(detailItem('用例目录', escapedOrDash(suite.config_catalog), true));
  items.push(detailItem('CPU类型', escapedOrDash(suite.config_cpu_type || suite.cpu_type)));
  items.push(detailItem('TL级别', escapedOrDash(suite.config_tlx_tag || suite.tlx_tag)));
  items.push(detailItem('环境', envTagsHtml(suite), true));
  items.push(detailItem('定时任务', buildTimedTaskBadgesHtml(suite.timed_tasks), true));
  items.push(detailItem('责任人', escapedOrDash(suite.tester)));
  items.push(
    detailItem(
      '状态',
      `<span class="st ${getStatusClass(suite.status)}">${escapeHtml(plainOrDash(suite.status))}</span>`,
    ),
  );
  items.push(
    detailItem(
      '进度',
      `${issueCountValue(suite.progress)}%${suite.success_rate ? ` (${escapeHtml(String(suite.success_rate))})` : ''}`,
    ),
  );
  items.push(detailItem('最近执行时间', escapeHtml(formatDate(suite.last_execution_time))));
  items.push(detailItem('问题数', issueCountHtml(suite.issue_count)));
  items.push(detailItem('描述', escapedOrDash(suite.desc || suite.config_description), true));
  return `<div class="detail-grid">${items.join('')}</div>`;
}

/** 用接口返回的详情合并缓存行：只覆盖非空字段（旧 showTsSuiteDetail 的合并口径）。 */
export function mergeSuiteDetail(cached: SuiteRow, fetched: unknown): SuiteRow {
  const merged: SuiteRow = { ...cached };
  const target = merged as Record<string, unknown>;
  for (const [key, value] of Object.entries(asRecord(fetched))) {
    if (value !== null && value !== undefined && value !== '') target[key] = value;
  }
  return merged;
}

/** 名称列下方的内联展开明细（旧 expand-content 字段）。 */
export function expandSuiteFields(row: SuiteRow): Array<{ label: string; value: string }> {
  const buildInfo = asRecord(row.build_info);
  const envText = parseIpList(row.env_version).join(',');
  return [
    { label: '流水线ID', value: plainOrDash(row.pipeline_id) },
    { label: '流水线编号', value: plainOrDash(row.pipeline_num) },
    { label: '路径', value: plainOrDash(row.path) },
    { label: '特性', value: plainOrDash(row.feature) },
    { label: '流水線类型', value: plainOrDash(row.config_type) },
    { label: 'ecloud分支', value: plainOrDash(row.ecloud_branch) },
    { label: 'testclaw分支', value: plainOrDash(row.testclaw_branch) },
    {
      label: '产品仓库分支',
      value: plainOrDash(row.testclaw_product_branch || buildInfo.testclaw_product_branch),
    },
    {
      label: '产品仓库地址',
      value: plainOrDash(row.testclaw_product_url || buildInfo.testclaw_product_url),
    },
    { label: '测试框架', value: plainOrDash(row.git_repo || buildInfo.git_repo) },
    { label: 'epoch分支', value: plainOrDash(row.epoch_branch) },
    { label: '并发数', value: plainOrDash(row.concurrency) },
    { label: 'xdist', value: plainOrDash(row.xdist) },
    { label: '运行集合', value: plainOrDash(row.run_set) },
    { label: '用例目录', value: plainOrDash(row.config_catalog) },
    { label: 'CPU类型', value: plainOrDash(row.config_cpu_type || row.cpu_type) },
    { label: 'TL级别', value: plainOrDash(row.config_tlx_tag || row.tlx_tag) },
    { label: '环境', value: envText || '-' },
    { label: '责任人', value: plainOrDash(row.tester) },
    { label: '状态', value: plainOrDash(row.status) },
    { label: '进度', value: `${issueCountValue(row.progress)}%` },
    { label: '描述', value: plainOrDash(row.desc) },
  ];
}

/** CRH 流水线外链（旧 renderSuiteCell actions「查看」URL 口径），缺 pipeline_id 返回空串。 */
export function crhPipelineUrl(row: SuiteRow): string {
  const pipelineId = row.pipeline_id;
  if (pipelineId === undefined || pipelineId === null || pipelineId === '') return '';
  const name = row.name || row.pipeline_name || '';
  const params: string[] = [
    `id=${encodeURIComponent(String(pipelineId))}`,
    `name=${encodeURIComponent(name)}`,
    'tab=LineTable',
  ];
  if (typeof row.feature === 'string' && row.feature) {
    params.push(`feature=${encodeURIComponent(row.feature)}`);
  }
  params.push('pageTab=buildProcess');
  return `${CRH_SUITE_BASE_URL}?${params.join('&')}`;
}

/** 列表筛选条件。 */
export interface SuiteFilters {
  sceneId: string;
  status: string;
  keyword: string;
  envIp: string;
}

function searchText(row: SuiteRow): string {
  return [
    row.name,
    row.pipeline_name,
    row.pipeline_id,
    row.pipeline_num,
    row.tester,
    row.version,
    row.env_version,
    row.ecloud_branch,
    row.testclaw_branch,
    row.epoch_branch,
    row.status,
    row.config_catalog,
    row.catalog,
    row.desc,
    row.config_description,
  ]
    .filter((part) => part !== null && part !== undefined && part !== '')
    .map((part) => String(part))
    .join(' ')
    .toLowerCase();
}

/** 场景/状态/关键词/环境文本筛选（环境为 env_version 列 IP 子串匹配，不区分大小写）。 */
export function filterSuiteRows(
  rows: SuiteRow[],
  filters: SuiteFilters,
  scenes: TestSceneRow[],
): SuiteRow[] {
  let data = rows;
  if (filters.sceneId) {
    const scene = scenes.find((item) => String(item.id) === String(filters.sceneId));
    const pipelines = scene && Array.isArray(scene.pipelines) ? scene.pipelines : [];
    if (!scene || pipelines.length === 0) return [];
    const ids = new Set(pipelines.map((item) => String(item?.pipeline_id ?? '')));
    data = data.filter((row) => ids.has(String(row.pipeline_id ?? '')));
  }
  if (filters.status) {
    data = data.filter((row) => String(row.status ?? '') === filters.status);
  }
  if (filters.envIp.trim()) {
    const needle = filters.envIp.trim().toLowerCase();
    data = data.filter((row) => envVersionText(row).toLowerCase().includes(needle));
  }
  if (filters.keyword.trim()) {
    const needle = filters.keyword.trim().toLowerCase();
    data = data.filter((row) => searchText(row).includes(needle));
  }
  return data;
}

export interface SuitePageSlice {
  page: number;
  totalPages: number;
  items: SuiteRow[];
}

/** 客户端分页（旧分页大小 20）：超出范围时夹取到有效页。 */
export function paginateSuiteRows(rows: SuiteRow[], page: number, pageSize: number): SuitePageSlice {
  const size = pageSize > 0 ? pageSize : SUITE_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), totalPages);
  const start = (current - 1) * size;
  return { page: current, totalPages, items: rows.slice(start, start + size) };
}

export type BatchEnvMode = 'add' | 'remove' | 'overwrite';

/** 批量改环境操作类型中文标签（toast 与确认文案用）。 */
export function batchEnvActionLabel(mode: BatchEnvMode): string {
  if (mode === 'add') return '添加';
  if (mode === 'remove') return '移除';
  return '覆盖';
}

/** 批量改环境 IP 输入解析（旧 values 过滤规则：按逗号/换行/空白分割，只保留 IP 字符）。 */
export function parseBatchEnvIps(text: string): string[] {
  return text
    .split(/[,\n\s]+/)
    .map((part) => part.trim())
    .filter((part) => part !== '' && /^[\d.]+$/.test(part));
}

/**
 * 批量改环境弹窗 body（旧 showBatchEnvModal 的 HTML 片段，托管在 #detail-modal）。
 * 交互通过 data-batch-env-submit / data-batch-env-cancel 由组件在 document 上委托处理。
 */
export function buildBatchEnvHtml(params: { selectedCount: number; totalCount: number }): string {
  const selected = Math.max(0, Math.floor(params.selectedCount));
  const total = Math.max(0, Math.floor(params.totalCount));
  const selectedChecked = selected > 0 ? ' checked' : '';
  const selectedDisabled = selected > 0 ? '' : ' disabled';
  const allChecked = selected > 0 ? '' : ' checked';
  const scopeHint = selected
    ? ''
    : '<span style="color:var(--y);font-size:12px;margin-left:6px">先点「批量编辑」勾选流水线</span>';
  return [
    '<div class="batch-env-form" style="display:flex;flex-direction:column;gap:12px;min-width:0">',
    '<div class="batch-env-heading" style="font-size:14px;font-weight:600;color:var(--t)">批量改环境</div>',
    '<div style="font-size:12px;color:var(--t2)">对所选流水线追加、移除或覆盖环境 IP。</div>',
    '<div style="display:flex;flex-direction:column;gap:6px">',
    '<label for="batch-env-action" style="font-size:13px;color:var(--t2)">操作类型</label>',
    '<select id="batch-env-action" style="width:100%;padding:8px 10px;border:1px solid var(--bd);border-radius:6px;background:var(--bg);color:var(--t);font-size:13px">',
    '<option value="add">添加环境（在原有基础上追加）</option>',
    '<option value="remove">从原环境移除这些 IP</option>',
    '<option value="overwrite">覆盖环境（清空原有，写入新值）</option>',
    '</select>',
    '</div>',
    '<div style="display:flex;flex-direction:column;gap:6px">',
    '<label for="batch-env-ips" style="font-size:13px;color:var(--t2)">环境 IP（多个用逗号或换行分隔）</label>',
    '<textarea id="batch-env-ips" rows="4" placeholder="例如：198.51.100.196,198.51.100.197\n覆盖模式下留空 = 清空所有环境" style="width:100%;padding:8px 10px;border:1px solid var(--bd);border-radius:6px;background:var(--bg);color:var(--t);font-size:13px;box-sizing:border-box;resize:vertical"></textarea>',
    '</div>',
    '<div style="display:flex;flex-direction:column;gap:8px">',
    '<div style="font-size:13px;color:var(--t2)">作用范围</div>',
    `<label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--bd);border-radius:8px;cursor:pointer;font-size:13px;color:var(--t)"><input type="radio" name="batch-env-scope" value="selected"${selectedChecked}${selectedDisabled}><span>已勾选的流水线（${selected} 条）</span>${scopeHint}</label>`,
    `<label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--bd);border-radius:8px;cursor:pointer;font-size:13px;color:var(--t)"><input type="radio" name="batch-env-scope" value="all"${allChecked}><span>当前列表全部流水线（${total} 条）</span></label>`,
    '</div>',
    '<div style="display:flex;justify-content:flex-end;gap:8px">',
    '<button type="button" data-batch-env-cancel style="padding:7px 16px;border:1px solid var(--bd);border-radius:6px;background:transparent;color:var(--t);font-size:13px;cursor:pointer">取消</button>',
    '<button type="button" data-batch-env-submit style="padding:7px 16px;border:1px solid var(--c);border-radius:6px;background:var(--c);color:var(--bg);font-size:13px;cursor:pointer">执行</button>',
    '</div>',
    '</div>',
  ].join('');
}

export type BatchActionKey =
  | 'tester'
  | 'ecloud'
  | 'epoch'
  | 'catalog'
  | 'active'
  | 'concurrency'
  | 'overtime'
  | 'executor'
  | 'timedTasks'
  | 'batchEnv'
  | 'deleteEnvTimed'
  | 'move';

export interface BatchActionItem {
  key: BatchActionKey;
  label: string;
  hint?: string;
}

export interface BatchActionGroup {
  key: string;
  title: string;
  items: BatchActionItem[];
}

/** 批量操作面板的分组动作（替代旧 11 个竖排按钮）。 */
export const BATCH_ACTION_GROUPS: readonly BatchActionGroup[] = [
  {
    key: 'basic',
    title: '基础信息',
    items: [
      { key: 'tester', label: '修改测试人员', hint: '添加或删除责任人' },
      { key: 'ecloud', label: '修改ecloud分支' },
      { key: 'epoch', label: '修改epoch分支' },
      { key: 'catalog', label: '修改用例目录' },
    ],
  },
  {
    key: 'execute',
    title: '执行与调度',
    items: [
      { key: 'active', label: '批量启用/禁用', hint: '启用或禁用所选流水线' },
      { key: 'concurrency', label: '批量修改并发数', hint: '1~50' },
      { key: 'overtime', label: '超时自动禁用' },
      { key: 'executor', label: '修改执行机标签', hint: '所有执行步骤' },
      { key: 'timedTasks', label: '修改定时任务', hint: '覆盖所选流水线的定时任务' },
    ],
  },
  {
    key: 'env',
    title: '环境与路径',
    items: [
      { key: 'batchEnv', label: '批量改环境', hint: '添加 / 移除 / 覆盖环境 IP' },
      { key: 'deleteEnvTimed', label: '删除环境定时任务', hint: '按环境 IP 批量删除' },
      { key: 'move', label: '移动流水线路径', hint: '迁移到 CRH 目标目录' },
    ],
  },
];

/** 批量定时任务提交载荷（旧 submitBatchTimedTasks 拆分的 CRH timed_task）。 */
export interface CrhBatchTimedTask {
  branch: string;
  tag: string;
  repo_url: string;
  is_active: boolean;
  trigger_datetime_type: 'week';
  trigger_datetime: { trigger_date: number[]; trigger_time: string };
  variables: TimedTaskVariable[];
  id?: unknown;
}

/** CRH 定时任务转本地编辑结构（旧 crhTimedTaskToLocal 等价）。 */
export function crhTimedTaskToLocal(crhTask: unknown): TimedTaskEntry {
  const task = asRecord(crhTask);
  const td = asRecord(task.trigger_datetime);
  const dates = (Array.isArray(td.trigger_date) ? td.trigger_date : [])
    .map((day) => Number(day))
    .filter((day) => Number.isFinite(day));
  return {
    repo_url: typeof task.repo_url === 'string' ? task.repo_url : '',
    branch: typeof task.branch === 'string' && task.branch ? task.branch : 'master',
    trigger_time: typeof td.trigger_time === 'string' && td.trigger_time ? td.trigger_time : '00:00:00',
    trigger_date: dates.length > 0 ? dates : [...ALL_WEEKDAYS],
    variables: normalizeTaskVariables(task.variables),
    tag: typeof task.tag === 'string' ? task.tag : '',
    is_active: task.is_active !== false,
    _crh_id: task.id,
  };
}

/** 批量定时任务校验（旧 submitBatchTimedTasks 的提示顺序与文案）。返回 null 表示通过。 */
export function validateBatchTimedTasks(tasks: TimedTaskEntry[]): string | null {
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    const triggerTime = String(task.trigger_time ?? '').trim();
    if (!triggerTime) return `定时任务 #${i + 1}: 触发时间不能为空`;
    const times = triggerTime
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    for (const time of times) {
      if (!TIME_PATTERN.test(time)) {
        return `定时任务 #${i + 1}: 触发时间 "${time}" 格式错误，应为 HH:MM:SS`;
      }
    }
    if (!Array.isArray(task.trigger_date) || task.trigger_date.length === 0) {
      return `定时任务 #${i + 1}: 请至少选择一天`;
    }
  }
  return null;
}

/** 触发时间冲突去重：同仓库/分支/标签/分钟的任务按秒错开（旧 autoResolveTimeConflicts 等价）。 */
export function autoResolveTimeConflicts(tasks: CrhBatchTimedTask[]): CrhBatchTimedTask[] {
  const result = tasks.map((task) => ({ ...task, trigger_datetime: { ...task.trigger_datetime } }));
  const groups = new Map<string, Array<{ index: number; second: number }>>();
  result.forEach((task, index) => {
    const time = task.trigger_datetime.trigger_time;
    const key = `${task.repo_url || ''}|${task.branch || ''}|${task.tag || ''}|${time.slice(0, 5)}`;
    const second = Number.parseInt(time.slice(-2), 10) || 0;
    const group = groups.get(key);
    if (group) group.push({ index, second });
    else groups.set(key, [{ index, second }]);
  });
  for (const group of groups.values()) {
    group.sort((a, b) => a.second - b.second);
    const baseSecond = group[0].second;
    const used = new Set<number>();
    group.forEach((entry, i) => {
      let newSecond = baseSecond + i;
      if (newSecond > 59 || used.has(newSecond)) {
        newSecond = -1;
        for (let candidate = 0; candidate <= 59; candidate += 1) {
          if (!used.has(candidate)) {
            newSecond = candidate;
            break;
          }
        }
        if (newSecond < 0) newSecond = 59;
      }
      used.add(newSecond);
      const task = result[entry.index];
      const time = task.trigger_datetime.trigger_time;
      result[entry.index] = {
        ...task,
        trigger_datetime: {
          ...task.trigger_datetime,
          trigger_time: `${time.slice(0, -2)}${String(newSecond).padStart(2, '0')}`,
        },
      };
    });
  }
  return result;
}

/** 本地编辑任务拆分为 CRH timed_task 列表（每个触发时间一条）并做冲突去重。 */
export function buildBatchTimedTaskPayloads(tasks: TimedTaskEntry[]): CrhBatchTimedTask[] {
  const out: CrhBatchTimedTask[] = [];
  for (const task of tasks) {
    const times = [
      ...new Set(
        String(task.trigger_time ?? '')
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean),
      ),
    ].sort();
    for (const time of times) {
      const payload: CrhBatchTimedTask = {
        branch: task.branch || 'master',
        tag: task.tag || '',
        repo_url: task.repo_url || '',
        is_active: task.is_active !== false,
        trigger_datetime_type: 'week',
        trigger_datetime: {
          trigger_date: [...(task.trigger_date || [])].sort((a, b) => a - b),
          trigger_time: time,
        },
        variables: (task.variables || [])
          .filter((variable) => variable && variable.name)
          .map((variable) => ({ name: variable.name, value: variable.value })),
      };
      if (task._crh_id && times.length === 1) payload.id = task._crh_id;
      out.push(payload);
    }
  }
  return autoResolveTimeConflicts(out);
}

export interface EditOutcome {
  error?: string;
  succ: number;
  fail: number;
  failed: Array<Record<string, unknown>>;
}

/** 解析 batch-edit 响应（旧 succ/failed 计数口径）。 */
export function parseEditOutcome(result: BatchEditResult): EditOutcome {
  if (typeof result.error === 'string' && result.error) {
    return { error: result.error, succ: 0, fail: 0, failed: [] };
  }
  const success = Array.isArray(result.success) ? result.success : [];
  const failed = Array.isArray(result.failed) ? result.failed.map(asRecord) : [];
  return { succ: success.length, fail: failed.length, failed };
}
