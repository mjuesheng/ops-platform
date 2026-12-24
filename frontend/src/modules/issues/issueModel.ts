/**
 * 问题管理纯数据模型。
 *
 * 口径：
 *  - 自然周以周一为一周起点（与生产「问题管理-人员周提交趋势」一致）；
 *  - 趋势区间 [startDate, endDate] 含结束当天，首个桶对齐到覆盖 startDate 的那个周一，首尾可能是半个周；
 *  - 默认区间为最近 1 个月（含本周），趋势图固定档位为最近 1 周 / 最近 2 周 / 最近 1 个月 / 最近 3 个月；
 *  - issue 归属人取 author_name，缺失时回落 author，再回落「未知」；
 *  - 状态 opened = 开启，closed = 关闭。
 *
 * 不依赖 Vue / DOM，方便单测。
 */
import type { RepoIssue, TeamIssue } from '../../api/issues';

export const TREND_PALETTE = [
  'var(--c)',
  'var(--p)',
  'var(--g)',
  'var(--r)',
  'var(--o)',
  'var(--b)',
  'var(--y)',
  'var(--pl)',
  'var(--muted)',
];

export const TREND_TOP_N = 8;
export const TREND_WEEKS = 8;
const DAY_MS = 86400000;
const WEEK_MS = 7 * DAY_MS;

export interface AuthorWeekRow {
  name: string;
  weeks: number[];
  total: number;
}

export interface AuthorWeekSeries {
  starts: Date[];
  rows: AuthorWeekRow[];
}

export interface TrendSeriesItem {
  key: string;
  name: string;
  weeks: number[];
  total: number;
  color: string;
  other: boolean;
}

export interface TrendSeriesResult {
  series: TrendSeriesItem[];
  restCount: number;
}

export interface TrendAxis {
  max: number;
  step: number;
  ticks: number[];
}

export interface WeekBucket {
  start: Date;
  label: string;
  total: number;
}

export interface AuthorCountItem {
  name: string;
  total: number;
  open: number;
  thisWeek: number;
}

export interface RepoCountItem {
  name: string;
  total: number;
  open: number;
}

export interface OverviewStats {
  total: number;
  open: number;
  closed: number;
  thisWeek: number;
  lastWeek: number;
  thisMonth: number;
  recentWeeks: WeekBucket[];
  authorCounts: AuthorCountItem[];
  repoCounts: RepoCountItem[];
}

export function startOfDay(value: Date | string): Date {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
}

/** 所在的自然周周一（本地时区）。 */
export function mondayOf(value: Date | string): Date {
  const date = startOfDay(value);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return date;
}

/** Date → 日期选择器值 YYYY-MM-DD（本地时区，不能用 toISOString）。 */
export function formatDateValue(value: Date | string): string {
  const date = startOfDay(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseDateValue(text: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || ''));
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 最近 N 个自然周（含本周），end 为今天零点。 */
export function trendRangeOfWeeks(weeks: number, now: Date = new Date()): { start: Date; end: Date } {
  const count = Math.max(1, Math.floor(weeks) || TREND_WEEKS);
  const end = startOfDay(now);
  const start = mondayOf(end);
  start.setDate(start.getDate() - 7 * (count - 1));
  return { start, end };
}

/** 最近 N 个月（含今天）的起点所在自然周周一，end 为今天零点；月份不存在同一天时取该月最后一天。 */
export function trendRangeOfMonths(months: number, now: Date = new Date()): { start: Date; end: Date } {
  const count = Math.max(1, Math.floor(months) || 1);
  const end = startOfDay(now);
  const day = new Date(end.getTime());
  day.setDate(1);
  day.setMonth(day.getMonth() - count);
  const lastDayOfMonth = new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate();
  day.setDate(Math.min(end.getDate(), lastDayOfMonth));
  return { start: mondayOf(day), end };
}

/** 默认趋势区间：最近 1 个月（含本周）。 */
export function defaultTrendRange(now: Date = new Date()): { start: Date; end: Date } {
  return trendRangeOfMonths(1, now);
}

export function issueAuthorName(issue: TeamIssue): string {
  return issue.author_name || issue.author || '未知';
}

export function issueStateText(state: string): string {
  if (state === 'opened') return '开启';
  if (state === 'closed') return '关闭';
  return state || '未知';
}

/** ISO/日期字符串 → 本地 `YYYY-MM-DD HH:mm`，无效值返回原串。 */
export function formatDateTimeText(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 把 [startDate, endDate]（含结束当天）内的提交按自然周（周一起）分桶。
 * 返回 { starts:[周一…], rows:[{name, weeks, total}] }，rows 按 total 降序。
 */
export function buildAuthorRangeSeries(
  issues: TeamIssue[],
  startDate: Date,
  endDate: Date,
): AuthorWeekSeries {
  const start = startOfDay(startDate);
  const endExclusive = startOfDay(endDate);
  endExclusive.setDate(endExclusive.getDate() + 1);
  if (Number.isNaN(start.getTime()) || Number.isNaN(endExclusive.getTime()) || endExclusive <= start) {
    return { starts: [], rows: [] };
  }
  const bucketStart = mondayOf(start);
  const weeks = Math.max(1, Math.ceil((endExclusive.getTime() - bucketStart.getTime()) / WEEK_MS));
  const starts: Date[] = [];
  for (let i = 0; i < weeks; i++) {
    const item = new Date(bucketStart);
    item.setDate(item.getDate() + 7 * i);
    starts.push(item);
  }
  const rowsMap = new Map<string, AuthorWeekRow>();
  for (const issue of issues || []) {
    const created = new Date(issue.created_at);
    if (Number.isNaN(created.getTime()) || created < start || created >= endExclusive) continue;
    const name = issueAuthorName(issue);
    let row = rowsMap.get(name);
    if (!row) {
      row = { name, weeks: new Array<number>(weeks).fill(0), total: 0 };
      rowsMap.set(name, row);
    }
    const index = Math.floor((created.getTime() - bucketStart.getTime()) / WEEK_MS);
    if (index >= 0 && index < weeks) {
      row.weeks[index] += 1;
      row.total += 1;
    }
  }
  return {
    starts,
    rows: Array.from(rowsMap.values()).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)),
  };
}

/** 取前 topN 名各成一条，其余合并为「其他 N 人」。 */
export function buildTrendSeries(rows: AuthorWeekRow[], topN: number = TREND_TOP_N): TrendSeriesResult {
  const series: TrendSeriesItem[] = rows.slice(0, topN).map((row, index) => ({
    key: row.name,
    name: row.name,
    weeks: row.weeks.slice(),
    total: row.total,
    color: TREND_PALETTE[index % TREND_PALETTE.length],
    other: false,
  }));
  const rest = rows.slice(topN);
  if (rest.length) {
    const weeks = new Array<number>(rows[0]?.weeks.length || 0).fill(0);
    let total = 0;
    for (const row of rest) {
      row.weeks.forEach((value, index) => {
        weeks[index] = (weeks[index] || 0) + value;
      });
      total += row.total;
    }
    series.push({
      key: '__other__',
      name: `其他 ${rest.length} 人`,
      weeks,
      total,
      color: 'var(--muted)',
      other: true,
    });
  }
  return { series, restCount: rest.length };
}

/** 纵轴：取 1/2/5×10^n 的“整”刻度，避免出现 0,19,38… 这种刻度。 */
export function niceTrendAxis(rawMax: number, tickCount: number = 5): TrendAxis {
  const safeMax = Math.max(1, rawMax || 0);
  const rawStep = safeMax / tickCount;
  const power = Math.pow(10, Math.floor(Math.log10(Math.max(1, rawStep))));
  const normalized = rawStep / power;
  const factor = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  const step = Math.max(1, factor * power);
  const max = Math.max(step, Math.ceil(safeMax / step) * step);
  const ticks: number[] = [];
  for (let value = 0; value <= max; value += step) ticks.push(value);
  return { max, step, ticks };
}

/** 概览统计：总量 / 开启关闭 / 本周上周本月 / 每自然周提交 / 人员分布 / 仓库分布。 */
export function buildOverviewStats(issues: TeamIssue[], now: Date = new Date()): OverviewStats {
  const today = startOfDay(now);
  const thisMonday = mondayOf(today);
  const thisWeekStart = thisMonday.getTime();
  const lastWeekStart = thisWeekStart - WEEK_MS;
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1).getTime();
  const tomorrow = today.getTime() + DAY_MS;

  const authorMap = new Map<string, AuthorCountItem>();
  const repoMap = new Map<string, RepoCountItem>();
  const weekBuckets = new Map<number, number>();
  let total = 0;
  let open = 0;
  let closed = 0;
  let thisWeek = 0;
  let lastWeek = 0;
  let thisMonth = 0;

  for (const issue of issues || []) {
    total += 1;
    const isOpen = issue.state === 'opened';
    if (isOpen) open += 1;
    else if (issue.state === 'closed') closed += 1;

    const created = new Date(issue.created_at);
    const createdTime = created.getTime();
    if (!Number.isNaN(createdTime)) {
      const inThisWeek = createdTime >= thisWeekStart && createdTime < tomorrow;
      if (inThisWeek) thisWeek += 1;
      if (createdTime >= lastWeekStart && createdTime < thisWeekStart) lastWeek += 1;
      if (createdTime >= monthStart && createdTime < tomorrow) thisMonth += 1;
      if (createdTime >= thisWeekStart - 7 * WEEK_MS && createdTime < tomorrow) {
        const bucket = mondayOf(created).getTime();
        weekBuckets.set(bucket, (weekBuckets.get(bucket) || 0) + 1);
      }
    }

    const author = issueAuthorName(issue);
    const authorRow = authorMap.get(author) || { name: author, total: 0, open: 0, thisWeek: 0 };
    authorRow.total += 1;
    if (isOpen) authorRow.open += 1;
    if (!Number.isNaN(createdTime) && createdTime >= thisWeekStart && createdTime < tomorrow) {
      authorRow.thisWeek += 1;
    }
    authorMap.set(author, authorRow);

    const repo = issue.repo_name || issue.repo_project || '未知仓库';
    const repoRow = repoMap.get(repo) || { name: repo, total: 0, open: 0 };
    repoRow.total += 1;
    if (isOpen) repoRow.open += 1;
    repoMap.set(repo, repoRow);
  }

  const recentWeeks: WeekBucket[] = [];
  for (let i = TREND_WEEKS - 1; i >= 0; i--) {
    const monday = new Date(thisWeekStart - 7 * i * DAY_MS);
    recentWeeks.push({
      start: monday,
      label: `${monday.getMonth() + 1}/${monday.getDate()}`,
      total: weekBuckets.get(monday.getTime()) || 0,
    });
  }

  return {
    total,
    open,
    closed,
    thisWeek,
    lastWeek,
    thisMonth,
    recentWeeks,
    authorCounts: Array.from(authorMap.values()).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)),
    repoCounts: Array.from(repoMap.values()).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)),
  };
}

/** 最近同步时间文案（无值返回空串）。 */
export function formatSyncTime(value: string | null | undefined): string {
  return value ? formatDateTimeText(value) : '';
}

/** 列表统一行：团队 issue 与仓库 issue 共用表格。 */
export interface IssueRow {
  key: string;
  iid: number;
  title: string;
  description: string;
  state: string;
  author: string;
  authorName: string;
  labels: string[];
  webUrl: string;
  createdAt: string;
  repoName: string;
  repoProject: string;
  team: boolean;
}

export function teamIssueToRow(issue: TeamIssue): IssueRow {
  const repoProject = issue.repo_project || '';
  const repoName = issue.repo_name || repoProject || '未知仓库';
  return {
    key: `${repoProject || repoName}#${issue.iid}`,
    iid: issue.iid,
    title: issue.title || '',
    description: issue.description || '',
    state: issue.state || '',
    author: issue.author || '',
    authorName: issueAuthorName(issue),
    labels: Array.isArray(issue.labels) ? issue.labels : [],
    webUrl: issue.web_url || '',
    createdAt: issue.created_at || '',
    repoName,
    repoProject,
    team: true,
  };
}

export function repoIssueToRow(issue: RepoIssue, repoName: string, repoProject: string): IssueRow {
  return {
    key: `${repoProject || repoName}#${issue.iid}`,
    iid: issue.iid,
    title: issue.title || '',
    description: '',
    state: issue.state || '',
    author: issue.author || '',
    authorName: issue.author_name || issue.author || '未知',
    labels: Array.isArray(issue.labels) ? issue.labels : [],
    webUrl: issue.web_url || '',
    createdAt: issue.created_at || '',
    repoName: repoName || repoProject || '未知仓库',
    repoProject,
    team: false,
  };
}

export type TeamGroupBy = 'author' | 'repo' | 'none';

export interface IssueGroup {
  name: string;
  rows: IssueRow[];
  total: number;
  open: number;
  closed: number;
}

/** 按创建时间倒序（无效时间排最后）。 */
export function sortRowsByCreatedDesc(rows: IssueRow[]): IssueRow[] {
  const timeOf = (row: IssueRow) => {
    const time = new Date(row.createdAt).getTime();
    return Number.isNaN(time) ? 0 : time;
  };
  return rows.slice().sort((a, b) => timeOf(b) - timeOf(a) || a.iid - b.iid);
}

export function countRowStates(rows: IssueRow[]): { open: number; closed: number } {
  let open = 0;
  let closed = 0;
  for (const row of rows) {
    if (row.state === 'opened') open += 1;
    else if (row.state === 'closed') closed += 1;
  }
  return { open, closed };
}

/** 行所属分组名：创建人取 authorName，仓库取 repoName（与分组口径一致）。 */
export function rowGroupName(row: IssueRow, groupBy: TeamGroupBy): string {
  if (groupBy === 'repo') return row.repoName || '未知仓库';
  if (groupBy === 'author') return row.authorName || '未知';
  return '全部';
}

/** 团队列表分组：按创建人或仓库；组按总数降序，组内按创建时间倒序。 */
export function groupIssueRows(rows: IssueRow[], groupBy: TeamGroupBy): IssueGroup[] {
  if (groupBy === 'none') {
    const sorted = sortRowsByCreatedDesc(rows);
    const { open, closed } = countRowStates(sorted);
    return [{ name: '全部', rows: sorted, total: sorted.length, open, closed }];
  }
  const map = new Map<string, IssueRow[]>();
  for (const row of rows) {
    const key = rowGroupName(row, groupBy);
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  }
  return Array.from(map.entries())
    .map(([name, groupRows]) => {
      const { open, closed } = countRowStates(groupRows);
      return { name, rows: sortRowsByCreatedDesc(groupRows), total: groupRows.length, open, closed };
    })
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

/** 分组筛选可选值：按数量降序、名称升序（与分组列表顺序一致）；不分组返回空。 */
export function collectGroupOptions(rows: IssueRow[], groupBy: TeamGroupBy): string[] {
  if (groupBy === 'none') return [];
  const counts = new Map<string, number>();
  for (const row of rows) {
    const name = rowGroupName(row, groupBy);
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name]) => name);
}

/** 按分组名筛选行：不分组或未选分组时返回全部。 */
export function filterRowsByGroup(rows: IssueRow[], groupBy: TeamGroupBy, name: string): IssueRow[] {
  if (groupBy === 'none' || !name) return rows;
  return rows.filter((row) => rowGroupName(row, groupBy) === name);
}

/** 表格筛选：状态 exact、标签 exact、关键词包含（标题 / 作者 / iid / 仓库）。 */
export function filterIssueRows(
  rows: IssueRow[],
  filter: { state?: string; label?: string; keyword?: string },
): IssueRow[] {
  const state = filter.state || '';
  const label = filter.label || '';
  const keyword = (filter.keyword || '').trim().toLowerCase();
  return rows.filter((row) => {
    if (state && row.state !== state) return false;
    if (label && !row.labels.includes(label)) return false;
    if (keyword) {
      const haystack = `${row.title} ${row.authorName} ${row.author} #${row.iid} ${row.repoName}`.toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });
}

export function collectLabels(rows: IssueRow[]): string[] {
  const set = new Set<string>();
  for (const row of rows) {
    for (const label of row.labels) {
      if (label) set.add(label);
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

export interface WeekOverWeek {
  percent: number | null;
  text: string;
  trend: 'up' | 'down' | 'flat';
}

/** 周环比（生产口径：上周 0 且本周 > 0 记 +100%，都为 0 记 —）。 */
export function weekOverWeek(thisWeek: number, lastWeek: number): WeekOverWeek {
  if (lastWeek > 0) {
    const percent = Math.round(((thisWeek - lastWeek) / lastWeek) * 100);
    if (percent === 0) return { percent, text: '环比持平', trend: 'flat' };
    if (percent > 0) return { percent, text: `环比 +${percent}%`, trend: 'up' };
    return { percent, text: `环比 ${percent}%`, trend: 'down' };
  }
  if (thisWeek > 0) return { percent: 100, text: '环比 +100%', trend: 'up' };
  return { percent: null, text: '环比 —', trend: 'flat' };
}
