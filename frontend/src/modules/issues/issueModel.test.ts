/**
 * 问题管理纯数据模型测试（issueModel.ts）。
 * 覆盖：自然周分桶、趋势序列（前 N 人 + 其他合并）、纵轴刻度、概览统计、
 * 行归一与排序/筛选/分组、周环比口径。
 */
import { describe, expect, it } from 'vitest';
import type { RepoIssue, TeamIssue } from '../../api/issues';
import {
  buildAuthorRangeSeries,
  buildOverviewStats,
  buildTrendSeries,
  collectGroupOptions,
  collectLabels,
  countRowStates,
  defaultTrendRange,
  filterIssueRows,
  filterRowsByGroup,
  formatDateTimeText,
  formatDateValue,
  formatSyncTime,
  groupIssueRows,
  issueAuthorName,
  issueStateText,
  mondayOf,
  niceTrendAxis,
  parseDateValue,
  repoIssueToRow,
  rowGroupName,
  sortRowsByCreatedDesc,
  startOfDay,
  teamIssueToRow,
  TREND_TOP_N,
  trendRangeOfMonths,
  trendRangeOfWeeks,
  weekOverWeek,
} from './issueModel';

function makeIssue(partial: Partial<TeamIssue>): TeamIssue {
  return {
    iid: 1,
    title: '标题',
    description: '',
    state: 'opened',
    author: 'alice',
    author_name: 'Alice',
    created_at: '2026-12-23T10:00:00',
    web_url: 'http://gitlab/1',
    labels: [],
    repo_name: 'VT-issue',
    repo_project: 'http://gitlab/vt/issue',
    ...partial,
  };
}

describe('日期工具', () => {
  it('mondayOf 把周日归到本周周一', () => {
    expect(formatDateValue(mondayOf(new Date(2026, 11, 27)))).toBe('2026-12-21');
  });

  it('mondayOf 对周一原样返回', () => {
    expect(formatDateValue(mondayOf(new Date(2026, 11, 21)))).toBe('2026-12-21');
  });

  it('parseDateValue 只接受 YYYY-MM-DD', () => {
    expect(parseDateValue('2026-12-23')?.getTime()).toBe(new Date(2026, 11, 23).getTime());
    expect(parseDateValue('2026/12/23')).toBeNull();
    expect(parseDateValue('')).toBeNull();
  });

  it('formatDateValue 对无效日期返回空串', () => {
    expect(formatDateValue('not-a-date')).toBe('');
  });

  it('startOfDay 清零时分秒', () => {
    const value = startOfDay(new Date(2026, 11, 23, 15, 30, 5));
    expect([value.getHours(), value.getMinutes(), value.getSeconds()]).toEqual([0, 0, 0]);
  });
});

describe('defaultTrendRange', () => {
  it('默认最近 1 个月（含本周），起点为所在自然周周一', () => {
    const now = new Date(2026, 11, 23, 15, 0, 0);
    const range = defaultTrendRange(now);
    expect(formatDateValue(range.end)).toBe('2026-12-23');
    expect(formatDateValue(range.start)).toBe('2026-11-23');
    expect(range.start.getDay()).toBe(1);
  });

  it('trendRangeOfWeeks 按周数往前推，起点为周一', () => {
    const now = new Date(2026, 11, 23, 15, 0, 0);
    const range = trendRangeOfWeeks(4, now);
    expect(formatDateValue(range.end)).toBe('2026-12-23');
    expect(formatDateValue(range.start)).toBe('2026-11-30');
    expect(range.start.getDay()).toBe(1);
  });

  it('trendRangeOfMonths 按自然月往前推，起点为所在自然周周一', () => {
    const now = new Date(2026, 11, 23, 15, 0, 0);
    const oneMonth = trendRangeOfMonths(1, now);
    expect(formatDateValue(oneMonth.end)).toBe('2026-12-23');
    expect(formatDateValue(oneMonth.start)).toBe('2026-11-23');
    const threeMonths = trendRangeOfMonths(3, now);
    expect(formatDateValue(threeMonths.start)).toBe('2026-09-21');
    expect(threeMonths.start.getDay()).toBe(1);
  });

  it('trendRangeOfMonths 目标月没有同一天时取该月最后一天', () => {
    const range = trendRangeOfMonths(1, new Date(2026, 2, 31, 10, 0, 0));
    expect(formatDateValue(range.end)).toBe('2026-03-31');
    expect(formatDateValue(range.start)).toBe('2026-02-23');
    expect(range.start.getDay()).toBe(1);
  });
});

describe('buildAuthorRangeSeries', () => {
  it('按自然周分桶，区间含结束当天，区间外不计', () => {
    const issues = [
      makeIssue({ created_at: '2026-12-21T09:00:00' }),
      makeIssue({ created_at: '2026-12-27T23:59:59' }),
      makeIssue({ created_at: '2026-12-28T00:00:00' }),
      makeIssue({ created_at: '2026-12-20T23:59:59' }),
    ];
    const result = buildAuthorRangeSeries(issues, new Date(2026, 11, 21), new Date(2026, 11, 27));
    expect(result.starts.map(formatDateValue)).toEqual(['2026-12-21']);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ name: 'Alice', weeks: [2], total: 2 });
  });

  it('跨周时桶按周一起算，首尾可为半天', () => {
    const issues = [
      makeIssue({ created_at: '2026-12-16T10:00:00' }),
      makeIssue({ created_at: '2026-12-23T10:00:00' }),
    ];
    const result = buildAuthorRangeSeries(issues, new Date(2026, 11, 15), new Date(2026, 11, 23));
    expect(result.starts.map(formatDateValue)).toEqual(['2026-12-14', '2026-12-21']);
    expect(result.rows[0].weeks).toEqual([1, 1]);
    expect(result.rows[0].total).toBe(2);
  });

  it('缺少 author_name 时回落 author，再回落未知', () => {
    const issues = [
      makeIssue({ author_name: '', author: 'bob', created_at: '2026-12-22T10:00:00' }),
      makeIssue({ author_name: '', author: '', created_at: '2026-12-22T11:00:00' }),
    ];
    const result = buildAuthorRangeSeries(issues, new Date(2026, 11, 21), new Date(2026, 11, 23));
    const names = result.rows.map((row) => row.name);
    expect(names).toHaveLength(2);
    expect(names).toContain('bob');
    expect(names).toContain('未知');
  });

  it('区间非法返回空', () => {
    const result = buildAuthorRangeSeries([], new Date(2026, 11, 23), new Date(2026, 11, 20));
    expect(result).toEqual({ starts: [], rows: [] });
  });
});

describe('buildTrendSeries', () => {
  it('前 N 名各成一条折线，其余合并为其他 N 人', () => {
    const rows = Array.from({ length: 11 }, (_, index) => ({
      name: `作者${index + 1}`,
      weeks: [index + 1, 0],
      total: index + 1,
    }));
    const result = buildTrendSeries(rows, 8);
    expect(result.restCount).toBe(3);
    expect(result.series).toHaveLength(9);
    const other = result.series[result.series.length - 1];
    expect(other.name).toBe('其他 3 人');
    expect(other.other).toBe(true);
    expect(other.weeks).toEqual([9 + 10 + 11, 0]);
    expect(other.total).toBe(30);
  });

  it('人数不超过 N 时不产生其他分组', () => {
    const rows = [{ name: 'A', weeks: [1], total: 1 }];
    const result = buildTrendSeries(rows, TREND_TOP_N);
    expect(result.restCount).toBe(0);
    expect(result.series).toHaveLength(1);
    expect(result.series[0].color).toBe('var(--c)');
  });
});

describe('niceTrendAxis', () => {
  it('取 1/2/5 步长并向上取整最大值', () => {
    expect(niceTrendAxis(19)).toEqual({ max: 20, step: 5, ticks: [0, 5, 10, 15, 20] });
    expect(niceTrendAxis(0)).toEqual({ max: 1, step: 1, ticks: [0, 1] });
  });
});

describe('buildOverviewStats', () => {
  it('统计开闭、本周上周本月与人员/仓库分布', () => {
    const now = new Date(2026, 11, 23, 12, 0, 0);
    const issues = [
      makeIssue({ iid: 1, created_at: '2026-12-23T10:00:00', state: 'opened' }),
      makeIssue({ iid: 2, created_at: '2026-12-18T10:00:00', state: 'closed', author: 'bob', author_name: 'Bob', repo_name: 'DFX' }),
      makeIssue({ iid: 3, created_at: '2026-12-02T10:00:00', state: 'opened', repo_name: 'DFX' }),
    ];
    const stats = buildOverviewStats(issues, now);
    expect([stats.total, stats.open, stats.closed]).toEqual([3, 2, 1]);
    expect([stats.thisWeek, stats.lastWeek, stats.thisMonth]).toEqual([1, 1, 3]);
    expect(stats.recentWeeks).toHaveLength(8);
    expect(stats.recentWeeks[stats.recentWeeks.length - 1].total).toBe(1);
    expect(stats.authorCounts.map((item) => item.name)).toEqual(['Alice', 'Bob']);
    expect(stats.repoCounts[0]).toMatchObject({ name: 'DFX', total: 2, open: 1 });
  });
});

describe('文案与时间格式', () => {
  it('issueAuthorName 回落顺序与状态文案', () => {
    expect(issueAuthorName(makeIssue({ author_name: '', author: '' }))).toBe('未知');
    expect(issueStateText('opened')).toBe('开启');
    expect(issueStateText('closed')).toBe('关闭');
    expect(issueStateText('other')).toBe('other');
  });

  it('formatDateTimeText 转本地时间，无效返回原串', () => {
    expect(formatDateTimeText('2026-12-23T09:05:00')).toBe('2026-12-23 09:05');
    expect(formatDateTimeText('bad')).toBe('bad');
    expect(formatDateTimeText(null)).toBe('');
  });

  it('formatSyncTime 空值返回空串', () => {
    expect(formatSyncTime(undefined)).toBe('');
    expect(formatSyncTime('2026-12-23T09:05:00')).toBe('2026-12-23 09:05');
  });
});

describe('行归一与列表操作', () => {
  const rows = [
    teamIssueToRow(makeIssue({ iid: 1, created_at: '2026-12-20T10:00:00', state: 'opened', labels: ['集群升级'] })),
    teamIssueToRow(makeIssue({ iid: 2, created_at: '2026-12-23T10:00:00', state: 'closed', author_name: 'Bob', labels: ['备份', '集群升级'] })),
    teamIssueToRow(makeIssue({ iid: 3, created_at: 'bad', state: 'opened', repo_name: 'DFX', repo_project: 'http://gitlab/dfx', author_name: 'Bob' })),
  ];

  it('teamIssueToRow 用仓库#iid 作 key', () => {
    expect(rows[0].key).toBe('http://gitlab/vt/issue#1');
    expect(rows[0].repoName).toBe('VT-issue');
    expect(rows[0].team).toBe(true);
  });

  it('repoIssueToRow 归一仓库 issue', () => {
    const repoIssue: RepoIssue = {
      iid: 7,
      title: '仓库问题',
      state: 'opened',
      author: 'alice',
      author_name: 'Alice',
      created_at: '2026-12-23T10:00:00',
      web_url: 'http://gitlab/7',
      labels: ['标签'],
    };
    const row = repoIssueToRow(repoIssue, 'VT-issue', 'http://gitlab/vt/issue');
    expect(row).toMatchObject({ key: 'http://gitlab/vt/issue#7', team: false, repoName: 'VT-issue', authorName: 'Alice' });
  });

  it('sortRowsByCreatedDesc 倒序且无效时间排最后', () => {
    expect(sortRowsByCreatedDesc(rows).map((row) => row.iid)).toEqual([2, 1, 3]);
  });

  it('countRowStates 统计开闭', () => {
    expect(countRowStates(rows)).toEqual({ open: 2, closed: 1 });
  });

  it('groupIssueRows 按创建人与仓库分组，组内倒序', () => {
    const byAuthor = groupIssueRows(rows, 'author');
    expect(byAuthor.map((group) => group.name)).toEqual(['Bob', 'Alice']);
    expect(byAuthor[0].rows.map((row) => row.iid)).toEqual([2, 3]);

    const byRepo = groupIssueRows(rows, 'repo');
    expect(byRepo.map((group) => group.name)).toEqual(['VT-issue', 'DFX']);

    const none = groupIssueRows(rows, 'none');
    expect(none).toHaveLength(1);
    expect(none[0]).toMatchObject({ name: '全部', total: 3, open: 2, closed: 1 });
  });

  it('filterIssueRows 按状态/标签/关键词筛选', () => {
    expect(filterIssueRows(rows, { state: 'opened' }).map((row) => row.iid)).toEqual([1, 3]);
    expect(filterIssueRows(rows, { label: '集群升级' }).map((row) => row.iid)).toEqual([1, 2]);
    expect(filterIssueRows(rows, { keyword: ' vt ' }).map((row) => row.iid)).toEqual([1, 2]);
    expect(filterIssueRows(rows, { keyword: '#2' }).map((row) => row.iid)).toEqual([2]);
    expect(filterIssueRows(rows, {})).toHaveLength(3);
  });

  it('collectLabels 去重排序', () => {
    expect(collectLabels(rows)).toEqual(['备份', '集群升级']);
  });

  it('rowGroupName 按分组口径取名，缺省回落占位', () => {
    expect(rowGroupName(rows[0], 'author')).toBe('Alice');
    expect(rowGroupName(rows[2], 'repo')).toBe('DFX');
    expect(rowGroupName({ ...rows[0], authorName: '', repoName: '' }, 'author')).toBe('未知');
    expect(rowGroupName({ ...rows[0], repoName: '' }, 'repo')).toBe('未知仓库');
    expect(rowGroupName(rows[0], 'none')).toBe('全部');
  });

  it('collectGroupOptions 去重、数量降序（与分组顺序一致），不分组返回空', () => {
    expect(collectGroupOptions(rows, 'author')).toEqual(['Bob', 'Alice']);
    expect(collectGroupOptions(rows, 'repo')).toEqual(['VT-issue', 'DFX']);
    expect(collectGroupOptions(rows, 'none')).toEqual([]);
  });

  it('filterRowsByGroup 只保留选中分组的行，不分组或空值返回全部', () => {
    expect(filterRowsByGroup(rows, 'author', 'Bob').map((row) => row.iid)).toEqual([2, 3]);
    expect(filterRowsByGroup(rows, 'repo', 'VT-issue').map((row) => row.iid)).toEqual([1, 2]);
    expect(filterRowsByGroup(rows, 'author', '')).toHaveLength(3);
    expect(filterRowsByGroup(rows, 'none', 'Bob')).toHaveLength(3);
  });
});

describe('weekOverWeek', () => {
  it('上周有值时按比例计算', () => {
    expect(weekOverWeek(12, 10)).toEqual({ percent: 20, text: '环比 +20%', trend: 'up' });
    expect(weekOverWeek(8, 10)).toEqual({ percent: -20, text: '环比 -20%', trend: 'down' });
    expect(weekOverWeek(10, 10)).toEqual({ percent: 0, text: '环比持平', trend: 'flat' });
  });

  it('上周为 0 时：本周有值记 +100%，都为 0 记 —', () => {
    expect(weekOverWeek(3, 0)).toEqual({ percent: 100, text: '环比 +100%', trend: 'up' });
    expect(weekOverWeek(0, 0)).toEqual({ percent: null, text: '环比 —', trend: 'flat' });
  });
});
