/**
 * 环境流水线总览与环境流水线矩阵纯逻辑（迁移自旧 Web_UI/pages/test-suite.js）。
 *
 * 职责：时间范围判断、单环境统计、总览三时段统计、环境概览卡、触发时间轴、环境矩阵的数据建模。
 * 数据来源：GET /api/env-pipelines（环境行，pipelines[].recent_builds / last_execution_time）。
 * 口径（与旧实现保持一致）：
 *  - today = 今天 00:00 ~ 明天 00:00；yesterday = 昨天 00:00 ~ 今天 00:00；7days = 今天 00:00 往前 6 天起；
 *  - 单环境统计按每条流水线的 recent_builds（无该字段时回退 last_execution_time 单条记录）计入时段内次数；
 *  - 状态映射：success/completed/已完成=通过；failed/failure/失败/fail/breakoff=失败；
 *    running/in_progress/执行中/ongoing=执行中；pending/queued/待执行/preparing=待执行；其余=未触发；
 *  - 矩阵与时间轴按旧实现使用「最新一条构建」判定是否在时段内。
 * 约定：不访问 DOM 与接口，时间由参数 now 注入，便于单测固定时间。
 */
import type { LegacyResponse } from '../../api/pipeline';

export type EnvPipelineTimeRange = 'today' | 'yesterday' | '7days';

export const ENV_PIPELINE_RANGES: readonly EnvPipelineTimeRange[] = ['today', 'yesterday', '7days'];

/** 矩阵与概览使用的时段文案（旧实现同文案）。 */
export const ENV_RANGE_LABELS: Record<EnvPipelineTimeRange, string> = {
  today: '今天',
  yesterday: '昨天',
  '7days': '最近 7 天',
};

/** 矩阵时间范围按钮文案（旧实现按钮文案无空格）。 */
export const ENV_MATRIX_RANGE_LABELS: Record<EnvPipelineTimeRange, string> = {
  today: '今天',
  yesterday: '昨天',
  '7days': '最近7天',
};

/** 时间轴标题中的时段文案。 */
export const ENV_TIMELINE_RANGE_LABELS: Record<EnvPipelineTimeRange, string> = {
  today: '今天 24h',
  yesterday: '昨天 24h',
  '7days': '最近 7 天',
};

/** 环境概览默认展示数量（旧实现 ENV_PIPELINE_SUMMARY_PREVIEW）。 */
export const ENV_SUMMARY_PREVIEW = 12;

export type EnvStatusTone = 'pass' | 'fail' | 'run' | 'pending' | 'other';

export const ENV_BUILD_STATUS_LABELS: Record<Exclude<EnvStatusTone, 'other'>, string> = {
  pass: '通过',
  fail: '失败',
  run: '执行中',
  pending: '待执行',
};

export interface EnvPipelineBuild {
  status?: string;
  last_execution_time?: string;
  [key: string]: unknown;
}

export interface EnvPipelineSummary {
  name?: string;
  is_active?: boolean | number | string | null;
  status?: string;
  last_execution_time?: string;
  recent_builds?: EnvPipelineBuild[];
  [key: string]: unknown;
}

export interface EnvPipelineEnvRow {
  env_ip?: string;
  product?: string;
  version?: string;
  purpose?: string;
  status?: string;
  pipelines?: EnvPipelineSummary[];
  [key: string]: unknown;
}

export interface EnvStatusMeta {
  tone: EnvStatusTone;
  label: string;
}

export interface EnvPipelineStats {
  pass: number;
  fail: number;
  run: number;
  pending: number;
  notStart: number;
  /** 启用的关联流水线数（is_active !== false）。 */
  total: number;
  /** 关联流水线总数。 */
  totalAssoc: number;
  /** 时段内计数的构建次数。 */
  totalRuns: number;
}

export interface EnvOverviewRangeStats {
  key: EnvPipelineTimeRange;
  label: string;
  runs: number;
  pass: number;
  fail: number;
  rate: number;
}

export interface EnvSummaryRow {
  row: EnvPipelineEnvRow;
  envIp: string;
  stats: EnvPipelineStats;
  totalRun: number;
  passRate: number;
}

export interface EnvMatrixBadge {
  key: string;
  name: string;
  label: string;
  tone: EnvStatusTone;
  inRange: boolean;
  timeLabel: string;
  title: string;
}

export interface EnvMatrixRow {
  envIp: string;
  product: string;
  version: string;
  purpose: string;
  statusLabel: string;
  statusTone: EnvStatusTone;
  stats: EnvPipelineStats;
  totalPipelines: number;
  runPipelines: number;
  badges: EnvMatrixBadge[];
}

export interface EnvMatrixModel {
  rangeLabel: string;
  totalEnvs: number;
  totalPipelines: number;
  totalFailed: number;
  rows: EnvMatrixRow[];
}

export interface EnvTimelineTick {
  index: number;
  label: string;
  leftPct: number;
}

export interface EnvTimelineDot {
  key: string;
  pct: number;
  tone: EnvStatusTone;
  count: number;
  size: number;
  title: string;
}

export interface EnvTimelineLane {
  envIp: string;
  hasFail: boolean;
  stats: EnvPipelineStats;
  totalRun: number;
  dots: EnvTimelineDot[];
}

export interface EnvTimelineHeatBin {
  index: number;
  count: number;
  level: number;
  title: string;
}

export interface EnvTimelineModel {
  rangeLabel: string;
  rangeStart: Date;
  rangeEnd: Date;
  ticks: EnvTimelineTick[];
  lanes: EnvTimelineLane[];
  heatBins: EnvTimelineHeatBin[];
  heatBinCount: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const TIMELINE_TICKS = 6;
const HEAT_BINS_7DAYS = 56;
const HEAT_BINS_24H = 48;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function readString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

function readBuild(value: unknown): EnvPipelineBuild | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  return {
    ...record,
    status: readString(record.status),
    last_execution_time: readString(record.last_execution_time),
  };
}

function readPipeline(value: unknown): EnvPipelineSummary | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const rawActive = record.is_active;
  const active =
    typeof rawActive === 'boolean' || typeof rawActive === 'number' || typeof rawActive === 'string' || rawActive === null
      ? rawActive
      : undefined;
  let builds: EnvPipelineBuild[] | undefined;
  if (Array.isArray(record.recent_builds)) {
    builds = [];
    for (const item of record.recent_builds) {
      const build = readBuild(item);
      if (build) builds.push(build);
    }
  }
  return {
    ...record,
    name: readString(record.name),
    is_active: active,
    status: readString(record.status),
    last_execution_time: readString(record.last_execution_time),
    recent_builds: builds,
  };
}

function readEnvRow(value: unknown): EnvPipelineEnvRow | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  let pipelines: EnvPipelineSummary[] | undefined;
  if (Array.isArray(record.pipelines)) {
    pipelines = [];
    for (const item of record.pipelines) {
      const pipeline = readPipeline(item);
      if (pipeline) pipelines.push(pipeline);
    }
  }
  return {
    ...record,
    env_ip: readString(record.env_ip),
    product: readString(record.product),
    version: readString(record.version),
    purpose: readString(record.purpose),
    status: readString(record.status),
    pipelines,
  };
}

/** 从接口响应（`{data: []}` 或裸数组）中提取环境行，过滤非法项。 */
export function extractEnvPipelineRows(payload: unknown): EnvPipelineEnvRow[] {
  let source: unknown = payload;
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    source = (payload as LegacyResponse).data;
  }
  if (!Array.isArray(source)) return [];
  const rows: EnvPipelineEnvRow[] = [];
  for (const item of source) {
    const row = readEnvRow(item);
    if (row) rows.push(row);
  }
  return rows;
}

/** 从接口响应中识别错误文案；无错误返回空串。 */
export function envPipelinesErrorText(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return '';
  const record = payload as Record<string, unknown>;
  const failed = record.success === false || Boolean(record.error);
  if (!failed) return '';
  for (const key of ['error', 'message', 'msg'] as const) {
    const value = record[key];
    if (typeof value === 'string' && value) return value;
  }
  return '加载环境流水线失败';
}

export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function parseEnvTime(value: string | undefined | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 判断时间是否落在所选时段内（与旧 `_envPipelineInTimeRange` 一致）。 */
export function isEnvPipelineInTimeRange(
  timeStr: string | undefined | null,
  range: EnvPipelineTimeRange,
  now: Date = new Date(),
): boolean {
  const time = parseEnvTime(timeStr);
  if (!time) return false;
  const startToday = startOfLocalDay(now).getTime();
  const stamp = time.getTime();
  if (range === 'today') return stamp >= startToday && stamp < startToday + DAY_MS;
  if (range === 'yesterday') return stamp >= startToday - DAY_MS && stamp < startToday;
  if (range === '7days') return stamp >= startToday - 6 * DAY_MS && stamp < startToday + DAY_MS;
  return false;
}

/** 时间轴/热力条使用的时段起止（7days 末端为明天 00:00）。 */
export function resolveEnvRangeBounds(
  range: EnvPipelineTimeRange,
  now: Date = new Date(),
): { start: Date; end: Date } {
  const startToday = startOfLocalDay(now);
  const startMs = startToday.getTime();
  if (range === 'today') return { start: new Date(startMs), end: new Date(startMs + DAY_MS) };
  if (range === 'yesterday') return { start: new Date(startMs - DAY_MS), end: new Date(startMs) };
  return { start: new Date(startMs - 6 * DAY_MS), end: new Date(startMs + DAY_MS) };
}

export function classifyEnvBuildStatus(status: string | undefined | null): EnvStatusTone {
  const value = (status ?? '').toLowerCase();
  if (value === 'success' || value === 'completed' || value === '已完成') return 'pass';
  if (value === 'running' || value === 'in_progress' || value === '执行中' || value === 'ongoing') return 'run';
  if (value === 'failed' || value === 'failure' || value === '失败' || value === 'fail' || value === 'breakoff') {
    return 'fail';
  }
  if (value === 'pending' || value === 'queued' || value === '待执行' || value === 'preparing') return 'pending';
  return 'other';
}

/** 环境自身状态（idle/running/error）的展示映射。 */
export function envStatusMeta(status: string | undefined | null): EnvStatusMeta {
  const value = (status ?? '').toLowerCase();
  if (value === 'idle') return { tone: 'pass', label: '空闲' };
  if (value === 'running') return { tone: 'run', label: '在跑' };
  if (value === 'error') return { tone: 'fail', label: '异常' };
  return { tone: 'other', label: '未知' };
}

/** 取得单条流水线的构建记录：有 recent_builds 字段则原样使用（含空数组），否则回退单条记录。 */
export function envPipelineBuilds(pipeline: EnvPipelineSummary): EnvPipelineBuild[] {
  if (Array.isArray(pipeline.recent_builds)) return pipeline.recent_builds;
  if (pipeline.last_execution_time) {
    return [{ status: pipeline.status, last_execution_time: pipeline.last_execution_time }];
  }
  return [];
}

/** 单环境时段统计（与旧 `_envPipelineStats` 一致）。 */
export function computeEnvPipelineStats(
  row: EnvPipelineEnvRow,
  range: EnvPipelineTimeRange,
  now: Date = new Date(),
): EnvPipelineStats {
  const pipelines = Array.isArray(row.pipelines) ? row.pipelines : [];
  const activeCount = pipelines.filter((pipeline) => pipeline.is_active !== false).length;
  let pass = 0;
  let fail = 0;
  let run = 0;
  let pending = 0;
  let notStart = 0;
  let countedBuilds = 0;
  for (const pipeline of pipelines) {
    const builds = envPipelineBuilds(pipeline);
    if (builds.length === 0) {
      notStart += 1;
      continue;
    }
    let pipelineRuns = 0;
    for (const build of builds) {
      if (!isEnvPipelineInTimeRange(build.last_execution_time, range, now)) continue;
      countedBuilds += 1;
      pipelineRuns += 1;
      const tone = classifyEnvBuildStatus(build.status);
      if (tone === 'pass') pass += 1;
      else if (tone === 'fail') fail += 1;
      else if (tone === 'run') run += 1;
      else if (tone === 'pending') pending += 1;
      else notStart += 1;
    }
    if (pipelineRuns === 0) notStart += 1;
  }
  return { pass, fail, run, pending, notStart, total: activeCount, totalAssoc: pipelines.length, totalRuns: countedBuilds };
}

/** 总览三个时段的执行次数/通过/失败/通过率。 */
export function computeEnvOverviewStats(rows: EnvPipelineEnvRow[], now: Date = new Date()): EnvOverviewRangeStats[] {
  const envRows = Array.isArray(rows) ? rows : [];
  return ENV_PIPELINE_RANGES.map((range) => {
    let runs = 0;
    let pass = 0;
    let fail = 0;
    for (const row of envRows) {
      for (const pipeline of row.pipelines ?? []) {
        for (const build of envPipelineBuilds(pipeline)) {
          if (!isEnvPipelineInTimeRange(build.last_execution_time, range, now)) continue;
          runs += 1;
          const tone = classifyEnvBuildStatus(build.status);
          if (tone === 'pass') pass += 1;
          else if (tone === 'fail') fail += 1;
        }
      }
    }
    const rate = runs > 0 ? Math.round((pass / runs) * 100) : 0;
    return { key: range, label: ENV_RANGE_LABELS[range], runs, pass, fail, rate };
  });
}

/** 环境概览行（按失败数降序、并列按时段内触发总数降序）。 */
export function buildEnvSummaryRows(
  rows: EnvPipelineEnvRow[],
  range: EnvPipelineTimeRange,
  now: Date = new Date(),
): EnvSummaryRow[] {
  const envRows = Array.isArray(rows) ? rows : [];
  const items = envRows.map((row) => {
    const stats = computeEnvPipelineStats(row, range, now);
    const totalRun = stats.pass + stats.fail + stats.run + stats.pending;
    const passRate = totalRun > 0 ? Math.round((stats.pass / totalRun) * 100) : 0;
    return { row, envIp: row.env_ip || '-', stats, totalRun, passRate };
  });
  items.sort((a, b) => b.stats.fail - a.stats.fail || b.totalRun - a.totalRun);
  return items;
}

export type EnvRateLevel = 'high' | 'mid' | 'low';

/** 通过率颜色分档（>=80 绿、>=50 橙、否则红）。 */
export function envPassRateLevel(rate: number): EnvRateLevel {
  if (rate >= 80) return 'high';
  if (rate >= 50) return 'mid';
  return 'low';
}

function formatMonthDayTime(date: Date): string {
  return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 环境流水线矩阵模型（与旧 `renderEnvPipelineMatrixEnvView` 一致：每流水线只看最新一条构建）。 */
export function buildEnvMatrixModel(
  rows: EnvPipelineEnvRow[],
  range: EnvPipelineTimeRange,
  now: Date = new Date(),
): EnvMatrixModel {
  const envRows = Array.isArray(rows) ? rows : [];
  const pipelineNames = new Set<string>();
  const entries: EnvMatrixRow[] = [];
  for (const row of envRows) {
    const pipelines = Array.isArray(row.pipelines) ? row.pipelines : [];
    const envIp = row.env_ip || '-';
    const statusMeta = envStatusMeta(row.status);
    let pass = 0;
    let fail = 0;
    let run = 0;
    let pending = 0;
    let notRun = 0;
    const statusKeys = new Map<string, boolean>();
    const badges: EnvMatrixBadge[] = [];
    pipelines.forEach((pipeline, index) => {
      const name = pipeline.name || '';
      pipelineNames.add(name);
      const builds = envPipelineBuilds(pipeline);
      const latest = builds[0];
      const inRange = latest ? isEnvPipelineInTimeRange(latest.last_execution_time, range, now) : false;
      if (inRange) {
        const tone = classifyEnvBuildStatus(latest?.status);
        if (tone === 'pass') pass += 1;
        else if (tone === 'fail') fail += 1;
        else if (tone === 'run') run += 1;
        else if (tone === 'pending') pending += 1;
        else notRun += 1;
      } else {
        notRun += 1;
      }
      statusKeys.set(name, inRange || statusKeys.get(name) === true);
      const rawStatus = latest?.status || '';
      const tone = inRange ? classifyEnvBuildStatus(rawStatus) : 'other';
      const label = inRange
        ? tone === 'other'
          ? rawStatus || '-'
          : ENV_BUILD_STATUS_LABELS[tone]
        : '未触发';
      const timeLabel = inRange ? (() => {
        const time = parseEnvTime(latest?.last_execution_time);
        return time ? formatMonthDayTime(time) : '';
      })() : '';
      badges.push({
        key: `${envIp}-${index}-${name}`,
        name,
        label,
        tone,
        inRange,
        timeLabel,
        title: `${name} · ${label} · ${timeLabel || '-'}`,
      });
    });
    let runPipelines = 0;
    for (const active of statusKeys.values()) {
      if (active) runPipelines += 1;
    }
    entries.push({
      envIp,
      product: row.product || '-',
      version: row.version || '-',
      purpose: row.purpose || '-',
      statusLabel: statusMeta.label,
      statusTone: statusMeta.tone,
      stats: {
        pass,
        fail,
        run,
        pending,
        notStart: notRun,
        total: pipelines.filter((pipeline) => pipeline.is_active !== false).length,
        totalAssoc: pipelines.length,
        totalRuns: runPipelines,
      },
      totalPipelines: pipelines.length,
      runPipelines,
      badges,
    });
  }
  entries.sort((a, b) => b.stats.fail - a.stats.fail || b.runPipelines - a.runPipelines);
  const totalFailed = entries.reduce((sum, entry) => sum + entry.stats.fail, 0);
  return {
    rangeLabel: ENV_MATRIX_RANGE_LABELS[range],
    totalEnvs: envRows.length,
    totalPipelines: pipelineNames.size,
    totalFailed,
    rows: entries,
  };
}

function heatLevel(count: number, max: number): number {
  if (count <= 0) return 0;
  if (max <= 1) return 4;
  return Math.min(4, Math.floor((Math.log(count + 1) / Math.log(max + 1)) * 4) + 1);
}

function formatHeatTime(date: Date, range: EnvPipelineTimeRange): string {
  const monthDay = `${date.getMonth() + 1}/${date.getDate()}`;
  if (range === '7days') return `${monthDay} ${pad2(date.getHours())}:00`;
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 触发时间轴模型（与旧 `renderEnvPipelineTimeline` 一致：桶聚合、热力条与刻度）。 */
export function buildEnvTimeline(
  rows: EnvPipelineEnvRow[],
  range: EnvPipelineTimeRange,
  now: Date = new Date(),
): EnvTimelineModel {
  const envRows = Array.isArray(rows) ? rows : [];
  const { start, end } = resolveEnvRangeBounds(range, now);
  const span = end.getTime() - start.getTime();
  const spanHours = span / HOUR_MS;
  const tickStepHours = range === '7days' ? 24 : 4;
  const ticks: EnvTimelineTick[] = [];
  for (let i = 0; i <= TIMELINE_TICKS; i += 1) {
    const hours = i * tickStepHours;
    let label: string;
    if (range === '7days') {
      const date = new Date(start.getTime() + hours * HOUR_MS);
      label = `${date.getMonth() + 1}/${date.getDate()}`;
    } else {
      label = `${pad2(hours)}:00`;
    }
    ticks.push({ index: i, label, leftPct: (hours / spanHours) * 100 });
  }
  const heatBinCount = range === '7days' ? HEAT_BINS_7DAYS : HEAT_BINS_24H;
  const heatCounts = new Array<number>(heatBinCount).fill(0);
  const lanes: EnvTimelineLane[] = envRows.map((row, laneIndex) => {
    const envIp = row.env_ip || '-';
    const stats = computeEnvPipelineStats(row, range, now);
    const totalRun = stats.pass + stats.fail + stats.run + stats.pending;
    interface LaneEvent {
      pct: number;
      tone: EnvStatusTone;
      name: string;
      statusRaw: string;
      timeLabel: string;
    }
    const events: LaneEvent[] = [];
    for (const pipeline of row.pipelines ?? []) {
      for (const build of envPipelineBuilds(pipeline)) {
        if (!isEnvPipelineInTimeRange(build.last_execution_time, range, now)) continue;
        const time = parseEnvTime(build.last_execution_time);
        if (!time) continue;
        const ratio = (time.getTime() - start.getTime()) / span;
        const pct = Math.max(0, Math.min(100, ratio * 100));
        const tone = classifyEnvBuildStatus(build.status);
        const statusRaw = build.status || '';
        events.push({
          pct,
          tone,
          name: pipeline.name || '',
          statusRaw,
          timeLabel: formatMonthDayTime(time),
        });
        const bin = Math.min(heatBinCount - 1, Math.max(0, Math.floor(ratio * heatBinCount)));
        heatCounts[bin] += 1;
      }
    }
    const buckets = new Map<number, LaneEvent[]>();
    for (const event of events) {
      const bucket = Math.round(event.pct);
      const existing = buckets.get(bucket);
      if (existing) existing.push(event);
      else buckets.set(bucket, [event]);
    }
    const dots: EnvTimelineDot[] = [];
    for (const [bucket, items] of buckets) {
      const first = items[0];
      const size = items.length >= 3 ? 12 : items.length === 2 ? 10 : 8;
      dots.push({
        key: `${envIp}-${laneIndex}-${bucket}`,
        pct: first.pct,
        tone: first.tone,
        count: items.length,
        size,
        title: items.map((item) => `${item.name} · ${item.timeLabel} · ${item.statusRaw || '-'}`).join('\n'),
      });
    }
    return {
      envIp,
      hasFail: stats.fail > 0,
      stats,
      totalRun,
      dots,
    };
  });
  const heatMax = Math.max(1, ...heatCounts);
  const heatBins: EnvTimelineHeatBin[] = heatCounts.map((count, index) => {
    const binStart = new Date(start.getTime() + (index / heatBinCount) * span);
    const binEnd = new Date(start.getTime() + ((index + 1) / heatBinCount) * span);
    return {
      index,
      count,
      level: heatLevel(count, heatMax),
      title: `${formatHeatTime(binStart, range)} ~ ${formatHeatTime(binEnd, range)} · 触发 ${count} 次`,
    };
  });
  return {
    rangeLabel: ENV_TIMELINE_RANGE_LABELS[range],
    rangeStart: start,
    rangeEnd: end,
    ticks,
    lanes,
    heatBins,
    heatBinCount,
  };
}
