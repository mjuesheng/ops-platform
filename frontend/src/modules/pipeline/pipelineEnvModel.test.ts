import { describe, expect, it } from 'vitest';
import {
  ENV_MATRIX_RANGE_LABELS,
  ENV_RANGE_LABELS,
  buildEnvMatrixModel,
  buildEnvSummaryRows,
  buildEnvTimeline,
  classifyEnvBuildStatus,
  computeEnvOverviewStats,
  computeEnvPipelineStats,
  envPassRateLevel,
  envPipelineBuilds,
  envPipelinesErrorText,
  envStatusMeta,
  extractEnvPipelineRows,
  isEnvPipelineInTimeRange,
  resolveEnvRangeBounds,
  startOfLocalDay,
} from './pipelineEnvModel';
import type {
  EnvPipelineEnvRow,
  EnvPipelineSummary,
  EnvPipelineTimeRange,
} from './pipelineEnvModel';

const NOW = new Date(2026, 11, 20, 12, 0, 0);

function day(monthDay: number, hour = 0, minute = 0): Date {
  return new Date(2026, 11, monthDay, hour, minute, 0);
}

function iso(date: Date): string {
  return date.toISOString();
}

function makePipeline(partial: Partial<EnvPipelineSummary> & { name: string }): EnvPipelineSummary {
  return { ...partial };
}

function makeRow(partial: Partial<EnvPipelineEnvRow> & { env_ip: string }): EnvPipelineEnvRow {
  return { product: 'HCI', version: '1.0', status: 'idle', ...partial };
}

describe('环境流水线时间范围判断', () => {
  it('今天范围覆盖今天 00:00 到明天 00:00', () => {
    expect(isEnvPipelineInTimeRange(iso(day(20, 0, 0)), 'today', NOW)).toBe(true);
    expect(isEnvPipelineInTimeRange(iso(day(20, 23, 59)), 'today', NOW)).toBe(true);
    expect(isEnvPipelineInTimeRange(iso(day(19, 23, 59)), 'today', NOW)).toBe(false);
    expect(isEnvPipelineInTimeRange(iso(day(21, 0, 0)), 'today', NOW)).toBe(false);
  });

  it('昨天范围覆盖昨天 00:00 到 今天 00:00', () => {
    expect(isEnvPipelineInTimeRange(iso(day(19, 0, 0)), 'yesterday', NOW)).toBe(true);
    expect(isEnvPipelineInTimeRange(iso(day(19, 23, 59)), 'yesterday', NOW)).toBe(true);
    expect(isEnvPipelineInTimeRange(iso(day(18, 23, 59)), 'yesterday', NOW)).toBe(false);
    expect(isEnvPipelineInTimeRange(iso(day(20, 0, 0)), 'yesterday', NOW)).toBe(false);
  });

  it('最近 7 天从今天往前 6 天 00:00 起', () => {
    expect(isEnvPipelineInTimeRange(iso(day(14, 0, 0)), '7days', NOW)).toBe(true);
    expect(isEnvPipelineInTimeRange(iso(day(13, 23, 59)), '7days', NOW)).toBe(false);
    expect(isEnvPipelineInTimeRange(iso(day(20, 9, 0)), '7days', NOW)).toBe(true);
  });

  it('空值与非法时间不落在任何范围', () => {
    expect(isEnvPipelineInTimeRange('', 'today', NOW)).toBe(false);
    expect(isEnvPipelineInTimeRange(undefined, '7days', NOW)).toBe(false);
    expect(isEnvPipelineInTimeRange('not-a-date', 'today', NOW)).toBe(false);
  });

  it('时间轴边界：今天/昨天/最近 7 天', () => {
    const today = resolveEnvRangeBounds('today', NOW);
    expect(today.start.getTime()).toBe(day(20, 0, 0).getTime());
    expect(today.end.getTime()).toBe(day(21, 0, 0).getTime());
    const yesterday = resolveEnvRangeBounds('yesterday', NOW);
    expect(yesterday.start.getTime()).toBe(day(19, 0, 0).getTime());
    expect(yesterday.end.getTime()).toBe(day(20, 0, 0).getTime());
    const week = resolveEnvRangeBounds('7days', NOW);
    expect(week.start.getTime()).toBe(day(14, 0, 0).getTime());
    expect(week.end.getTime()).toBe(day(21, 0, 0).getTime());
    expect(startOfLocalDay(new Date(2026, 11, 20, 23, 30, 0)).getTime()).toBe(day(20, 0, 0).getTime());
  });
});

describe('构建状态映射', () => {
  it('英文与中文状态都按旧口径归类', () => {
    expect(classifyEnvBuildStatus('success')).toBe('pass');
    expect(classifyEnvBuildStatus('completed')).toBe('pass');
    expect(classifyEnvBuildStatus('已完成')).toBe('pass');
    expect(classifyEnvBuildStatus('failed')).toBe('fail');
    expect(classifyEnvBuildStatus('failure')).toBe('fail');
    expect(classifyEnvBuildStatus('fail')).toBe('fail');
    expect(classifyEnvBuildStatus('breakoff')).toBe('fail');
    expect(classifyEnvBuildStatus('失败')).toBe('fail');
    expect(classifyEnvBuildStatus('running')).toBe('run');
    expect(classifyEnvBuildStatus('in_progress')).toBe('run');
    expect(classifyEnvBuildStatus('ongoing')).toBe('run');
    expect(classifyEnvBuildStatus('执行中')).toBe('run');
    expect(classifyEnvBuildStatus('pending')).toBe('pending');
    expect(classifyEnvBuildStatus('queued')).toBe('pending');
    expect(classifyEnvBuildStatus('preparing')).toBe('pending');
    expect(classifyEnvBuildStatus('待执行')).toBe('pending');
    expect(classifyEnvBuildStatus('custom')).toBe('other');
    expect(classifyEnvBuildStatus(undefined)).toBe('other');
  });

  it('环境状态展示映射', () => {
    expect(envStatusMeta('idle')).toEqual({ tone: 'pass', label: '空闲' });
    expect(envStatusMeta('running')).toEqual({ tone: 'run', label: '在跑' });
    expect(envStatusMeta('error')).toEqual({ tone: 'fail', label: '异常' });
    expect(envStatusMeta('unknown')).toEqual({ tone: 'other', label: '未知' });
    expect(envStatusMeta(undefined)).toEqual({ tone: 'other', label: '未知' });
  });
});

describe('流水线构建记录回退规则', () => {
  it('存在 recent_builds 字段时原样使用（空数组不回落）', () => {
    expect(envPipelineBuilds(makePipeline({ name: 'p', recent_builds: [], last_execution_time: iso(day(20, 9)) }))).toEqual(
      [],
    );
    const builds = [{ status: 'success', last_execution_time: iso(day(20, 9)) }];
    expect(envPipelineBuilds(makePipeline({ name: 'p', recent_builds: builds }))).toBe(builds);
  });

  it('无 recent_builds 时用 last_execution_time 回退为单条记录', () => {
    expect(
      envPipelineBuilds(makePipeline({ name: 'p', status: 'failed', last_execution_time: iso(day(20, 9)) })),
    ).toEqual([{ status: 'failed', last_execution_time: iso(day(20, 9)) }]);
    expect(envPipelineBuilds(makePipeline({ name: 'p' }))).toEqual([]);
  });
});

describe('单环境时段统计', () => {
  it('统计时段内各状态次数并忽略时段外构建', () => {
    const row = makeRow({
      env_ip: '192.0.2.10',
      pipelines: [
        makePipeline({
          name: 'p1',
          recent_builds: [
            { status: 'success', last_execution_time: iso(day(20, 9)) },
            { status: 'failed', last_execution_time: iso(day(20, 10)) },
            { status: 'running', last_execution_time: iso(day(19, 10)) },
            { status: 'success', last_execution_time: iso(day(18, 10)) },
          ],
        }),
        makePipeline({
          name: 'p2',
          recent_builds: [
            { status: 'pending', last_execution_time: iso(day(20, 11)) },
            { status: 'weird', last_execution_time: iso(day(20, 11, 30)) },
          ],
        }),
      ],
    });
    const stats = computeEnvPipelineStats(row, 'today', NOW);
    expect(stats).toMatchObject({ pass: 1, fail: 1, run: 0, pending: 1, notStart: 1, total: 2, totalAssoc: 2, totalRuns: 4 });
  });

  it('禁用流水线不计入启用总数但仍统计构建；无构建的流水线计入未触发', () => {
    const row = makeRow({
      env_ip: '192.0.2.20',
      pipelines: [
        makePipeline({
          name: 'disabled',
          is_active: false,
          recent_builds: [{ status: 'success', last_execution_time: iso(day(20, 8)) }],
        }),
        makePipeline({ name: 'empty', recent_builds: [] }),
        makePipeline({ name: 'fallback', last_execution_time: iso(day(20, 8)), status: 'completed' }),
        makePipeline({ name: 'old', recent_builds: [{ status: 'failed', last_execution_time: iso(day(19, 8)) }] }),
      ],
    });
    const stats = computeEnvPipelineStats(row, 'today', NOW);
    expect(stats.pass).toBe(2);
    expect(stats.fail).toBe(0);
    expect(stats.notStart).toBe(2);
    expect(stats.total).toBe(3);
    expect(stats.totalAssoc).toBe(4);
    expect(stats.totalRuns).toBe(2);
  });

  it('最近 7 天统计包含昨天与更早构建', () => {
    const row = makeRow({
      env_ip: '192.0.2.30',
      pipelines: [
        makePipeline({
          name: 'p',
          recent_builds: [
            { status: 'success', last_execution_time: iso(day(20, 9)) },
            { status: 'failed', last_execution_time: iso(day(18, 9)) },
            { status: 'success', last_execution_time: iso(day(13, 9)) },
          ],
        }),
      ],
    });
    expect(computeEnvPipelineStats(row, 'today', NOW)).toMatchObject({ pass: 1, fail: 0, totalRuns: 1 });
    expect(computeEnvPipelineStats(row, '7days', NOW)).toMatchObject({ pass: 1, fail: 1, totalRuns: 2 });
  });
});

describe('总览三时段统计', () => {
  it('分别统计今天/昨天/最近7天的执行次数、通过与失败及通过率', () => {
    const rows = [
      makeRow({
        env_ip: '192.0.2.10',
        pipelines: [
          makePipeline({
            name: 'p1',
            recent_builds: [
              { status: 'success', last_execution_time: iso(day(20, 9)) },
              { status: 'failed', last_execution_time: iso(day(20, 10)) },
              { status: 'success', last_execution_time: iso(day(19, 9)) },
              { status: 'success', last_execution_time: iso(day(16, 9)) },
            ],
          }),
        ],
      }),
    ];
    const stats = computeEnvOverviewStats(rows, NOW);
    expect(stats.map((item) => item.key)).toEqual(['today', 'yesterday', '7days']);
    expect(stats.map((item) => item.label)).toEqual([
      ENV_RANGE_LABELS.today,
      ENV_RANGE_LABELS.yesterday,
      ENV_RANGE_LABELS['7days'],
    ]);
    const [today, yesterday, week] = stats;
    expect(today).toMatchObject({ runs: 2, pass: 1, fail: 1, rate: 50 });
    expect(yesterday).toMatchObject({ runs: 1, pass: 1, fail: 0, rate: 100 });
    expect(week).toMatchObject({ runs: 4, pass: 3, fail: 1, rate: 75 });
  });

  it('无数据时三时段均为 0 且通过率为 0', () => {
    const stats = computeEnvOverviewStats([], NOW);
    for (const item of stats) {
      expect(item.runs).toBe(0);
      expect(item.pass).toBe(0);
      expect(item.fail).toBe(0);
      expect(item.rate).toBe(0);
    }
  });
});

describe('环境概览行排序与通过率分档', () => {
  it('按失败数降序、并列按时段内触发总数降序', () => {
    const rowA = makeRow({
      env_ip: 'A',
      pipelines: [makePipeline({ name: 'a', recent_builds: [{ status: 'failed', last_execution_time: iso(day(20, 9)) }] })],
    });
    const rowB = makeRow({
      env_ip: 'B',
      pipelines: [
        makePipeline({ name: 'b1', recent_builds: [{ status: 'success', last_execution_time: iso(day(20, 9)) }] }),
        makePipeline({ name: 'b2', recent_builds: [{ status: 'running', last_execution_time: iso(day(20, 9)) }] }),
      ],
    });
    const rowC = makeRow({
      env_ip: 'C',
      pipelines: [
        makePipeline({ name: 'c1', recent_builds: [{ status: 'failed', last_execution_time: iso(day(20, 9)) }] }),
        makePipeline({ name: 'c2', recent_builds: [{ status: 'success', last_execution_time: iso(day(20, 9)) }] }),
      ],
    });
    const summary = buildEnvSummaryRows([rowA, rowB, rowC], 'today', NOW);
    expect(summary.map((item) => item.envIp)).toEqual(['C', 'A', 'B']);
    expect(summary.map((item) => item.totalRun)).toEqual([2, 1, 2]);
    expect(summary.map((item) => item.passRate)).toEqual([50, 0, 50]);
  });

  it('没有执行记录时通过率为 0（页面展示为 —）', () => {
    const row = makeRow({ env_ip: 'A', pipelines: [] });
    const summary = buildEnvSummaryRows([row], 'today', NOW);
    expect(summary[0]).toMatchObject({ envIp: 'A', totalRun: 0, passRate: 0 });
  });

  it('通过率分档：80 绿、50 橙、低于 50 红', () => {
    expect(envPassRateLevel(100)).toBe('high');
    expect(envPassRateLevel(80)).toBe('high');
    expect(envPassRateLevel(79)).toBe('mid');
    expect(envPassRateLevel(50)).toBe('mid');
    expect(envPassRateLevel(49)).toBe('low');
    expect(envPassRateLevel(0)).toBe('low');
  });
});

describe('环境流水线矩阵模型', () => {
  const rows: EnvPipelineEnvRow[] = [
    makeRow({
      env_ip: '192.0.2.10',
      status: 'idle',
      purpose: '基线验证',
      pipelines: [
        makePipeline({
          name: 'p1',
          recent_builds: [
            { status: 'failed', last_execution_time: iso(day(20, 9, 5)) },
            { status: 'success', last_execution_time: iso(day(19, 9, 5)) },
          ],
        }),
        makePipeline({
          name: 'p2',
          recent_builds: [{ status: 'success', last_execution_time: iso(day(19, 9, 5)) }],
        }),
      ],
    }),
    makeRow({
      env_ip: '192.0.2.20',
      status: 'error',
      pipelines: [
        makePipeline({
          name: 'p3',
          recent_builds: [{ status: 'success', last_execution_time: iso(day(20, 10, 5)) }],
        }),
      ],
    }),
  ];

  it('今天视角：只看最新一条构建，按失败数排序并给出徽章', () => {
    const model = buildEnvMatrixModel(rows, 'today', NOW);
    expect(model.rangeLabel).toBe(ENV_MATRIX_RANGE_LABELS.today);
    expect(model.totalEnvs).toBe(2);
    expect(model.totalPipelines).toBe(3);
    expect(model.totalFailed).toBe(1);
    expect(model.rows.map((row) => row.envIp)).toEqual(['192.0.2.10', '192.0.2.20']);
    const first = model.rows[0];
    expect(first.product).toBe('HCI');
    expect(first.version).toBe('1.0');
    expect(first.purpose).toBe('基线验证');
    expect(first.statusLabel).toBe('空闲');
    expect(first.statusTone).toBe('pass');
    expect(first.totalPipelines).toBe(2);
    expect(first.runPipelines).toBe(1);
    expect(first.stats).toMatchObject({ pass: 0, fail: 1, run: 0, pending: 0, totalRuns: 1 });
    expect(first.badges.map((badge) => badge.name)).toEqual(['p1', 'p2']);
    expect(first.badges[0]).toMatchObject({
      label: '失败',
      tone: 'fail',
      inRange: true,
      timeLabel: '12/20 09:05',
      title: 'p1 · 失败 · 12/20 09:05',
    });
    expect(first.badges[1]).toMatchObject({
      label: '未触发',
      tone: 'other',
      inRange: false,
      timeLabel: '',
      title: 'p2 · 未触发 · -',
    });
    const second = model.rows[1];
    expect(second.statusLabel).toBe('异常');
    expect(second.statusTone).toBe('fail');
    expect(second.stats).toMatchObject({ pass: 1, fail: 0 });
    expect(second.badges[0]).toMatchObject({ label: '通过', tone: 'pass', inRange: true });
  });

  it('昨天视角下今天构建的流水线视为未触发，昨天构建仍计入', () => {
    const model = buildEnvMatrixModel(rows, 'yesterday', NOW);
    expect(model.rangeLabel).toBe('昨天');
    expect(model.totalFailed).toBe(0);
    // 192.0.2.10：p1 最新构建在今天（未触发），p2 昨天通过
    expect(model.rows[0].badges.map((badge) => badge.label)).toEqual(['未触发', '通过']);
    expect(model.rows[0].badges.map((badge) => badge.inRange)).toEqual([false, true]);
    expect(model.rows[0].runPipelines).toBe(1);
    // 192.0.2.20：唯一构建在今天（未触发）
    expect(model.rows[1].badges.map((badge) => badge.label)).toEqual(['未触发']);
    expect(model.rows[1].runPipelines).toBe(0);
    expect(model.rows[0].badges[0].timeLabel).toBe('');
    expect(model.rows[0].badges[1].timeLabel).toBe('12/19 09:05');
  });

  it('时段内未知状态保留原始状态文案；没有关联流水线的环境标记为空', () => {
    const model = buildEnvMatrixModel(
      [
        makeRow({
          env_ip: '192.0.2.30',
          status: 'mystery',
          pipelines: [
            makePipeline({
              name: 'p',
              recent_builds: [{ status: 'custom', last_execution_time: iso(day(20, 9)) }],
            }),
          ],
        }),
        makeRow({ env_ip: '192.0.2.40', product: '', version: '', purpose: '', pipelines: [] }),
      ],
      'today',
      NOW,
    );
    const [first, second] = model.rows;
    expect(first.statusLabel).toBe('未知');
    expect(first.badges[0]).toMatchObject({ label: 'custom', tone: 'other', inRange: true });
    expect(second.badges).toEqual([]);
    expect(second.product).toBe('-');
    expect(second.version).toBe('-');
    expect(second.purpose).toBe('-');
    expect(second.stats).toMatchObject({ pass: 0, fail: 0, run: 0, pending: 0, totalRuns: 0 });
  });

  it('最近 7 天视角包含一周内更早的构建', () => {
    const model = buildEnvMatrixModel(rows, '7days', NOW);
    expect(model.rangeLabel).toBe('最近7天');
    const first = model.rows[0];
    expect(first.runPipelines).toBe(2);
    expect(first.badges.map((badge) => badge.inRange)).toEqual([true, true]);
    expect(first.stats).toMatchObject({ pass: 1, fail: 1, totalRuns: 2 });
  });
});

describe('触发时间轴模型', () => {
  const rows: EnvPipelineEnvRow[] = [
    makeRow({
      env_ip: '192.0.2.10',
      pipelines: [
        makePipeline({
          name: 'p1',
          recent_builds: [
            { status: 'success', last_execution_time: iso(day(20, 10, 0)) },
            { status: 'failed', last_execution_time: iso(day(20, 12, 0)) },
          ],
        }),
        makePipeline({
          name: 'p2',
          recent_builds: [{ status: 'running', last_execution_time: iso(day(20, 10, 1)) }],
        }),
        makePipeline({
          name: 'p3',
          recent_builds: [{ status: 'pending', last_execution_time: iso(day(20, 10, 2)) }],
        }),
      ],
    }),
    makeRow({ env_ip: '192.0.2.20', pipelines: [] }),
  ];

  it('今天时间轴：刻度、桶聚合、点标题与热力条', () => {
    const model = buildEnvTimeline(rows, 'today', NOW);
    expect(model.rangeLabel).toBe('今天 24h');
    expect(model.ticks.map((tick) => tick.label)).toEqual([
      '00:00',
      '04:00',
      '08:00',
      '12:00',
      '16:00',
      '20:00',
      '24:00',
    ]);
    expect(model.ticks[0].leftPct).toBe(0);
    expect(model.ticks[6].leftPct).toBe(100);
    expect(model.heatBinCount).toBe(48);
    expect(model.heatBins).toHaveLength(48);
    expect(model.lanes).toHaveLength(2);
    const [first, second] = model.lanes;
    expect(first.envIp).toBe('192.0.2.10');
    expect(first.hasFail).toBe(true);
    expect(first.totalRun).toBe(4);
    expect(first.stats).toMatchObject({ pass: 1, fail: 1, run: 1, pending: 1 });
    expect(first.dots).toHaveLength(2);
    const merged = first.dots.find((dot) => dot.count === 3);
    expect(merged).toBeTruthy();
    expect(merged?.size).toBe(12);
    expect(merged?.tone).toBe('pass');
    expect(merged?.title).toContain('p1 · 12/20 10:00 · success');
    expect(merged?.title).toContain('p2 · 12/20 10:01 · running');
    expect(merged?.title).toContain('p3 · 12/20 10:02 · pending');
    const failedDot = first.dots.find((dot) => dot.tone === 'fail');
    expect(failedDot?.count).toBe(1);
    expect(failedDot?.size).toBe(8);
    expect(second.dots).toEqual([]);
    expect(second.totalRun).toBe(0);
    expect(second.hasFail).toBe(false);
    expect(model.heatBins[20]).toMatchObject({ count: 3, level: 4 });
    expect(model.heatBins[20].title).toContain('触发 3 次');
    expect(model.heatBins[24]).toMatchObject({ count: 1 });
    expect(model.heatBins[20].title).toContain('10:00 ~ 10:30');
  });

  it('最近 7 天时间轴：按天刻度、56 个时段与日期标题', () => {
    const model = buildEnvTimeline(rows, '7days', NOW);
    expect(model.rangeLabel).toBe('最近 7 天');
    expect(model.heatBinCount).toBe(56);
    expect(model.heatBins).toHaveLength(56);
    expect(model.ticks.map((tick) => tick.label)).toEqual([
      '12/14',
      '12/15',
      '12/16',
      '12/17',
      '12/18',
      '12/19',
      '12/20',
    ]);
    expect(model.ticks[6].leftPct).toBeCloseTo((144 / 168) * 100);
    expect(model.heatBins[0].title).toMatch(/^12\/14 00:00 ~ 12\/14 03:00 · 触发 0 次$/);
    expect(model.lanes[0].totalRun).toBe(4);
  });

  it('昨天时间轴不含今天的构建', () => {
    const model = buildEnvTimeline(rows, 'yesterday', NOW);
    expect(model.rangeLabel).toBe('昨天 24h');
    expect(model.ticks.map((tick) => tick.label)).toEqual([
      '00:00',
      '04:00',
      '08:00',
      '12:00',
      '16:00',
      '20:00',
      '24:00',
    ]);
    expect(model.lanes.every((lane) => lane.dots.length === 0 && lane.totalRun === 0)).toBe(true);
    expect(model.heatBins.every((bin) => bin.count === 0 && bin.level === 0)).toBe(true);
  });
});

describe('接口响应解析', () => {
  const isoToday = iso(day(20, 9));

  it('兼容 {data: []} 与裸数组响应并保留流水线构建', () => {
    const rows = extractEnvPipelineRows({
      success: true,
      data: [
        {
          env_ip: '192.0.2.10',
          product: 'HCI',
          version: '1.0',
          status: 'idle',
          pipelines: [
            {
              name: 'p1',
              is_active: 1,
              recent_builds: [{ status: 'success', last_execution_time: isoToday }],
            },
            'invalid',
          ],
        },
        null,
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ env_ip: '192.0.2.10', product: 'HCI', version: '1.0', status: 'idle' });
    expect(rows[0].pipelines).toHaveLength(1);
    expect(rows[0].pipelines?.[0]).toMatchObject({ name: 'p1', is_active: 1 });
    expect(rows[0].pipelines?.[0].recent_builds).toEqual([{ status: 'success', last_execution_time: isoToday }]);
    const bare = extractEnvPipelineRows([{ env_ip: '192.0.2.20', pipelines: [] }]);
    expect(bare).toHaveLength(1);
    expect(bare[0].env_ip).toBe('192.0.2.20');
  });

  it('非法数据返回空数组', () => {
    expect(extractEnvPipelineRows(null)).toEqual([]);
    expect(extractEnvPipelineRows({ data: 'oops' })).toEqual([]);
    expect(extractEnvPipelineRows({ success: false, error: 'x' })).toEqual([]);
  });

  it('识别错误响应并提取错误文案', () => {
    expect(envPipelinesErrorText({ error: '数据库连接失败' })).toBe('数据库连接失败');
    expect(envPipelinesErrorText({ success: false, message: '权限不足' })).toBe('权限不足');
    expect(envPipelinesErrorText({ success: false })).toBe('加载环境流水线失败');
    expect(envPipelinesErrorText({ success: true, data: [] })).toBe('');
    expect(envPipelinesErrorText([{ env_ip: '192.0.2.10' }])).toBe('');
    expect(envPipelinesErrorText(null)).toBe('');
  });
});

describe('时段类型辅助', () => {
  it('所有时段键都有矩阵与总览文案', () => {
    const ranges: EnvPipelineTimeRange[] = ['today', 'yesterday', '7days'];
    for (const range of ranges) {
      expect(ENV_MATRIX_RANGE_LABELS[range]).toBeTruthy();
      expect(ENV_RANGE_LABELS[range]).toBeTruthy();
    }
    expect(ENV_MATRIX_RANGE_LABELS).toEqual({ today: '今天', yesterday: '昨天', '7days': '最近7天' });
  });
});
