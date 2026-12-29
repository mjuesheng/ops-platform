import { describe, expect, it } from 'vitest';
import type { OpsOverviewStatsResponse } from '../../api/ops';
import {
  buildCoverageCards,
  coverageRangeLabel,
  coverageRateColor,
  eventDotColor,
  eventKey,
  eventStatusLabel,
  eventStatusTone,
  eventSummaryText,
  failTopWidthPct,
  formatEventTime,
  isOverviewRangeKey,
  normalizeOverviewResponse,
  problemRateColor,
  rateColor,
  toInt,
} from './opsOverviewModel';

const RAW_SAMPLE = {
  ranges: [
    { key: 'today', label: '今日', runs: '5', pass: '4', fail: '1', rate: '80' },
    { key: 'yesterday', label: '昨日', runs: 2, pass: 1, fail: 1, rate: 50 },
    { key: '7days', label: '近7天', runs: 20, pass: 18, fail: 2, rate: 90 },
  ],
  summary: {
    envCount: '7',
    runs: 3,
    pass: 2,
    fail: 1,
    rate: 66,
    aiRuns: '2',
    expectedEnvs: '10',
    inspectedEnvs: 8,
    uninspectedCount: 2,
    problemCount: '3',
    unconfirmedCount: 4,
  },
  failTops: [
    { env_ip: '10.0.0.1', runs: '4', fail_ulog_total: '8', total_ulog_total: '10', last_time: 't1' },
    { env_ip: '10.0.0.2', runs: 2, fail_ulog_total: 4, total_ulog_total: 9 },
    { runs: 1, fail_ulog_total: 0, total_ulog_total: 0 },
  ],
  recentEvents: [
    {
      id: 101,
      env_ip: '10.0.0.1',
      test_type: 'AI 巡检',
      status: 'failed',
      suspected_bug: 2,
      pending: 1,
      total: 10,
      create_time: '2026-12-28T10:00:00',
    },
    {
      id: 102,
      env_ip: '',
      test_type: '',
      status: 'ai_processing',
      suspected_bug: '0',
      pending: '3',
      total: '5',
      create_time: '',
    },
    {
      id: 103,
      env_ip: '10.0.0.3',
      test_type: '手动巡检',
      status: 'success',
      total: 8,
      suspected_bug: 0,
      pending: 0,
      create_time: '2026-12-27T09:00:00',
    },
  ],
  maintainerCoverage: [
    { maintainer: '张三', expected: '10', inspected: 10, problem: 0, unconfirmed: 0, rate: 100, problemRate: 0 },
    { maintainer: '李四', expected: 5, inspected: '3', problem: '2', unconfirmed: 1, rate: 60, problemRate: 67 },
  ],
  uninspectedEnvs: [{}, { env_ip: '10.0.0.9', maintainer: '王五' }],
  problemEnvs: [{ env_ip: '10.0.0.8', maintainer: '赵六' }],
  unconfirmedEnvs: [{ env_ip: '10.0.0.7' }],
} as unknown as OpsOverviewStatsResponse;

describe('opsOverviewModel 数值与阈值映射', () => {
  it('toInt 按 parseInt 语义归一：NaN 与空值归 0', () => {
    expect(toInt('42')).toBe(42);
    expect(toInt(12.9)).toBe(12);
    expect(toInt('12abc')).toBe(12);
    expect(toInt('abc')).toBe(0);
    expect(toInt(undefined)).toBe(0);
    expect(toInt(null)).toBe(0);
    expect(toInt('')).toBe(0);
  });

  it('按旧阈值映射范围卡通过率、完成率与问题率颜色', () => {
    expect(rateColor(100)).toBe('var(--g)');
    expect(rateColor(80)).toBe('var(--g)');
    expect(rateColor(79.9)).toBe('var(--o)');
    expect(rateColor(50)).toBe('var(--o)');
    expect(rateColor(49.9)).toBe('var(--r)');

    expect(coverageRateColor(100)).toBe('var(--g)');
    expect(coverageRateColor(99)).toBe('var(--o)');
    expect(coverageRateColor(50)).toBe('var(--o)');
    expect(coverageRateColor(49)).toBe('var(--r)');

    expect(problemRateColor(0)).toBe('var(--g)');
    expect(problemRateColor(1)).toBe('var(--o)');
    expect(problemRateColor(25)).toBe('var(--o)');
    expect(problemRateColor(26)).toBe('var(--r)');
  });

  it('覆盖区时间范围文案与 range key 校验', () => {
    expect(coverageRangeLabel('today')).toBe('今天');
    expect(coverageRangeLabel('yesterday')).toBe('昨天');
    expect(coverageRangeLabel('7days')).toBe('近 7 天');
    expect(isOverviewRangeKey('today')).toBe(true);
    expect(isOverviewRangeKey('yesterday')).toBe(true);
    expect(isOverviewRangeKey('7days')).toBe(true);
    expect(isOverviewRangeKey('week')).toBe(false);
    expect(isOverviewRangeKey('')).toBe(false);
  });

  it('失败操作数进度条宽度最小 2%，按最大值等比取整', () => {
    expect(failTopWidthPct(8, 8)).toBe(100);
    expect(failTopWidthPct(4, 8)).toBe(50);
    expect(failTopWidthPct(0, 8)).toBe(2);
    expect(failTopWidthPct(1, 1000)).toBe(2);
    expect(failTopWidthPct(2, 3)).toBe(67);
    expect(failTopWidthPct(5, 0)).toBe(100);
  });
});

describe('opsOverviewModel 巡检事件状态映射', () => {
  it('failed/fail 归失败，pending/running/ai_processing 归进行中，其余归完成', () => {
    expect(eventStatusTone('failed')).toBe('fail');
    expect(eventStatusTone('fail')).toBe('fail');
    expect(eventStatusTone('FAILED')).toBe('fail');
    expect(eventStatusTone('pending')).toBe('running');
    expect(eventStatusTone('running')).toBe('running');
    expect(eventStatusTone('ai_processing')).toBe('running');
    expect(eventStatusTone('success')).toBe('done');
    expect(eventStatusTone(undefined)).toBe('done');
    expect(eventStatusTone('')).toBe('done');

    expect(eventStatusLabel('failed')).toBe('失败');
    expect(eventStatusLabel('ai_processing')).toBe('进行中');
    expect(eventStatusLabel('success')).toBe('完成');
    expect(eventDotColor('fail')).toBe('var(--r)');
    expect(eventDotColor('running')).toBe('var(--c)');
    expect(eventDotColor('done')).toBe('var(--g)');
  });

  it('事件时间、摘要文案与稳定 key', () => {
    expect(formatEventTime(undefined)).toBe('-');
    expect(formatEventTime('')).toBe('-');
    expect(formatEventTime('2026-12-28T10:00:00')).toBe(new Date('2026-12-28T10:00:00').toLocaleString('zh-CN'));
    expect(eventSummaryText(10, 2, 1)).toBe('共 10 项 / 疑似BUG 2 / 待确认 1');
    expect(eventKey({ id: 101 })).toBe('101');
    expect(eventKey({ id: 0 })).toBe('0');
    expect(eventKey({ status: 'failed' })).toBe('ev||||failed|');
    expect(eventKey({ env_ip: '10.0.0.1', create_time: 't', test_type: 'AI 巡检', status: 'failed', total: 2 }))
      .toBe('ev|10.0.0.1|t|AI 巡检|failed|2');
  });
});

describe('opsOverviewModel 响应归一化', () => {
  const view = normalizeOverviewResponse(RAW_SAMPLE);

  it('范围卡与 summary 数值归一化，缺失字段归 0', () => {
    expect(view.ranges).toHaveLength(3);
    expect(view.ranges[0]).toEqual({ key: 'today', label: '今日', runs: 5, pass: 4, fail: 1, rate: 80 });
    expect(view.ranges[1]).toEqual({ key: 'yesterday', label: '昨日', runs: 2, pass: 1, fail: 1, rate: 50 });
    expect(view.ranges[2].rate).toBe(90);
    expect(view.summary).toEqual({
      envCount: 7,
      runs: 3,
      pass: 2,
      fail: 1,
      rate: 66,
      aiRuns: 2,
      expectedEnvs: 10,
      inspectedEnvs: 8,
      uninspectedCount: 2,
      problemCount: 3,
      unconfirmedCount: 4,
    });
  });

  it('失败操作数 Top 归一化并按最大值计算宽度，空响应不抛错', () => {
    expect(view.failTops).toHaveLength(3);
    expect(view.failTops[0]).toEqual({
      env_ip: '10.0.0.1',
      runs: 4,
      fail_ulog_total: 8,
      total_ulog_total: 10,
      last_time: 't1',
      widthPct: 100,
    });
    expect(view.failTops[1].widthPct).toBe(50);
    expect(view.failTops[2].env_ip).toBe('');
    expect(view.failTops[2].widthPct).toBe(2);

    const empty = normalizeOverviewResponse({});
    expect(empty.ranges).toEqual([]);
    expect(empty.failTops).toEqual([]);
    expect(empty.recentEvents).toEqual([]);
    expect(empty.maintainerCoverage).toEqual([]);
    expect(empty.summary.envCount).toBe(0);
    expect(empty.uninspectedEnvs).toEqual([]);
  });

  it('使用人巡检完成度归一化 problemRate 与计数', () => {
    expect(view.maintainerCoverage).toHaveLength(2);
    expect(view.maintainerCoverage[0]).toEqual({
      maintainer: '张三',
      expected: 10,
      inspected: 10,
      problem: 0,
      unconfirmed: 0,
      rate: 100,
      problemRate: 0,
    });
    expect(view.maintainerCoverage[1]).toEqual({
      maintainer: '李四',
      expected: 5,
      inspected: 3,
      problem: 2,
      unconfirmed: 1,
      rate: 60,
      problemRate: 67,
    });
  });

  it('最近巡检事件归一化状态、兜底文案与摘要', () => {
    expect(view.recentEvents).toHaveLength(3);
    const first = view.recentEvents[0];
    expect(first.key).toBe('101');
    expect(first.id).toBe(101);
    expect(first.env_ip).toBe('10.0.0.1');
    expect(first.test_type).toBe('AI 巡检');
    expect(first.statusTone).toBe('fail');
    expect(first.statusLabel).toBe('失败');
    expect(first.summaryText).toBe('共 10 项 / 疑似BUG 2 / 待确认 1');
    expect(first.timeText).toBe(new Date('2026-12-28T10:00:00').toLocaleString('zh-CN'));

    const second = view.recentEvents[1];
    expect(second.env_ip).toBe('-');
    expect(second.test_type).toBe('AI 巡检');
    expect(second.statusTone).toBe('running');
    expect(second.statusLabel).toBe('进行中');
    expect(second.timeText).toBe('-');
    expect(second.summaryText).toBe('共 5 项 / 疑似BUG 0 / 待确认 3');

    const third = view.recentEvents[2];
    expect(third.statusTone).toBe('done');
    expect(third.statusLabel).toBe('完成');
  });

  it('覆盖环境列表去空值兜底', () => {
    expect(view.uninspectedEnvs).toEqual([
      { env_ip: '', maintainer: '' },
      { env_ip: '10.0.0.9', maintainer: '王五' },
    ]);
    expect(view.problemEnvs).toEqual([{ env_ip: '10.0.0.8', maintainer: '赵六' }]);
    expect(view.unconfirmedEnvs).toEqual([{ env_ip: '10.0.0.7', maintainer: '' }]);
  });
});

describe('opsOverviewModel 三张覆盖卡', () => {
  function makeEnvs(prefix: string, count: number): Array<{ env_ip: string; maintainer: string }> {
    return Array.from({ length: count }, (_, index) => ({
      env_ip: `${prefix}.${index + 1}`,
      maintainer: `使用人${index + 1}`,
    }));
  }

  it('按标题/颜色/空态/前 5 条与 hasMore 生成三张覆盖卡', () => {
    const view = normalizeOverviewResponse({
      summary: { uninspectedCount: 7, problemCount: 3, unconfirmedCount: 0 },
      uninspectedEnvs: makeEnvs('10.1.0', 7),
      problemEnvs: makeEnvs('10.2.0', 3),
      unconfirmedEnvs: [],
    } as unknown as OpsOverviewStatsResponse);

    const cards = buildCoverageCards(view);
    expect(cards).toHaveLength(3);
    expect(cards.map((card) => card.kind)).toEqual(['uninspected', 'problem', 'unconfirmed']);
    expect(cards.map((card) => card.title)).toEqual(['未巡检环境', '巡检有问题', '待人工确认']);
    expect(cards.map((card) => card.color)).toEqual(['var(--r)', 'var(--r)', 'var(--y)']);
    expect(cards.map((card) => card.count)).toEqual([7, 3, 0]);

    expect(cards[0].top).toHaveLength(5);
    expect(cards[0].total).toBe(7);
    expect(cards[0].hasMore).toBe(true);
    expect(cards[0].top[0].env_ip).toBe('10.1.0.1');
    expect(cards[0].top[4].env_ip).toBe('10.1.0.5');
    expect(cards[0].emptyText).toBe('所有应巡环境已巡检');

    expect(cards[1].top).toHaveLength(3);
    expect(cards[1].total).toBe(3);
    expect(cards[1].hasMore).toBe(false);
    expect(cards[1].emptyText).toBe('当前时段巡检均正常');

    expect(cards[2].top).toEqual([]);
    expect(cards[2].hasMore).toBe(false);
    expect(cards[2].emptyText).toBe('当前时段已全部确认');
  });
});
