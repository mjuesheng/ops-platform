import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyPipelineFilters,
  buildClassifyRowData,
  buildCrhUrl,
  buildDateRange,
  buildDetailMap,
  buildDetailPopupModel,
  buildEmptyFilterReasons,
  buildFilterHintParts,
  buildIssueTitle,
  buildSyncSummaryText,
  caseDisplayName,
  caseFailCount,
  casePassRate,
  caseStatusDisplay,
  computeCaseStats,
  countRangeFailures,
  detailButtonText,
  failureTypeTagClass,
  failureTypeText,
  formatPipelineDetailDateTime,
  generateIssueTemplate,
  groupFailureReasons,
  handleResultTag,
  highlightKeywordParts,
  isPipelineDetailTimeInRange,
  isTruthyFlag,
  issueStatText,
  normalizePipelineDetailReason,
  parsePipelineDetailTime,
  processStatusText,
  reasonOptionLabel,
  resolveIssueDescription,
  resolveReasonFilter,
  withCaseKeys,
} from './pipelineDetailModel';
import type {
  PipelineCase,
  PipelineFailureDetail,
  PipelineFilterState,
} from './pipelineDetailModel';

const NO_FILTER: PipelineFilterState = { caseFilter: '', reasonFilter: '', dateRange: 'all' };

function makeCase(overrides: Partial<PipelineCase> = {}): PipelineCase {
  return {
    id: 1,
    case_name: 'case_a',
    real_case_name: '用例A',
    fail_count: 1,
    total_runs: 4,
    pass_count: 3,
    last_failure_time: '2026-06-15 10:00:00',
    failure_details: [],
    ...overrides,
  };
}

function makeDetail(overrides: Partial<PipelineFailureDetail> = {}): PipelineFailureDetail {
  return {
    failure_id: 11,
    failure_reason: '连接 10.0.0.1 超时 3 次',
    count: 2,
    env_infos: '10.0.0.1',
    failure_type: '产品bug',
    process_status: '待确认',
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 5, 15, 12, 0, 0));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('pipelineDetailModel · 失败原因归一与归并', () => {
  it('把 IP、UUID、时间戳与数字替换为占位符', () => {
    expect(
      normalizePipelineDetailReason('连接 10.0.0.1 失败，耗时 123 毫秒'),
    ).toBe('连接 <IP> 失败，耗时 <N> 毫秒');
    expect(
      normalizePipelineDetailReason(
        'id=550e8400-e29b-41d4-a716-446655440000 at 2026-01-02T03:04:05Z',
      ),
    ).toBe('id=<UUID> at <TS>');
    expect(
      normalizePipelineDetailReason('hash=0123456789abcdef0123456789abcdef ts=1700000000'),
    ).toBe('hash=<UUID> ts=<TS>');
    expect(normalizePipelineDetailReason('')).toBe('');
    expect(normalizePipelineDetailReason(null)).toBe('');
  });

  it('按归一化签名归并失败原因并按次数降序，保留首个代表文本', () => {
    const groups = groupFailureReasons([
      { failure_reason: '连接 10.0.0.1 超时', count: '2' },
      { failure_reason: '连接 10.0.0.2 超时', count: '3' },
      { failure_reason: '其他错误', count: '1' },
      { failure_reason: null, count: 'bad' },
    ]);
    expect(groups).toHaveLength(3);
    expect(groups[0]).toEqual({
      signature: '连接 <IP> 超时',
      representative: '连接 10.0.0.1 超时',
      count: 5,
    });
    expect(groups[1].signature).toBe('其他错误');
    expect(groups[2]).toEqual({ signature: '', representative: '', count: 0 });
  });

  it('下拉文案超过 60 字符截断并追加次数', () => {
    const short = { signature: 's', representative: '短原因', count: 2 };
    expect(reasonOptionLabel(short)).toBe('短原因 (2次)');
    const longReason = 'x'.repeat(80);
    const long = { signature: 'l', representative: longReason, count: 5 };
    expect(reasonOptionLabel(long)).toBe(`${'x'.repeat(60)}... (5次)`);
  });

  it('resolveReasonFilter 命中时返回选中下标，未命中清空过滤', () => {
    const groups = groupFailureReasons([
      { failure_reason: '连接 10.0.0.1 超时', count: 2 },
      { failure_reason: '其他错误', count: 1 },
    ]);
    const hit = resolveReasonFilter('连接 10.0.0.9 超时', groups);
    expect(hit).toEqual({ reasonFilter: '连接 <IP> 超时', selectedValue: '0' });
    const miss = resolveReasonFilter('完全不同', groups);
    expect(miss).toEqual({ reasonFilter: '', selectedValue: '' });
    expect(resolveReasonFilter('', groups)).toEqual({ reasonFilter: '', selectedValue: '' });
  });
});

describe('pipelineDetailModel · 日期范围与时间解析', () => {
  it('buildDateRange 对 all/未知返回 null，对 today/yesterday/7d 返回对应区间', () => {
    expect(buildDateRange('all')).toBeNull();
    expect(buildDateRange('')).toBeNull();
    expect(buildDateRange('unknown')).toBeNull();

    const today = buildDateRange('today');
    expect(today?.start).toEqual(new Date(2026, 5, 15, 0, 0, 0));
    expect(today?.end).toEqual(new Date(2026, 5, 16, 0, 0, 0));

    const yesterday = buildDateRange('yesterday');
    expect(yesterday?.start).toEqual(new Date(2026, 5, 14, 0, 0, 0));
    expect(yesterday?.end).toEqual(new Date(2026, 5, 15, 0, 0, 0));

    const week = buildDateRange('7D');
    expect(week?.start).toEqual(new Date(2026, 5, 9, 0, 0, 0));
    expect(week?.end).toEqual(new Date(2026, 5, 16, 0, 0, 0));
  });

  it('parsePipelineDetailTime 支持 ISO、MySQL DATETIME 与非法值', () => {
    expect(parsePipelineDetailTime(null)).toBeNull();
    expect(parsePipelineDetailTime('not-a-date')).toBeNull();
    expect(parsePipelineDetailTime('2026-06-15 08:30:00')).toEqual(
      new Date(2026, 5, 15, 8, 30, 0),
    );
    const iso = parsePipelineDetailTime('2026-06-15T00:30:00Z');
    expect(iso).not.toBeNull();
    expect(iso?.getTime()).toBe(Date.UTC(2026, 5, 15, 0, 30, 0));
  });

  it('isPipelineDetailTimeInRange 对 all 与空值返回 false，对区间内时间返回 true', () => {
    expect(isPipelineDetailTimeInRange('2026-06-15 10:00:00', 'all')).toBe(false);
    expect(isPipelineDetailTimeInRange('', 'today')).toBe(false);
    expect(isPipelineDetailTimeInRange('2026-06-15 10:00:00', 'today')).toBe(true);
    expect(isPipelineDetailTimeInRange('2026-06-14 10:00:00', 'today')).toBe(false);
    expect(isPipelineDetailTimeInRange('2026-06-14 10:00:00', 'yesterday')).toBe(true);
    expect(isPipelineDetailTimeInRange('2026-06-09 10:00:00', '7d')).toBe(true);
    expect(isPipelineDetailTimeInRange('2026-06-01 10:00:00', '7d')).toBe(false);
  });
});

describe('pipelineDetailModel · 筛选与过滤', () => {
  it('按用例名关键字过滤（大小写不敏感，优先真实名称）', () => {
    const data = [
      makeCase({ id: 1, real_case_name: 'Alpha 用例' }),
      makeCase({ id: 2, real_case_name: 'beta 用例' }),
      makeCase({ id: 3, real_case_name: '', case_name: 'gamma_case' }),
    ];
    const result = applyPipelineFilters(data, { ...NO_FILTER, caseFilter: 'ALPHA' }, false);
    expect(result.map((item) => item.id)).toEqual([1]);
    const byCaseName = applyPipelineFilters(data, { ...NO_FILTER, caseFilter: 'gamma' }, false);
    expect(byCaseName.map((item) => item.id)).toEqual([3]);
  });

  it('按失败原因签名过滤，只保留同签名明细', () => {
    const data = [
      makeCase({
        id: 1,
        failure_details: [
          makeDetail({ failure_reason: '连接 10.0.0.1 超时', count: 1 }),
          makeDetail({ failure_reason: '其他错误', count: 1 }),
        ],
      }),
      makeCase({
        id: 2,
        failure_details: [makeDetail({ failure_reason: '其他错误', count: 1 })],
      }),
    ];
    const result = applyPipelineFilters(
      data,
      { ...NO_FILTER, reasonFilter: '连接 <IP> 超时' },
      false,
    );
    expect(result.map((item) => item.id)).toEqual([1]);
    expect(result[0].failure_details).toHaveLength(1);
    expect(result[0].failure_details?.[0].failure_reason).toBe('连接 10.0.0.1 超时');
  });

  it('普通日期过滤按用例级 last_failure_time，缺失时间的用例被过滤', () => {
    const data = [
      makeCase({ id: 1, last_failure_time: '2026-06-15 09:00:00' }),
      makeCase({ id: 2, last_failure_time: '2026-06-14 09:00:00' }),
      makeCase({ id: 3, last_failure_time: '' }),
    ];
    const today = applyPipelineFilters(data, { ...NO_FILTER, dateRange: 'today' }, false);
    expect(today.map((item) => item.id)).toEqual([1]);
    const yesterday = applyPipelineFilters(data, { ...NO_FILTER, dateRange: 'yesterday' }, false);
    expect(yesterday.map((item) => item.id)).toEqual([2]);
  });

  it('失败分析跳转（fromFailure）按失败记录时间过滤并裁剪明细', () => {
    const data = [
      makeCase({
        id: 1,
        last_failure_time: '2026-01-01 00:00:00',
        failure_details: [
          makeDetail({
            failure_id: 1,
            count: 2,
            cf_count: 2,
            build_details: [
              { build_url: 'u1', start_time: '2026-06-15 09:00:00', env_info: 'env1' },
              { build_url: 'u2', start_time: '2026-06-14 09:00:00', env_info: 'env2' },
            ],
            cf_time_list: [
              { time: '2026-06-15 09:30:00', build_urls: ['u1'], case_id: 'c1' },
              '2026-06-14 09:30:00',
            ],
          }),
          makeDetail({
            failure_id: 2,
            failure_reason: '旧失败',
            count: 1,
            cf_count: 1,
            cf_time_list: ['2026-06-14 09:30:00'],
          }),
        ],
      }),
      makeCase({
        id: 2,
        failure_details: [
          makeDetail({
            failure_id: 3,
            cf_count: 1,
            cf_time_list: ['2026-06-14 09:30:00'],
          }),
        ],
      }),
    ];
    const result = applyPipelineFilters(data, { ...NO_FILTER, dateRange: 'today' }, true);
    expect(result.map((item) => item.id)).toEqual([1]);
    const details = result[0].failure_details ?? [];
    expect(details).toHaveLength(2);
    expect(details[0].failure_id).toBe(1);
    expect(details[0].build_details).toHaveLength(1);
    expect(details[0].build_details?.[0].build_url).toBe('u1');
    expect(details[0].cf_time_list).toHaveLength(1);
    expect(details[0].cf_count).toBe(1);
    // 旧口径：有 cf_count 但时间范围内无记录时保留明细，仅裁剪记录列表
    expect(details[1].failure_id).toBe(2);
    expect(details[1].cf_time_list).toEqual([]);
    expect(details[1].cf_count).toBe(1);
  });

  it('无日期范围时仅按原因筛选，cf_time_list 截断不覆盖 cf_count', () => {
    const data = [
      makeCase({
        id: 1,
        failure_details: [
          makeDetail({
            failure_id: 9,
            failure_reason: '其他错误',
            cf_count: 500,
            cf_time_list: ['2026-06-15 09:30:00', '2026-06-14 09:30:00'],
          }),
        ],
      }),
    ];
    const result = applyPipelineFilters(data, { ...NO_FILTER, reasonFilter: '其他错误' }, true);
    expect(result).toHaveLength(1);
    expect(result[0].failure_details?.[0].cf_count).toBe(500);
    expect(result[0].failure_details?.[0].cf_time_list).toHaveLength(2);
  });

  it('cf 记录缺时间时回退该构建的 start_time 判断时间范围', () => {
    const data = [
      makeCase({
        id: 1,
        failure_details: [
          makeDetail({
            failure_id: 1,
            cf_count: 1,
            build_details: [
              { build_url: 'u1', start_time: '2026-06-15 08:00:00', env_info: 'env1' },
            ],
            cf_time_list: [{ time: '', build_urls: ['u1'], case_id: 'c1' }],
          }),
        ],
      }),
    ];
    const result = applyPipelineFilters(data, { ...NO_FILTER, dateRange: 'today' }, true);
    expect(result).toHaveLength(1);
    expect(result[0].failure_details?.[0].cf_time_list).toHaveLength(1);
  });

  it('buildDetailMap 只保留同一 build_url 的首条', () => {
    const map = buildDetailMap([
      { build_url: 'u1', start_time: 't1', env_info: 'e1' },
      { build_url: 'u1', start_time: 't2', env_info: 'e2' },
      { build_url: '', start_time: 't3' },
    ]);
    expect(map.size).toBe(1);
    expect(map.get('u1')?.start_time).toBe('t1');
  });
});

describe('pipelineDetailModel · 展示与统计', () => {
  it('caseFailCount/casePassRate/caseDisplayName 处理缺省与字符串值', () => {
    expect(caseFailCount(makeCase({ fail_count: '3' }))).toBe(3);
    expect(caseFailCount(makeCase({ fail_count: null }))).toBe(0);
    expect(casePassRate(makeCase({ total_runs: '3', pass_count: '2' }))).toBe(67);
    expect(casePassRate(makeCase({ total_runs: 0, pass_count: 0 }))).toBe(0);
    expect(caseDisplayName(makeCase({ real_case_name: '名称' }))).toBe('名称');
    expect(caseDisplayName(makeCase({ real_case_name: null }))).toBe('未知用例');
  });

  it('countRangeFailures 统计范围内失败次数并回退构建起始时间', () => {
    const item = makeCase({
      failure_details: [
        makeDetail({
          build_details: [
            { build_url: 'u1', start_time: '2026-06-15 08:00:00' },
            { build_url: 'u2', start_time: '2026-06-14 08:00:00' },
          ],
          cf_time_list: [
            { time: '2026-06-15 09:00:00', build_urls: ['u1'] },
            { time: '', build_urls: ['u1'] },
            { time: '2026-06-14 09:00:00', build_urls: ['u2'] },
          ],
        }),
      ],
    });
    expect(countRangeFailures(item, 'today')).toBe(2);
    expect(countRangeFailures(item, 'all')).toBe(0);
  });

  it('caseStatusDisplay 区分成功、失败与时间范围内部分失败', () => {
    const successCase = makeCase({ fail_count: 0 });
    expect(caseStatusDisplay(successCase, 'all')).toEqual({
      text: '✓ 成功',
      cls: 'tag tag-auto',
      success: true,
    });

    const partial = makeCase({
      fail_count: 3,
      failure_details: [
        makeDetail({
          cf_time_list: ['2026-06-15 09:00:00', '2026-06-14 09:00:00'],
        }),
      ],
    });
    expect(caseStatusDisplay(partial, 'today')).toEqual({
      text: '✗ 失败 3次（时间范围内 1次）',
      cls: 'tag tag-bug',
      success: false,
    });
    expect(caseStatusDisplay(partial, 'all')).toEqual({
      text: '✗ 失败 3次',
      cls: 'tag tag-bug',
      success: false,
    });

    const same = makeCase({
      fail_count: 1,
      failure_details: [makeDetail({ cf_time_list: ['2026-06-15 09:00:00'] })],
    });
    expect(caseStatusDisplay(same, 'today').text).toBe('✗ 失败 1次');
  });

  it('highlightKeywordParts 保留大小写并支持正则特殊字符', () => {
    expect(highlightKeywordParts('Alpha beta ALPHA', 'alpha')).toEqual([
      { text: 'Alpha', mark: true },
      { text: ' beta ', mark: false },
      { text: 'ALPHA', mark: true },
    ]);
    expect(highlightKeywordParts('a+b aab', 'a+')).toEqual([
      { text: 'a+', mark: true },
      { text: 'b aab', mark: false },
    ]);
    expect(highlightKeywordParts('原文', '  ')).toEqual([{ text: '原文', mark: false }]);
  });

  it('buildFilterHintParts/buildEmptyFilterReasons 生成过滤提示片段', () => {
    const groups = groupFailureReasons([
      { failure_reason: 'y'.repeat(50), count: 2 },
    ]);
    const filter: PipelineFilterState = {
      caseFilter: ' 登录 ',
      reasonFilter: groups[0].signature,
      dateRange: 'today',
    };
    const parts = buildFilterHintParts(filter, groups);
    expect(parts[0]).toEqual({ label: '用例名', value: '登录' });
    expect(parts[1]).toEqual({
      label: '失败原因',
      value: `${'y'.repeat(40)}...`,
    });
    expect(parts[2]).toEqual({ label: '时间范围', value: '今天' });
    expect(buildEmptyFilterReasons(filter)).toEqual([
      '用例名「登录」',
      `失败原因包含"${groups[0].signature.substring(0, 40)}${
        groups[0].signature.length > 40 ? '...' : ''
      }"`,
      '时间范围今天',
    ]);
    expect(buildFilterHintParts(NO_FILTER, groups)).toEqual([]);
    expect(buildEmptyFilterReasons(NO_FILTER)).toEqual([]);
  });

  it('computeCaseStats 与 issueStatText 统计用例、失败与问题数', () => {
    const data = [
      makeCase({
        id: 1,
        fail_count: 2,
        failure_details: [
          makeDetail({ issue_url: '' }),
          makeDetail({ issue_url: 'http://issue/1' }),
        ],
      }),
      makeCase({ id: 2, fail_count: 0, failure_details: [] }),
    ];
    const stats = computeCaseStats(data);
    expect(stats).toEqual({
      total: 2,
      failed: 1,
      passed: 1,
      issueCount: 2,
      createdIssueCount: 1,
    });
    expect(issueStatText(stats)).toBe('1/2');
    const noIssue = computeCaseStats([data[1]]);
    expect(issueStatText(noIssue)).toBe('0');
  });

  it('标签映射与文本缺省值保持一致', () => {
    expect(failureTypeTagClass('待确认')).toBe('tag-pending');
    expect(failureTypeTagClass('产品bug')).toBe('tag-bug');
    expect(failureTypeTagClass('产品变更')).toBe('tag-bug');
    expect(failureTypeTagClass('缺少环境')).toBe('tag-env');
    expect(failureTypeTagClass('基础设施')).toBe('tag-env');
    expect(failureTypeTagClass('测试设计')).toBe('tag-auto');
    expect(failureTypeTagClass('自动化问题')).toBe('tag-auto');
    expect(failureTypeTagClass('未知')).toBe('tag-other');
    expect(failureTypeText(null)).toBe('待确认');
    expect(failureTypeText('产品bug')).toBe('产品bug');

    expect(handleResultTag('unhandle')).toBeNull();
    expect(handleResultTag('')).toBeNull();
    expect(handleResultTag('handling')).toEqual({ text: '处理中', cls: 'tag-other' });
    expect(handleResultTag('waiting_bug_to_fixed')).toEqual({
      text: '等待bug解决',
      cls: 'tag-bug',
    });
    expect(handleResultTag('custom_status')).toEqual({
      text: 'custom_status',
      cls: 'tag-pending',
    });
    expect(processStatusText('')).toBe('待确认');
    expect(processStatusText('处理中')).toBe('处理中');
  });

  it('formatPipelineDetailDateTime 格式化本地时间，空值/非法值返回 -', () => {
    expect(formatPipelineDetailDateTime(null)).toBe('-');
    expect(formatPipelineDetailDateTime('bad')).toBe('-');
    expect(formatPipelineDetailDateTime('2026-06-15 08:05:09')).toBe('2026-06-15 08:05:09');
  });

  it('withCaseKeys 生成稳定 key 与顺序下标', () => {
    const rows = withCaseKeys([
      makeCase({ id: 7 }),
      makeCase({ id: null, case_name: 'c2' }),
      makeCase({ id: null, case_name: '' }),
    ]);
    expect(rows.map((row) => row.__key)).toEqual(['7', 'c2', '__index_2']);
    expect(rows.map((row) => row.__index)).toEqual([0, 1, 2]);
  });

  it('isTruthyFlag 兼容布尔与字符串参数', () => {
    expect(isTruthyFlag(true)).toBe(true);
    expect(isTruthyFlag('1')).toBe(true);
    expect(isTruthyFlag('true')).toBe(true);
    expect(isTruthyFlag('0')).toBe(false);
    expect(isTruthyFlag(undefined)).toBe(false);
  });
});

describe('pipelineDetailModel · 详情/Issue/同步辅助', () => {
  it('detailButtonText 按构建记录数或失败次数显示', () => {
    expect(detailButtonText(makeDetail({ build_details: [], cf_count: 0 }))).toBe('详情');
    expect(detailButtonText(makeDetail({ build_details: [], cf_count: 3 }))).toBe('详情(3)');
    expect(
      detailButtonText(
        makeDetail({
          cf_count: 3,
          build_details: [{ build_url: 'u1' }, { build_url: 'u2' }],
        }),
      ),
    ).toBe('详情(2)');
  });

  it('buildDetailPopupModel 按构建分组、排序并生成文案', () => {
    const detail = makeDetail({
      failure_reason: '失败原因X',
      env_infos: 'envA',
      cf_count: 3,
      cf_last_time: '2026-06-15 11:00:00',
      build_details: [
        {
          build_url: 'https://crh.example/build?id=build%2D2',
          start_time: '2026-06-15 10:00:00',
          end_time: '2026-06-15 10:30:00',
          env_info: 'env-from-build',
        },
        {
          build_url: 'https://crh.example/build?id=build-1',
          start_time: '2026-06-14 10:00:00',
          end_time: '2026-06-14 10:30:00',
          env_info: 'env-old',
        },
      ],
      cf_time_list: [
        {
          time: '2026-06-15 10:10:00',
          build_urls: ['https://crh.example/build?id=build%2D2'],
          case_id: 'abcdef1234567890',
          env_info: 'envA',
          full_case_name: '完整用例名',
        },
        {
          time: '2026-06-15 10:20:00',
          build_urls: ['https://crh.example/build?id=build%2D2'],
          case_id: 'abcdef1234567891',
          env_info: 'envA',
        },
        {
          time: '2026-06-14 10:10:00',
          build_urls: ['https://crh.example/build?id=build-1'],
          case_id: 'abcdef1234567892',
          env_info: 'envB',
        },
      ],
    });
    const model = buildDetailPopupModel(detail, '用例A');
    expect(model.title).toBe('用例A - 失败详情');
    expect(model.failureReason).toBe('失败原因X');
    expect(model.envInfos).toBe('envA');
    expect(model.groups).toHaveLength(2);
    expect(model.groups[0].label).toBe('build-2');
    expect(model.groups[0].caseName).toBe('完整用例名');
    expect(model.groups[0].failCount).toBe(2);
    expect(model.groups[0].timeText).toBe('开始: 2026-06-15 10:00:00');
    expect(model.groups[0].envInfo).toBe('envA');
    expect(model.groups[0].failures[0]).toEqual({
      cidShort: '34567890',
      envInfo: 'envA',
      time: '2026-06-15 10:00:00',
    });
    expect(model.groups[1].label).toBe('build-1');
    expect(model.groups[1].envInfo).toBe('envB');
    expect(model.totalText).toContain('共 2 个构建记录 / 3 次失败');
    expect(model.totalText).toContain('最近: 2026-06-15 11:00:00');
  });

  it('buildDetailPopupModel 处理无失败记录与记录为空的空态', () => {
    const none = buildDetailPopupModel(makeDetail({ cf_count: 0, cf_time_list: [] }), '用例A');
    expect(none.emptyText).toBe('无失败记录');
    expect(none.groups).toEqual([]);

    const emptyList = buildDetailPopupModel(
      makeDetail({ cf_count: 4, cf_time_list: [], cf_last_time: null }),
      '用例A',
    );
    expect(emptyList.emptyText).toBe('失败 4 次，但失败记录列表为空。');
    expect(emptyList.totalText).toBe('');
  });

  it('generateIssueTemplate/resolveIssueDescription 构造 Issue 描述', () => {
    const reason = 'r'.repeat(210);
    const fill = {
      env_info: 'envX',
      problem_count: 3,
      problem_times: '2026-06-15',
      pipeline_name: '流水线A',
      case_name: '用例A',
      failure_reason: reason,
    };
    const text = generateIssueTemplate(fill);
    expect(text).toBe(
      `## 1、是否阻塞，如果阻塞请填写阻塞了什么测试活动与影响面（必填）：
否

## 2、环境信息与日志链接（必填）：
### 2.1、HCI版本信息
SSH获取版本信息

### 2.2、SCP版本信息
不涉及

### 2.3、环境IP信息或排障日志链接 （日志收集指引：VT-HCI6.12.0-排障平台收集日志指引 - VT - WiKi文档协同平台）
envX

## 3、问题时间（必填）：
共出现3次
>>>
2026-06-15
>>>

## 4、执行操作和参数（必填）：
### 4.1【给出参数，虚拟机id、名称等创建、编辑参数】
流水线名称：流水线A
失败用例：用例A

### 4.2 【流水线报错】（复制页面日志的文字） 备注：能贴文字就不要贴图片
\`\`\`
${reason}
\`\`\`

## 5、问题现象（必填）：
用例A 执行失败：${'r'.repeat(200)}...

## 6、期望现象（必填）：
用例应该执行成功`,
    );

    const withLinks = generateIssueTemplate({
      ...fill,
      failure_reason: '短原因',
      collect_log_links: 'http://log',
    });
    expect(withLinks).toContain('envX\n\n**采集日志链接：**\nhttp://log\n\n## 3、问题时间');
    expect(withLinks).toContain('用例A 执行失败：短原因\n\n## 6、期望现象');

    const withoutLinks = generateIssueTemplate({ ...fill, failure_reason: '短原因' });
    expect(withoutLinks).not.toContain('**采集日志链接：**');
    expect(withoutLinks).toContain('envX\n\n## 3、问题时间');

    expect(resolveIssueDescription({ td_template: '自定义模板' })).toBe('自定义模板');
    expect(resolveIssueDescription({ td_template: '  ', env_info: 'e' })).toContain(
      '## 2.3、环境IP信息或排障日志链接 （日志收集指引：VT-HCI6.12.0-排障平台收集日志指引 - VT - WiKi文档协同平台）\ne',
    );
  });

  it('buildIssueTitle 截断超过 50 字的失败原因并拼接管道名称', () => {
    const reason = 'x'.repeat(60);
    expect(buildIssueTitle('流水线A', '用例A', reason)).toBe(
      `流水线A失败：用例A - ${'x'.repeat(50)}...`,
    );
    expect(buildIssueTitle(null, '用例A', '短原因')).toBe('失败：用例A - 短原因');
  });

  it('buildSyncSummaryText 输出构建/用例/失败数及错误提示', () => {
    expect(
      buildSyncSummaryText({ builds: 2, cases: 5, failures: 1 }),
    ).toBe('同步完成！\n构建数: 2\n用例结果: 5\n失败记录: 1');
    expect(
      buildSyncSummaryText({
        builds: '3',
        cases: null,
        failures: undefined,
        errors: [{ error: 'e1' }, 'e2', null],
        error: '提示信息',
      }),
    ).toBe('同步完成！\n构建数: 3\n用例结果: 0\n失败记录: 0\n\n错误: e1; e2\n\n提示: 提示信息');
  });

  it('buildClassifyRowData 归一缺省字段与 test_result_detail', () => {
    expect(buildClassifyRowData(makeDetail())).toEqual({
      test_result: 'auto_failed',
      handle_result: 'unhandle',
      result_desc: '',
      test_result_detail: '',
    });
    expect(
      buildClassifyRowData(
        makeDetail({
          test_result: 'manual_failed',
          handle_result: 'handling',
          result_desc: '描述',
          test_result_detail: { a: 1 },
        }),
      ),
    ).toEqual({
      test_result: 'manual_failed',
      handle_result: 'handling',
      result_desc: '描述',
      test_result_detail: '{"a":1}',
    });
    expect(
      buildClassifyRowData(makeDetail({ test_result_detail: '纯文本' })).test_result_detail,
    ).toBe('纯文本');
  });

  it('buildCrhUrl 仅在存在 pipeline_id 时生成 CRH 链接', () => {
    expect(buildCrhUrl(null, 'n', null)).toBe('');
    const url = buildCrhUrl(900, '流水 线', 'feat x');
    expect(url).toBe(
      'https://crh.sangfor.com/#/ares/test-manage/assembly-line-manage/components/standardlinetab/detail?id=900&name=%E6%B5%81%E6%B0%B4%20%E7%BA%BF&tab=LineTable&feature=feat%20x&pageTab=buildProcess',
    );
  });
});
