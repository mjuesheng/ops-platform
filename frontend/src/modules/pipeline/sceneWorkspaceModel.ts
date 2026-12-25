/**
 * 测试场景工作区纯逻辑模型（迁移自旧 Web_UI/pages/test-suite.js 场景区 4042-5238 / 7243-8095 行）。
 *
 * 职责：
 *  - 场景卡片视图模型（启用状态、执行统计、通过率环、定时任务摘要）；
 *  - 添加流水线树与搜索/全选状态计算；
 *  - 场景级定时任务（环境级周期/自定义）生成、跨环境错峰、校验与 CRH 提交载荷构造；
 *  - 通用小工具（时间格式化、环境 IP 解析、Cookie 读取、周期节奏推断）。
 * 数据来源：`data` 来自 /api/test-scenes 系列接口，字段与旧实现保持一致。
 * 约定：
 *  - 本文件不依赖 Vue 与 DOM，Cookie 以字符串入参，便于单测；
 *  - 保留旧实现的报错文案、状态文案、周期错峰数学与提交字段；
 *  - 旧实现在场景定时任务提交时固定把 trigger_date 置为 [0..6]（忽略自定义卡片勾选），
 *    此处按行为等价保留。
 */
import type { PipelineRow, TestSceneRow } from '../../api/pipeline';

export interface ScenePipeline extends PipelineRow {
  pipeline_info_id?: number | string;
  issue_count?: number;
  [key: string]: unknown;
}

export interface SceneRow extends TestSceneRow {
  pipelines?: ScenePipeline[];
}

export interface SceneExecStats {
  total: number;
  pass: number;
  fail: number;
  running: number;
  pending: number;
  passRate: number;
}

export interface SceneExecStatsEntry {
  scene_id?: number | string;
  last_execution_time?: string;
  stats?: Partial<SceneExecStats> & Record<string, unknown>;
  [key: string]: unknown;
}

export interface SceneTimedSummaryEntry {
  scene_id?: number | string;
  envs?: unknown;
  cycle_text?: string;
  task_count?: number;
  [key: string]: unknown;
}

export type SceneStatus = 'enabled' | 'disabled' | 'partial' | 'no_pipelines';

export interface SceneStatusMeta {
  label: string;
  tone: 'ok' | 'muted' | 'warn';
}

export const SCENE_STATUS_META: Record<SceneStatus, SceneStatusMeta> = {
  enabled: { label: '已启用', tone: 'ok' },
  disabled: { label: '已禁用', tone: 'muted' },
  partial: { label: '部分启用', tone: 'warn' },
  no_pipelines: { label: '未配置流水线', tone: 'muted' },
};

export interface SceneTimedSummaryView {
  configured: boolean;
  cycleText: string;
  envs: string[];
  shownEnvs: string[];
  restCount: number;
  restTitle: string;
  envCount: number;
}

export interface SceneCardStats {
  total: number;
  pass: number;
  fail: number;
  running: number;
  pending: number;
  passRate: number;
  hasStats: boolean;
  passRateText: string;
  tone: 'muted' | 'ok' | 'warn' | 'bad';
  ringOffset: number;
  lowPassRate: boolean;
}

export interface SceneCardModel {
  id: number | string;
  name: string;
  icon: string;
  description: string;
  pipelines: ScenePipeline[];
  pipelineCount: number;
  totalIssueCount: number;
  status: SceneStatus;
  statusLabel: string;
  statusTone: 'ok' | 'muted' | 'warn';
  nextActionValue: 'enable' | 'disable';
  nextActionLabel: string;
  nextActionIcon: string;
  toggleTitle: string;
  canToggle: boolean;
  lastExecText: string;
  stats: SceneCardStats;
  timedSummary: SceneTimedSummaryView | null;
}

export const RING_RADIUS = 22;
export const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
export const MAX_SUMMARY_ENVS = 3;
export const SCENE_TIMED_ENV_OFFSET_MINUTES = 5;
export const DEFAULT_SCENE_REPO_URL = 'https://git.sangfor.com/vtt/ftd/testclaw-hci.git';
export const DEFAULT_SCENE_REPO_BRANCH = 'master';
export const DEFAULT_TIMED_TASK_REPO_URL = 'http://mq.code.sangfor.org/test/vtt/ftd/devops/tlx.git';
export const DEFAULT_TIMED_TASK_BRANCH = 'master';
export const DEFAULT_TIMED_TASK_TIME = '18:00:00';
export const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;
export const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'] as const;
export const CYCLE_HOURS_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 24, label: '每天 1 次' },
  { value: 12, label: '每 12 小时' },
  { value: 8, label: '每 8 小时' },
  { value: 6, label: '每 6 小时' },
  { value: 4, label: '每 4 小时' },
  { value: 3, label: '每 3 小时' },
  { value: 2, label: '每 2 小时' },
  { value: 1, label: '每 1 小时' },
];
export const SUPPORTED_CYCLE_HOURS = [1, 2, 3, 4, 6, 8, 12, 24] as const;

const SUITE_TYPE_NAMES: Record<string, string> = {
  stability: '稳定性',
  performance: '性能',
  reliability: '可靠性',
};

export function getTypeName(type: string | undefined): string {
  if (!type) return '-';
  return SUITE_TYPE_NAMES[type] || type;
}

/** 相对时间文案（旧 formatRelativeTime 等价） */
export function formatRelativeTime(timeStr: string | undefined | null, now: number = Date.now()): string {
  if (!timeStr) return '';
  const time = new Date(timeStr).getTime();
  if (Number.isNaN(time)) return timeStr;
  const diff = now - time;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return new Date(time).toLocaleDateString('zh-CN');
}

/** 环境 IP 输入解析（旧 parseEnvIpsInput 等价） */
export function parseEnvIpsInput(text: string | undefined | null): string[] {
  const parts = String(text || '')
    .split(/[\s,，;；\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set(parts)];
}

function readCookie(cookieString: string, name: string): string {
  for (const part of cookieString.split(';')) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(`${name}=`)) continue;
    const raw = trimmed.slice(name.length + 1);
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return '';
}

/** 读取 CRH / IPD 令牌（旧 nav.js 的 crh_authorization / crh_token Cookie） */
export function readCrhTokens(cookieString: string): { crhAuth: string; crhToken: string } {
  return {
    crhAuth: readCookie(cookieString, 'crh_authorization'),
    crhToken: readCookie(cookieString, 'crh_token'),
  };
}

export function normalizeScenes(result: unknown): SceneRow[] {
  const data = (result as { data?: unknown } | null | undefined)?.data;
  return Array.isArray(data) ? (data as SceneRow[]) : [];
}

export function normalizeExecEntries(result: unknown): SceneExecStatsEntry[] {
  const data = (result as { data?: unknown } | null | undefined)?.data;
  return Array.isArray(data) ? (data as SceneExecStatsEntry[]) : [];
}

export function normalizeTimedSummaries(result: unknown): SceneTimedSummaryEntry[] {
  const data = (result as { data?: unknown } | null | undefined)?.data;
  return Array.isArray(data) ? (data as SceneTimedSummaryEntry[]) : [];
}

export function computeSceneStatus(pipelines: ScenePipeline[]): SceneStatus {
  if (pipelines.length === 0) return 'no_pipelines';
  const activeCount = pipelines.filter((p) => (p.is_active ?? 1) === 1).length;
  if (activeCount === pipelines.length) return 'enabled';
  if (activeCount === 0) return 'disabled';
  return 'partial';
}

export function buildSceneTimedSummary(summary: SceneTimedSummaryEntry | undefined): SceneTimedSummaryView | null {
  if (!summary) return null;
  const envs = Array.isArray(summary.envs) ? summary.envs.map((e) => String(e)) : [];
  const cycleText = summary.cycle_text || '';
  const taskCount = Number(summary.task_count || 0);
  const configured = !(taskCount === 0 && envs.length === 0);
  const shownEnvs = envs.slice(0, MAX_SUMMARY_ENVS);
  const restCount = Math.max(0, envs.length - MAX_SUMMARY_ENVS);
  return {
    configured,
    cycleText,
    envs,
    shownEnvs,
    restCount,
    restTitle: envs.slice(MAX_SUMMARY_ENVS).join(', '),
    envCount: envs.length,
  };
}

function toNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** 场景卡片视图模型（旧 renderSceneCard + renderSceneTimedTaskSummary 等价） */
export function buildSceneCard(
  scene: SceneRow,
  execEntries: SceneExecStatsEntry[],
  summaryEntries: SceneTimedSummaryEntry[],
): SceneCardModel {
  const pipelines = scene.pipelines ?? [];
  const totalIssueCount = pipelines.reduce((sum, p) => sum + toNumber(p.issue_count), 0);
  const status = computeSceneStatus(pipelines);
  const statusMeta = SCENE_STATUS_META[status];
  const execEntry = execEntries.find((s) => s.scene_id === scene.id);
  const stats = execEntry?.stats;
  const total = stats ? toNumber(stats.total) : 0;
  const pass = stats ? toNumber(stats.pass) : 0;
  const fail = stats ? toNumber(stats.fail) : 0;
  const running = stats ? toNumber(stats.running) : 0;
  const pending = stats ? toNumber(stats.pending) : 0;
  const passRate = stats ? toNumber(stats.passRate) : 0;
  const hasStats = total > 0;
  const tone: SceneCardStats['tone'] = !hasStats ? 'muted' : passRate >= 80 ? 'ok' : passRate >= 50 ? 'warn' : 'bad';
  const ringOffset = hasStats ? RING_CIRCUMFERENCE - (passRate / 100) * RING_CIRCUMFERENCE : RING_CIRCUMFERENCE;
  const lastExecText = execEntry?.last_execution_time
    ? formatRelativeTime(execEntry.last_execution_time)
    : '未执行';
  const nextActionValue: 'enable' | 'disable' = status === 'enabled' ? 'disable' : 'enable';
  const nextActionLabel = status === 'enabled' ? '禁用场景' : '启用场景';
  const nextActionIcon = status === 'enabled' ? '⏸' : '▶';
  const summaryEntry = summaryEntries.find((s) => s.scene_id === scene.id);

  return {
    id: scene.id,
    name: scene.name || '',
    icon: scene.icon || '🎯',
    description: scene.description || '暂无描述',
    pipelines,
    pipelineCount: pipelines.length,
    totalIssueCount,
    status,
    statusLabel: statusMeta.label,
    statusTone: statusMeta.tone,
    nextActionValue,
    nextActionLabel,
    nextActionIcon,
    toggleTitle: `${nextActionLabel}所有流水线`,
    canToggle: pipelines.length > 0,
    lastExecText,
    stats: {
      total,
      pass,
      fail,
      running,
      pending,
      passRate,
      hasStats,
      passRateText: hasStats ? `${passRate}%` : '—',
      tone,
      ringOffset,
      lowPassRate: hasStats && passRate < 50,
    },
    timedSummary: buildSceneTimedSummary(summaryEntry),
  };
}

// ==================== 添加流水线树 ====================

export interface PipelineTreeItem {
  pipeline_id: string;
  name: string;
  existing: boolean;
}

export interface PipelineTypeGroup {
  type: string;
  items: PipelineTreeItem[];
  availableCount: number;
  totalCount: number;
}

export interface PipelineVersionGroup {
  version: string;
  types: PipelineTypeGroup[];
  availableCount: number;
  totalCount: number;
}

/** 按版本 → 套件类型分组（旧 switchManagePipelinesToAdd 等价），已有项标记 existing */
export function buildAddPipelineTree(
  pipelines: PipelineRow[],
  existingIds: ReadonlySet<string>,
): PipelineVersionGroup[] {
  const grouped = new Map<string, Map<string, PipelineTreeItem[]>>();
  for (const p of pipelines) {
    const version = p.version || '未分类版本';
    const type = p.suite_type ? getTypeName(p.suite_type) : '未分类类型';
    const id = String(p.pipeline_id ?? '');
    const name = p.name || id;
    const existing = existingIds.has(id);
    if (!grouped.has(version)) grouped.set(version, new Map());
    const typeMap = grouped.get(version)!;
    if (!typeMap.has(type)) typeMap.set(type, []);
    typeMap.get(type)!.push({ pipeline_id: id, name, existing });
  }
  return [...grouped.keys()]
    .sort()
    .map((version) => {
      const typeMap = grouped.get(version)!;
      const types = [...typeMap.keys()].sort().map((type) => {
        const items = typeMap.get(type)!;
        return {
          type,
          items,
          availableCount: items.filter((item) => !item.existing).length,
          totalCount: items.length,
        };
      });
      return {
        version,
        types,
        availableCount: types.reduce((sum, t) => sum + t.availableCount, 0),
        totalCount: types.reduce((sum, t) => sum + t.totalCount, 0),
      };
    });
}

/** 关键词过滤（旧 filterPipelineTree 等价）：只隐藏不匹配标签与空分组，计数保持原值 */
export function filterAddPipelineTree(tree: PipelineVersionGroup[], keyword: string): PipelineVersionGroup[] {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return tree;
  const out: PipelineVersionGroup[] = [];
  for (const version of tree) {
    const types = version.types
      .map((type) => ({
        ...type,
        items: type.items.filter((item) => item.name.toLowerCase().includes(kw)),
      }))
      .filter((type) => type.items.length > 0);
    if (types.length > 0) out.push({ ...version, types });
  }
  return out;
}

export interface GroupCheckState {
  checked: boolean;
  indeterminate: boolean;
}

function stateOf(items: PipelineTreeItem[], staging: ReadonlySet<string>): GroupCheckState {
  const selectable = items.filter((item) => !item.existing);
  if (selectable.length === 0) return { checked: false, indeterminate: false };
  const selectedCount = selectable.filter((item) => staging.has(item.pipeline_id)).length;
  return {
    checked: selectedCount === selectable.length,
    indeterminate: selectedCount > 0 && selectedCount < selectable.length,
  };
}

export function typeCheckState(type: PipelineTypeGroup, staging: ReadonlySet<string>): GroupCheckState {
  return stateOf(type.items, staging);
}

export function versionCheckState(version: PipelineVersionGroup, staging: ReadonlySet<string>): GroupCheckState {
  return stateOf(
    version.types.flatMap((t) => t.items),
    staging,
  );
}

export function allCheckState(tree: PipelineVersionGroup[], staging: ReadonlySet<string>): GroupCheckState {
  return stateOf(
    tree.flatMap((v) => v.types.flatMap((t) => t.items)),
    staging,
  );
}

export function selectedAddableCount(tree: PipelineVersionGroup[], staging: ReadonlySet<string>): number {
  const valid = new Set(tree.flatMap((v) => v.types.flatMap((t) => t.items)).filter((i) => !i.existing).map((i) => i.pipeline_id));
  let count = 0;
  for (const id of staging) if (valid.has(id)) count += 1;
  return count;
}

function applySelection(items: PipelineTreeItem[], staging: Set<string>, checked: boolean): void {
  for (const item of items) {
    if (item.existing) continue;
    if (checked) staging.add(item.pipeline_id);
    else staging.delete(item.pipeline_id);
  }
}

/** 单项勾选/取消（已有项忽略；返回新 Set 便于响应式替换） */
export function togglePipelineItem(
  staging: ReadonlySet<string>,
  item: PipelineTreeItem,
  checked: boolean,
): Set<string> {
  const next = new Set(staging);
  if (item.existing) return next;
  if (checked) next.add(item.pipeline_id);
  else next.delete(item.pipeline_id);
  return next;
}

export function togglePipelineType(
  staging: ReadonlySet<string>,
  type: PipelineTypeGroup,
  checked: boolean,
): Set<string> {
  const next = new Set(staging);
  applySelection(type.items, next, checked);
  return next;
}

export function togglePipelineVersion(
  staging: ReadonlySet<string>,
  version: PipelineVersionGroup,
  checked: boolean,
): Set<string> {
  const next = new Set(staging);
  applySelection(
    version.types.flatMap((t) => t.items),
    next,
    checked,
  );
  return next;
}

export function toggleAllPipelines(
  staging: ReadonlySet<string>,
  tree: PipelineVersionGroup[],
  checked: boolean,
): Set<string> {
  const next = new Set(staging);
  applySelection(
    tree.flatMap((v) => v.types.flatMap((t) => t.items)),
    next,
    checked,
  );
  return next;
}

// ==================== 场景定时任务：模型 ====================

export interface TimedTaskVariable {
  name: string;
  value: string;
}

export interface TimedTaskEntry {
  repo_url: string;
  branch: string;
  trigger_time: string;
  trigger_date: number[];
  variables: TimedTaskVariable[];
  tag: string;
  is_active: boolean;
  _crh_id?: unknown;
  _group_id?: string | null;
  _expanded?: boolean;
  _original_index?: number;
  _trigger_times?: string[];
  _original_members?: TimedTaskEntry[];
}

export function deepCopyTask<T extends TimedTaskEntry>(task: T): T {
  return JSON.parse(JSON.stringify(task)) as T;
}

export function defaultTimedTask(): TimedTaskEntry {
  return {
    repo_url: DEFAULT_TIMED_TASK_REPO_URL,
    branch: DEFAULT_TIMED_TASK_BRANCH,
    trigger_time: DEFAULT_TIMED_TASK_TIME,
    trigger_date: [...ALL_WEEKDAYS],
    variables: [{ name: 'ENV_VERSION', value: '' }],
    tag: '',
    is_active: true,
  };
}

export type TimedMode = 'cycle' | 'custom';

export interface EnvSchedule {
  mode: TimedMode;
  cycleHours: number;
  startTime: string;
  customTasks: TimedTaskEntry[];
}

export function createDefaultSchedule(): EnvSchedule {
  return { mode: 'cycle', cycleHours: 6, startTime: '00:00:00', customTasks: [defaultTimedTask()] };
}

export interface TimedPipelineRef {
  pipeline_id?: number | string;
  pipeline_info_id?: number | string;
  name?: string;
  env_ips?: string[];
}

export interface GeneratedTimedTask {
  trigger_date: number[];
  trigger_time: string;
  ENV_VERSION: string;
  custom_tag: string;
}

export interface SkippedTimedTask {
  name?: string;
  env: string;
  trigger_time: string;
  reason: string;
}

export interface TimedGenerationResult {
  tasksByPipeline: Record<string, GeneratedTimedTask[]>;
  skipped: SkippedTimedTask[];
}

export type TimeRhythm =
  | { type: 'empty'; summary: '无' }
  | { type: 'unknown'; summary: string }
  | { type: 'hourly'; summary: string }
  | { type: 'half-hourly'; summary: string }
  | { type: 'quarterly'; summary: string }
  | { type: 'every-n-hours'; summary: string }
  | { type: 'interval'; summary: string }
  | { type: 'custom'; summary: string };

/** 周期节奏推断（旧 analyzeTimeRhythm 等价） */
export function analyzeTimeRhythm(times: string[]): TimeRhythm {
  if (!times || times.length === 0) return { type: 'empty', summary: '无' };
  const mins: number[] = [];
  for (const t of times) {
    const m = /^(\d{2}):(\d{2})/.exec(String(t || ''));
    if (!m) continue;
    mins.push(parseInt(m[1], 10) * 60 + parseInt(m[2], 10));
  }
  if (mins.length === 0) return { type: 'unknown', summary: '自定义' };
  const sorted = [...mins].sort((a, b) => a - b);
  let intervalMin: number | null = null;
  let allEqual = true;
  for (let i = 1; i < sorted.length; i++) {
    const diff = sorted[i] - sorted[i - 1];
    if (intervalMin === null) intervalMin = diff;
    else if (diff !== intervalMin) allEqual = false;
  }
  const count = sorted.length;
  if (allEqual && intervalMin !== null) {
    if (intervalMin === 60 && count === 24) return { type: 'hourly', summary: '⏰ 每小时 · 24 次/天' };
    if (intervalMin === 60) return { type: 'hourly', summary: `⏰ 每小时 · ${count} 次/天` };
    if (intervalMin === 30 && count === 48) return { type: 'half-hourly', summary: '⏰ 每半小时 · 48 次/天' };
    if (intervalMin === 15 && count === 96) return { type: 'quarterly', summary: '⏰ 每 15 分钟 · 96 次/天' };
    if (intervalMin >= 60 && intervalMin % 60 === 0) {
      return { type: 'every-n-hours', summary: `⏰ 每 ${intervalMin / 60} 小时 · ${count} 次/天` };
    }
    return { type: 'interval', summary: `⏰ 每隔 ${intervalMin} 分钟 · ${count} 次/天` };
  }
  return { type: 'custom', summary: `⏰ 每天 ${count} 次` };
}

/** 从节奏推断周期小时数；无法映射到下拉选项时返回 null */
export function inferCycleHours(rhythm: TimeRhythm): number | null {
  if (rhythm.type === 'hourly') return 1;
  if (rhythm.type !== 'every-n-hours') return null;
  const match = /每 (\d+) 小时/.exec(rhythm.summary);
  const hours = parseInt(match?.[1] || '6', 10);
  return (SUPPORTED_CYCLE_HOURS as readonly number[]).includes(hours) ? hours : null;
}

/** 把 "HH:MM:SS" 增加 addMinutes 分钟，对 24h 取模 */
export function addMinutesToTime(hhmmss: string, addMinutes: number): string {
  const parts = hhmmss.split(':').map((s) => parseInt(s, 10) || 0);
  const totalSeconds = (parts[0] * 3600 + parts[1] * 60 + (parts[2] || 0) + addMinutes * 60) % (24 * 3600);
  const positive = (totalSeconds + 24 * 3600) % (24 * 3600);
  const hh = String(Math.floor(positive / 3600)).padStart(2, '0');
  const mm = String(Math.floor((positive % 3600) / 60)).padStart(2, '0');
  const ss = String(positive % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * 场景级定时任务生成（旧 generateSceneTimedTasksPerEnv 等价）：
 *  - 周期模式：同环境内流水线均匀错开，跨环境按秒位递增（envIdx）避免 trigger_time 重复；
 *  - 自定义模式：逐卡片拆分逗号时间，同样按 envIdx 偏移秒位；
 *  - trigger_date 固定 [0..6]（旧实现如此）；
 *  - 同一流水线内重复 trigger_time 先到先得，重复项进入 skipped。
 */
export function generateSceneTimedTasksPerEnv(
  pipelines: TimedPipelineRef[],
  envSchedules: Record<string, EnvSchedule>,
): TimedGenerationResult {
  const pipelineCount = pipelines.length;
  if (pipelineCount === 0) throw new Error('场景下没有流水线');

  function cycleSlotsForEnv(
    _env: string,
    envOffset: number,
    cycleHours: number,
    startTime: string,
  ): Array<{ pipeline_id: string | number | undefined; trigger_time: string }> {
    const cycleMinutes = cycleHours * 60;
    const slotsPerCycle = 24 / cycleHours;
    const pipelineInterval = cycleMinutes / pipelineCount;
    const parts = (startTime || '00:00:00').split(':').map((s) => parseInt(s, 10) || 0);
    const startMinutes = (parts[0] || 0) * 60 + (parts[1] || 0);
    const startSeconds = parts[2] || 0;
    const out: Array<{ pipeline_id: string | number | undefined; trigger_time: string }> = [];
    pipelines.forEach((p, pipelineIdx) => {
      const pipelineStart = (startMinutes + pipelineIdx * pipelineInterval) % (24 * 60);
      for (let cycle = 0; cycle < slotsPerCycle; cycle += 1) {
        const t = Math.round(pipelineStart + cycle * cycleMinutes) % (24 * 60);
        const second = (startSeconds + envOffset) % 60;
        const hh = String(Math.floor(t / 60)).padStart(2, '0');
        const mm = String(t % 60).padStart(2, '0');
        const ss = String(second).padStart(2, '0');
        out.push({ pipeline_id: p.pipeline_id, trigger_time: `${hh}:${mm}:${ss}` });
      }
    });
    return out;
  }

  const result: Record<string, GeneratedTimedTask[]> = {};
  const skipped: SkippedTimedTask[] = [];
  for (const p of pipelines) {
    const list: GeneratedTimedTask[] = [];
    const envs = p.env_ips && p.env_ips.length > 0 ? p.env_ips : [''];
    envs.forEach((env, envIdx) => {
      const seen = new Set<string>();
      const sched = envSchedules[env] || { mode: 'cycle', cycleHours: 6, startTime: '00:00:00', customTasks: [] };
      let slots: Array<{ pipeline_id: string | number | undefined; trigger_time: string }>;
      if (sched.mode === 'custom') {
        slots = [];
        for (const tt of sched.customTasks || []) {
          const times = [
            ...new Set(
              String(tt.trigger_time || '')
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            ),
          ].sort();
          for (const time of times) {
            const [h, m, sec = '0'] = String(time).split(':');
            const second = (parseInt(sec, 10) || 0) + envIdx;
            const shifted = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(second % 60).padStart(2, '0')}`;
            slots.push({ pipeline_id: p.pipeline_id, trigger_time: shifted });
          }
        }
      } else {
        slots = cycleSlotsForEnv(env, envIdx, sched.cycleHours || 6, sched.startTime || '00:00:00');
      }
      for (const s of slots) {
        if (s.pipeline_id !== p.pipeline_id) continue;
        if (!s.trigger_time) continue;
        if (seen.has(s.trigger_time)) {
          skipped.push({ name: p.name, env, trigger_time: s.trigger_time, reason: '同一流水线 trigger_time 重复' });
          continue;
        }
        seen.add(s.trigger_time);
        list.push({
          trigger_date: [...ALL_WEEKDAYS],
          trigger_time: s.trigger_time,
          ENV_VERSION: env,
          custom_tag: env,
        });
      }
    });
    result[String(p.pipeline_id)] = list;
  }
  return { tasksByPipeline: result, skipped };
}

function triggerDateStr(dateArr: number[] | undefined): string {
  return [...(dateArr || [])].sort((a, b) => a - b).join(',');
}

function variablesStr(vars: TimedTaskVariable[] | undefined): string {
  return [...(vars || [])]
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))
    .map((v) => `${v.name}=${v.value}`)
    .join(';');
}

function tasksHaveSameCommonFields(a: TimedTaskEntry, b: TimedTaskEntry): boolean {
  return (
    (a.repo_url || '') === (b.repo_url || '') &&
    (a.branch || 'master') === (b.branch || 'master') &&
    (a.tag || '') === (b.tag || '') &&
    triggerDateStr(a.trigger_date) === triggerDateStr(b.trigger_date) &&
    variablesStr(a.variables) === variablesStr(b.variables)
  );
}

/** 公共字段相同的定时任务合并为一张合并态卡片（旧 groupTimedTasks 等价） */
export function groupTimedTasks(tasks: TimedTaskEntry[] | null | undefined): TimedTaskEntry[] {
  if (!tasks || tasks.length === 0) return [defaultTimedTask()];
  const groups: TimedTaskEntry[][] = [];
  tasks.forEach((task, i) => {
    const withIndex: TimedTaskEntry = { ...task, _original_index: i + 1 };
    const existing = groups.find((g) => tasksHaveSameCommonFields(g[0], withIndex));
    if (existing) existing.push(withIndex);
    else groups.push([withIndex]);
  });
  let groupNum = 0;
  const out: TimedTaskEntry[] = [];
  for (const members of groups) {
    groupNum += 1;
    if (members.length === 1) {
      const t = members[0];
      out.push({
        repo_url: t.repo_url || '',
        branch: t.branch || 'master',
        trigger_time: t.trigger_time || '00:00:00',
        trigger_date: t.trigger_date || [...ALL_WEEKDAYS],
        variables: (t.variables || []).map((v) => ({ name: v.name || '', value: v.value || '' })),
        tag: t.tag || '',
        is_active: t.is_active !== false,
        _crh_id: t._crh_id || null,
        _group_id: null,
        _expanded: false,
        _original_index: t._original_index,
      });
    } else {
      const sortedMembers = [...members].sort((a, b) => String(a.trigger_time).localeCompare(String(b.trigger_time)));
      const triggerTimes = sortedMembers.map((m) => m.trigger_time);
      const parent = sortedMembers[0];
      out.push({
        repo_url: parent.repo_url || '',
        branch: parent.branch || 'master',
        trigger_time: triggerTimes.join(','),
        trigger_date: parent.trigger_date || [...ALL_WEEKDAYS],
        variables: (parent.variables || []).map((v) => ({ name: v.name || '', value: v.value || '' })),
        tag: parent.tag || '',
        is_active: parent.is_active !== false,
        _group_id: `group-${groupNum}`,
        _expanded: false,
        _trigger_times: triggerTimes,
        _original_members: sortedMembers,
        _original_index: parent._original_index,
      });
    }
  }
  return out;
}

export interface QuickGenerateOutcome {
  ok: boolean;
  error?: string;
  customTasks?: TimedTaskEntry[];
  acceptedCount?: number;
  conflicts?: string[];
  total?: number;
  toastMessage?: string;
  toastType?: 'success' | 'info' | 'error';
  countHint?: string;
}

/** 触发时间 HH:MM:SS 格式与取值范围（00:00:00 ~ 23:59:59） */
export function isValidHhmmss(value: string): boolean {
  const m = /^(\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!m) return false;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = Number(m[3]);
  return hour <= 23 && minute <= 59 && second <= 59;
}

/** 环境自定义区一键生成：校验时间/日期、与现有 trigger_time 冲突跳过（旧 onEnvQuickGenerate 等价） */
export function quickGenerateCustomTasks(
  env: string,
  tasks: TimedTaskEntry[],
  timesInput: string,
  triggerDate: number[],
): QuickGenerateOutcome {
  const times = String(timesInput || '')
    .trim()
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (times.length === 0) return { ok: false, error: '请填写触发时间' };
  if (triggerDate.length === 0) return { ok: false, error: '请至少选择一天' };
  const formattedTimes = times.map((t) => {
    const parts = t.split(':');
    if (parts.length === 2) parts.push('00');
    return parts.map((p) => p.padStart(2, '0')).join(':');
  });
  for (const ft of formattedTimes) {
    if (!isValidHhmmss(ft)) {
      return { ok: false, error: `触发时间 "${ft}" 格式错误，应为 HH:MM 或 HH:MM:SS` };
    }
  }
  const newTasks: TimedTaskEntry[] = formattedTimes.map((ft) => ({
    repo_url: DEFAULT_TIMED_TASK_REPO_URL,
    branch: DEFAULT_TIMED_TASK_BRANCH,
    trigger_time: ft,
    trigger_date: [...triggerDate],
    variables: [
      { name: 'ENV_VERSION', value: env },
      { name: 'custom_tag', value: env },
    ],
    tag: env,
    is_active: true,
  }));
  const existingTimes = new Set<string>();
  for (const t of tasks || []) {
    for (const time of String(t.trigger_time || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)) {
      existingTimes.add(time);
    }
  }
  const accepted: TimedTaskEntry[] = [];
  const conflicts: string[] = [];
  for (const t of newTasks) {
    if (existingTimes.has(t.trigger_time)) conflicts.push(t.trigger_time);
    else {
      accepted.push(t);
      existingTimes.add(t.trigger_time);
    }
  }
  if (accepted.length === 0) {
    return {
      ok: false,
      error: `所有 ${conflicts.length} 条均与现有 trigger_time 冲突，已全部跳过：${conflicts.join('、')}`,
    };
  }
  const merged = groupTimedTasks([...(tasks || []), ...accepted]);
  const total = merged.length;
  const countHint = `已追加 ${accepted.length} 条，共 ${total} 条（环境 ${env}）`;
  if (conflicts.length > 0) {
    return {
      ok: true,
      customTasks: merged,
      acceptedCount: accepted.length,
      conflicts,
      total,
      countHint,
      toastType: 'info',
      toastMessage: `追加 ${accepted.length} 条（共 ${total}），跳过 ${conflicts.length} 条冲突：${conflicts.join('、')}`,
    };
  }
  return {
    ok: true,
    customTasks: merged,
    acceptedCount: accepted.length,
    conflicts,
    total,
    countHint,
    toastType: 'success',
    toastMessage: `已为环境 ${env} 追加 ${accepted.length} 条定时任务（共 ${total}）`,
  };
}

/** 环境手风琴行摘要（旧 schedSummary 等价） */
export function scheduleSummaryText(schedule: EnvSchedule | undefined): string {
  if (!schedule) return '';
  if (schedule.mode === 'custom') {
    let n = 0;
    for (const tt of schedule.customTasks || []) {
      n += String(tt.trigger_time || '')
        .split(',')
        .filter((t) => t.trim()).length;
    }
    return `自定义 · ${n} 条`;
  }
  const h = schedule.cycleHours || 6;
  return `周期: 每${h}h @${schedule.startTime || '00:00:00'}`;
}

export function isDefaultSchedule(schedule: EnvSchedule | undefined): boolean {
  if (!schedule) return false;
  return (
    schedule.mode === 'cycle' &&
    (schedule.cycleHours || 6) === 6 &&
    (schedule.startTime || '00:00:00') === '00:00:00'
  );
}

/** 自定义模式逐卡片校验（旧 submitSceneTimedTasks 中的循环校验等价） */
export function validateCustomScheduleTasks(env: string, tasks: TimedTaskEntry[]): string | null {
  for (let i = 0; i < (tasks || []).length; i += 1) {
    const t = tasks[i];
    if (!t.trigger_time) return `环境 ${env}: #${i + 1}: 触发时间不能为空`;
    const times = String(t.trigger_time)
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    for (const time of times) {
      if (!isValidHhmmss(time)) return `环境 ${env}: #${i + 1}: 触发时间 "${time}" 格式错误`;
    }
    if (!t.trigger_date || t.trigger_date.length === 0) return `环境 ${env}: #${i + 1}: 请至少选择一天`;
  }
  return null;
}

export function validateAllCustomSchedules(
  envs: string[],
  schedules: Record<string, EnvSchedule>,
): string | null {
  for (const env of envs) {
    const sched = schedules[env];
    if (!sched) continue;
    if (sched.mode === 'custom') {
      const error = validateCustomScheduleTasks(env, sched.customTasks || []);
      if (error) return error;
      continue;
    }
    const st = sched.startTime || '00:00:00';
    if (!/^\d{1,2}:\d{2}(:\d{2})?$/.test(st)) {
      return `环境 ${env}: 起始时间格式应为 HH:MM 或 HH:MM:SS`;
    }
    const [h, m, s = 0] = st.split(':').map((x) => Number(x));
    if (h > 23 || m > 59 || s > 59) {
      return `环境 ${env}: 起始时间 "${st}" 超出有效范围`;
    }
  }
  return null;
}

export interface CyclePreviewDot {
  leftPct: string;
  title: string;
}

export interface CyclePreviewModel {
  ok: boolean;
  error?: string;
  totalTasks: number;
  pipelineIntervalText: string;
  densityText: string;
  dots: CyclePreviewDot[];
}

function isValidStartTime(value: string): boolean {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!m) return false;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = m[3] === undefined ? 0 : Number(m[3]);
  return hour <= 23 && minute <= 59 && second <= 59;
}

/** 单环境周期预览（旧 renderEnvCyclePreview 等价） */
export function buildCyclePreview(
  pipelines: TimedPipelineRef[],
  schedule: EnvSchedule,
  env: string,
): CyclePreviewModel {
  const startTime = schedule.startTime || '00:00:00';
  if (!isValidStartTime(startTime)) {
    return {
      ok: false,
      error: '起始时间格式应为 HH:MM 或 HH:MM:SS',
      totalTasks: 0,
      pipelineIntervalText: '',
      densityText: '',
      dots: [],
    };
  }
  const normalizedTime = startTime.split(':').length === 2 ? `${startTime}:00` : startTime;
  const singleEnvPipelines = pipelines.map((p) => ({ ...p, env_ips: [env] }));
  const schedForEnv: EnvSchedule = { ...schedule, startTime: normalizedTime };
  const r = generateSceneTimedTasksPerEnv(singleEnvPipelines, { [env]: schedForEnv });
  const totalTasks = Object.values(r.tasksByPipeline).reduce((sum, ts) => sum + ts.length, 0);
  const cycleMinutes = (schedule.cycleHours || 6) * 60;
  const pipelineInterval = cycleMinutes / Math.max(1, singleEnvPipelines.length);
  const dots: CyclePreviewDot[] = [];
  for (const p of singleEnvPipelines) {
    const tasks = r.tasksByPipeline[String(p.pipeline_id)] || [];
    for (const t of tasks) {
      const [h, m] = t.trigger_time.split(':').map(Number);
      const leftPct = (((h || 0) * 60 + (m || 0)) / (24 * 60)) * 100;
      dots.push({ leftPct: `${leftPct}%`, title: `${p.name || ''} · ${t.trigger_time}` });
    }
  }
  return {
    ok: true,
    totalTasks,
    pipelineIntervalText: `${pipelineInterval.toFixed(1)}`,
    densityText: `~${pipelineInterval > 0 ? Math.round(60 / pipelineInterval) : 0}`,
    dots,
  };
}

export interface WeekdayCheckState {
  day: number;
  label: string;
  checked: boolean;
}

export function weekdayChecks(selectedDays: number[]): WeekdayCheckState[] {
  return WEEKDAY_LABELS.map((label, day) => ({
    day,
    label: `周${label}`,
    checked: selectedDays.includes(day),
  }));
}

export interface CrhTimedTaskPayload {
  branch: string;
  tag: string;
  repo_url: string;
  is_active: boolean;
  trigger_datetime_type: 'week';
  trigger_datetime: { trigger_date: number[]; trigger_time: string };
  variables: TimedTaskVariable[];
}

/** 单条生成结果 → CRH timed_task（旧 toCrhTask 等价） */
export function toCrhTask(
  task: GeneratedTimedTask,
  repoUrl: string,
  repoBranch: string,
): CrhTimedTaskPayload {
  const envVer = task.ENV_VERSION || '';
  return {
    branch: repoBranch || 'master',
    tag: task.custom_tag || envVer,
    repo_url: repoUrl || DEFAULT_SCENE_REPO_URL,
    is_active: true,
    trigger_datetime_type: 'week',
    trigger_datetime: {
      trigger_date: task.trigger_date,
      trigger_time: task.trigger_time,
    },
    variables: envVer
      ? [
          { name: 'ENV_VERSION', value: envVer },
          { name: 'custom_tag', value: task.custom_tag || envVer },
        ]
      : [],
  };
}

export interface TimedBatchItem {
  pipeline_info_id: number | string;
  name: string;
  timed_tasks: CrhTimedTaskPayload[];
}

export interface TimedBatchFailed {
  name: string;
  error: string;
}

export interface TimedBatchPayload {
  items: TimedBatchItem[];
  failed: TimedBatchFailed[];
}

/** 组装批量提交载荷：缺 pipeline_info_id 的流水线记入 failed，空任务跳过（旧 submitSceneTimedTasks 等价） */
export function buildTimedBatchPayload(
  pipelines: TimedPipelineRef[],
  tasksByPipeline: Record<string, GeneratedTimedTask[]>,
  repoUrl: string,
  repoBranch: string,
): TimedBatchPayload {
  const items: TimedBatchItem[] = [];
  const failed: TimedBatchFailed[] = [];
  for (const p of pipelines) {
    if (!p.pipeline_info_id) {
      failed.push({
        name: p.name || '',
        error: '缺少 pipeline_info_id，无法定位流水线（接口可能未返回该字段）',
      });
      continue;
    }
    const ttList = tasksByPipeline[String(p.pipeline_id)] || [];
    if (ttList.length === 0) continue;
    items.push({
      pipeline_info_id: p.pipeline_info_id,
      name: p.name || '',
      timed_tasks: ttList.map((t) => toCrhTask(t, repoUrl, repoBranch)),
    });
  }
  return { items, failed };
}

export interface BatchSubmitResponse {
  error?: string;
  results?: {
    success?: Array<Record<string, unknown>>;
    failed?: Array<Record<string, unknown>>;
  };
  [key: string]: unknown;
}

export interface BatchSubmitOutcome {
  ok: boolean;
  succ: number;
  fail: number;
  durationSeconds: string;
  message: string;
  toastType: 'success' | 'error';
  failedList: TimedBatchFailed[];
}

/** 解析批量提交接口结果并生成旧实现口径的提示（旧 submitSceneTimedTasks 结果分支等价） */
export function summarizeBatchSubmit(
  response: unknown,
  startedAt: number,
  now: number,
  preFailed: TimedBatchFailed[],
): BatchSubmitOutcome {
  const result = (response || {}) as BatchSubmitResponse;
  const rResults = result.results;
  if (result.error || !rResults) {
    throw new Error(result.error || '接口返回异常');
  }
  const okList = Array.isArray(rResults.success) ? rResults.success : [];
  const failList = Array.isArray(rResults.failed) ? rResults.failed : [];
  const succ = okList.length;
  const failedList = [...preFailed];
  for (const f of failList) {
    const name = typeof f?.name === 'string' ? f.name : '';
    const error = typeof f?.error === 'string' ? f.error : '未知错误';
    failedList.push({ name, error });
  }
  const fail = failList.length;
  const durationSeconds = ((now - startedAt) / 1000).toFixed(1);
  if (fail > 0) {
    const lines = failedList.map((f) => `• ${f.name || '(无名)'}: ${f.error || '未知错误'}`);
    return {
      ok: false,
      succ,
      fail,
      durationSeconds,
      failedList,
      toastType: 'error',
      message: `成功 ${succ} 条，失败 ${fail} 条（耗时 ${durationSeconds}s）\n${lines.join('\n')}`,
    };
  }
  return {
    ok: true,
    succ,
    fail,
    durationSeconds,
    failedList,
    toastType: 'success',
    message: `场景定时任务配置完成：成功 ${succ} 条流水线（耗时 ${durationSeconds}s）`,
  };
}

/** 场景流水线详情页链接（旧 openPipelineDetailInNewTab 的 URL 构造等价） */
export function pipelineDetailUrl(pathname: string, search: string, pipelineId: number | string): string {
  return `${pathname}${search || ''}#pipeline-detail?pipeline_id=${encodeURIComponent(String(pipelineId))}`;
}

/** 添加流水线视图分组（旧 switchManagePipelinesToAdd 的 loading/error 文案） */
export const SCENE_PIPELINE_LOAD_ERROR_PREFIX = '获取流水线列表失败: ';
export const SCENE_PIPELINES_EMPTY_TEXT = '该场景还没有关联流水线';
export const SCENE_ADD_EMPTY_TEXT = '无可用流水线';
export const SCENE_CREATE_SUCCESS_TEXT = '场景创建成功';
export const SCENE_UPDATE_SUCCESS_TEXT = '场景更新成功';
export const SCENE_DELETE_SUCCESS_TEXT = '场景已删除';
export const SCENE_NAME_REQUIRED_TEXT = '请输入场景名称';
export const SCENE_TIMED_NO_AUTH_TEXT = '修改定时任务需要 CRH 令牌和 IPD 令牌，请在设置页面配置';
export const SCENE_TIMED_NO_ENV_TEXT = '⚠ 请先在上面填写至少一个环境 IP，定时任务才能知道在哪里跑';
export const SCENE_TIMED_STRATEGY_INTRO = '覆盖场景下';
export const SCENE_TIMED_FOOTER_HINT = '提交时按「每条流水线 × 每个环境」展开';
export const SCENE_TIMED_CYCLE_DESC =
  '提交时按场景下每条流水线的 env_ips 自动展开：每条流水线 × 每个已配环境 = 一条定时任务，环境 IP 通过 ENV_VERSION 变量区分。无需在此处输入环境。';
export const SCENE_TIMED_REPO_NOTE =
  'CRH 保存流水线时强制校验 repo_url 必须为合法 git URL。空值会报「无效的 git 链接: .git」导致定时任务无法持久化到 CRH。此值会在提交时随每条流水线一起发送。';
