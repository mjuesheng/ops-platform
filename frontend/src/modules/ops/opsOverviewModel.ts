/**
 * 运维总览数据模型：把 `GET /api/ops/overview-stats` 的响应归一化为页面展示结构。
 *
 * 数据来源：`../../api/ops` 的 `OpsOverviewStatsResponse`。
 * 口径：与旧 `Web_UI/pages/ops.js` 保持一致 —— 数值字段按 `parseInt` 语义转整数（NaN 视为 0），
 * 通过率/完成率/问题率颜色阈值、事件状态映射、覆盖卡空态文案、失败操作数 Top 进度条宽度均沿用旧实现。
 * 本文件只放纯函数与展示类型，不依赖 Vue 与 DOM。
 */
import type {
  OpsMaintainerCoverage,
  OpsOverviewEnvItem,
  OpsOverviewFailTop,
  OpsOverviewRangeStat,
  OpsOverviewRecentEvent,
  OpsOverviewStatsResponse,
} from '../../api/ops';

export type OpsOverviewRangeKey = 'today' | 'yesterday' | '7days';

export const OPS_OVERVIEW_RANGE_KEYS: readonly OpsOverviewRangeKey[] = ['today', 'yesterday', '7days'];

export interface OverviewRangeView {
  key: OpsOverviewRangeKey;
  label: string;
  runs: number;
  pass: number;
  fail: number;
  rate: number;
}

export interface OverviewSummaryView {
  envCount: number;
  runs: number;
  pass: number;
  fail: number;
  rate: number;
  aiRuns: number;
  expectedEnvs: number;
  inspectedEnvs: number;
  uninspectedCount: number;
  problemCount: number;
  unconfirmedCount: number;
}

export interface FailTopView {
  env_ip: string;
  runs: number;
  fail_ulog_total: number;
  total_ulog_total: number;
  last_time: string;
  widthPct: number;
}

export interface CoverageRowView {
  maintainer: string;
  expected: number;
  inspected: number;
  problem: number;
  unconfirmed: number;
  rate: number;
  problemRate: number;
}

export type EventTone = 'fail' | 'running' | 'done';

export interface RecentEventView {
  key: string;
  id: number | string;
  timeText: string;
  env_ip: string;
  test_type: string;
  statusLabel: string;
  statusTone: EventTone;
  total: number;
  suspected_bug: number;
  pending: number;
  summaryText: string;
}

export interface CoverageEnvView {
  env_ip: string;
  maintainer: string;
}

export type CoverageCardKind = 'uninspected' | 'problem' | 'unconfirmed';

export interface CoverageCardView {
  kind: CoverageCardKind;
  title: string;
  count: number;
  color: string;
  emptyText: string;
  top: CoverageEnvView[];
  total: number;
  hasMore: boolean;
}

export interface OpsOverviewView {
  ranges: OverviewRangeView[];
  summary: OverviewSummaryView;
  failTops: FailTopView[];
  recentEvents: RecentEventView[];
  maintainerCoverage: CoverageRowView[];
  uninspectedEnvs: CoverageEnvView[];
  problemEnvs: CoverageEnvView[];
  unconfirmedEnvs: CoverageEnvView[];
}

/** 等同于旧 `_toInt`：parseInt 语义，NaN 归 0。 */
export function toInt(value: unknown): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function isOverviewRangeKey(value: string): value is OpsOverviewRangeKey {
  return OPS_OVERVIEW_RANGE_KEYS.includes(value as OpsOverviewRangeKey);
}

/** 巡检完成度（按使用人）时间范围文案。 */
export function coverageRangeLabel(range: OpsOverviewRangeKey): string {
  if (range === 'today') return '今天';
  if (range === 'yesterday') return '昨天';
  return '近 7 天';
}

/** 范围卡通过率颜色（阈值：80 / 50）。 */
export function rateColor(rate: number): string {
  if (rate >= 80) return 'var(--g)';
  if (rate >= 50) return 'var(--o)';
  return 'var(--r)';
}

/** 覆盖表完成率颜色（阈值：100 / 50）。 */
export function coverageRateColor(rate: number): string {
  if (rate >= 100) return 'var(--g)';
  if (rate >= 50) return 'var(--o)';
  return 'var(--r)';
}

/** 覆盖表问题率颜色（阈值：0 / 25）。 */
export function problemRateColor(problemRate: number): string {
  if (problemRate === 0) return 'var(--g)';
  if (problemRate <= 25) return 'var(--o)';
  return 'var(--r)';
}

/** 最近巡检事件状态归类。 */
export function eventStatusTone(status: string | undefined): EventTone {
  const normalized = String(status || '').toLowerCase();
  if (normalized === 'failed' || normalized === 'fail') return 'fail';
  if (normalized === 'pending' || normalized === 'running' || normalized === 'ai_processing') return 'running';
  return 'done';
}

export function eventStatusLabel(status: string | undefined): string {
  const tone = eventStatusTone(status);
  if (tone === 'fail') return '失败';
  if (tone === 'running') return '进行中';
  return '完成';
}

export function eventDotColor(tone: EventTone): string {
  if (tone === 'fail') return 'var(--r)';
  if (tone === 'running') return 'var(--c)';
  return 'var(--g)';
}

export function formatEventTime(createTime: string | undefined): string {
  return createTime ? new Date(createTime).toLocaleString('zh-CN') : '-';
}

export function eventSummaryText(total: number, suspectedBug: number, pending: number): string {
  return `共 ${total} 项 / 疑似BUG ${suspectedBug} / 待确认 ${pending}`;
}

/** 事件列表稳定 key：优先业务 id，缺失时用业务字段组合兜底。 */
export function eventKey(event: OpsOverviewRecentEvent): string {
  const id = event.id;
  if (id !== undefined && id !== null && id !== '') return String(id);
  return ['ev', event.env_ip ?? '', event.create_time ?? '', event.test_type ?? '', event.status ?? '', event.total ?? ''].join('|');
}

/** 失败操作数进度条宽度百分比（最小 2%，四舍五入）。 */
export function failTopWidthPct(failCount: number, maxFail: number): number {
  const denominator = Math.max(maxFail, 1);
  const pct = Math.round((failCount / denominator) * 100);
  return Math.min(100, Math.max(2, pct));
}

function normalizeCoverageEnv(env: OpsOverviewEnvItem): CoverageEnvView {
  return {
    env_ip: env.env_ip ?? '',
    maintainer: env.maintainer ?? '',
  };
}

function normalizeFailTopFail(top: OpsOverviewFailTop): Omit<FailTopView, 'widthPct'> {
  return {
    env_ip: top.env_ip ?? '',
    runs: toInt(top.runs),
    fail_ulog_total: toInt(top.fail_ulog_total),
    total_ulog_total: toInt(top.total_ulog_total),
    last_time: top.last_time ?? '',
  };
}

function normalizeRange(range: OpsOverviewRangeStat): OverviewRangeView {
  return {
    key: range.key,
    label: range.label ?? '',
    runs: toInt(range.runs),
    pass: toInt(range.pass),
    fail: toInt(range.fail),
    rate: toInt(range.rate),
  };
}

function normalizeCoverageRow(row: OpsMaintainerCoverage): CoverageRowView {
  return {
    maintainer: String(row.maintainer ?? ''),
    expected: toInt(row.expected),
    inspected: toInt(row.inspected),
    problem: toInt(row.problem),
    unconfirmed: toInt(row.unconfirmed),
    rate: toInt(row.rate),
    problemRate: toInt(row.problemRate),
  };
}

function normalizeRecentEvent(event: OpsOverviewRecentEvent): RecentEventView {
  const total = toInt(event.total);
  const suspectedBug = toInt(event.suspected_bug);
  const pending = toInt(event.pending);
  return {
    key: eventKey(event),
    id: event.id ?? '',
    timeText: formatEventTime(event.create_time),
    env_ip: event.env_ip || '-',
    test_type: event.test_type || 'AI 巡检',
    statusLabel: eventStatusLabel(event.status),
    statusTone: eventStatusTone(event.status),
    total,
    suspected_bug: suspectedBug,
    pending,
    summaryText: eventSummaryText(total, suspectedBug, pending),
  };
}

export function normalizeOverviewResponse(raw: OpsOverviewStatsResponse): OpsOverviewView {
  const summaryRaw = raw.summary ?? {};
  const summary: OverviewSummaryView = {
    envCount: toInt(summaryRaw.envCount),
    runs: toInt(summaryRaw.runs),
    pass: toInt(summaryRaw.pass),
    fail: toInt(summaryRaw.fail),
    rate: toInt(summaryRaw.rate),
    aiRuns: toInt(summaryRaw.aiRuns),
    expectedEnvs: toInt(summaryRaw.expectedEnvs),
    inspectedEnvs: toInt(summaryRaw.inspectedEnvs),
    uninspectedCount: toInt(summaryRaw.uninspectedCount),
    problemCount: toInt(summaryRaw.problemCount),
    unconfirmedCount: toInt(summaryRaw.unconfirmedCount),
  };

  const failTopsBase = (raw.failTops ?? []).map(normalizeFailTopFail);
  const maxFail = Math.max(...failTopsBase.map((item) => item.fail_ulog_total), 1);
  const failTops: FailTopView[] = failTopsBase.map((item) => ({
    ...item,
    widthPct: failTopWidthPct(item.fail_ulog_total, maxFail),
  }));

  return {
    ranges: (raw.ranges ?? []).map(normalizeRange),
    summary,
    failTops,
    recentEvents: (raw.recentEvents ?? []).map(normalizeRecentEvent),
    maintainerCoverage: (raw.maintainerCoverage ?? []).map(normalizeCoverageRow),
    uninspectedEnvs: (raw.uninspectedEnvs ?? []).map(normalizeCoverageEnv),
    problemEnvs: (raw.problemEnvs ?? []).map(normalizeCoverageEnv),
    unconfirmedEnvs: (raw.unconfirmedEnvs ?? []).map(normalizeCoverageEnv),
  };
}

/** 生成三张覆盖卡（未巡检 / 有问题 / 待确认），每张最多取前 5 个环境。 */
export function buildCoverageCards(overview: OpsOverviewView): CoverageCardView[] {
  const definitions: Array<{
    kind: CoverageCardKind;
    title: string;
    color: string;
    emptyText: string;
    count: number;
    envs: CoverageEnvView[];
  }> = [
    {
      kind: 'uninspected',
      title: '未巡检环境',
      color: 'var(--r)',
      emptyText: '所有应巡环境已巡检',
      count: overview.summary.uninspectedCount,
      envs: overview.uninspectedEnvs,
    },
    {
      kind: 'problem',
      title: '巡检有问题',
      color: 'var(--r)',
      emptyText: '当前时段巡检均正常',
      count: overview.summary.problemCount,
      envs: overview.problemEnvs,
    },
    {
      kind: 'unconfirmed',
      title: '待人工确认',
      color: 'var(--y)',
      emptyText: '当前时段已全部确认',
      count: overview.summary.unconfirmedCount,
      envs: overview.unconfirmedEnvs,
    },
  ];
  return definitions.map((definition) => ({
    kind: definition.kind,
    title: definition.title,
    count: definition.count,
    color: definition.color,
    emptyText: definition.emptyText,
    top: definition.envs.slice(0, 5),
    total: definition.envs.length,
    hasMore: definition.envs.length > 5,
  }));
}
