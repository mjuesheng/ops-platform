import { beforeEach, describe, expect, it } from 'vitest';
import {
  PIPELINE_INSP_ALL_KEYS,
  PIPELINE_INSP_COLUMNS,
  PIPELINE_INSP_DEFAULT_COLUMNS,
  PIPELINE_INSP_STORAGE_KEY,
  applyVisibleColumnsChange,
  buildAiCardView,
  buildAiProgressView,
  buildDetailNavParams,
  buildFilterChips,
  buildInspectionInfoView,
  buildTriggerToast,
  columnFilterOptions,
  errorMessage,
  failureTypeTag,
  filterCount,
  filterInspectionRows,
  formatAiTime,
  formatDateTime,
  handleResultTag,
  isFailureRecordClassifiable,
  loadVisibleColumns,
  nextSortState,
  parseVisibleColumns,
  saveVisibleColumns,
  testResultBadge,
  truncateText,
} from './pipelineInspectionModel';

const ROWS = [
  {
    id: 'r1',
    pipeline_id: 'p-1',
    pipeline_name: 'BetaSuite',
    real_case_name: '用例 A (linux)',
    case_name: 'case_a',
    failure_reason: '自动化执行超时',
    failure_count: 5,
    last_occurrence: '2026-01-02T03:04:05Z',
    test_result: 'auto_failed',
    failure_type: '产品bug',
    handle_result: 'waiting_bug_to_fixed',
    group_signature: 'sig-a',
  },
  {
    id: 'r2',
    pipeline_id: 'p-2',
    pipeline_name: 'AlphaSuite',
    case_name: 'case_b',
    failure_reason: '环境故障导致失败',
    failure_count: 12,
    test_result: 'block',
    failure_type: '环境故障',
    process_status: '处理中',
  },
  {
    id: 'tmp-1',
    pipeline_name: 'GammaSuite',
    case_name: 'case_c',
    failure_reason: '',
    failure_count: 3,
    test_result: 'debug_successed',
    failure_type: '',
    handle_result: 'custom_value',
  },
];

describe('pipelineInspectionModel · 列定义与常量', () => {
  it('列定义与旧脚本一致的 key/label/width/排序/筛选能力', () => {
    expect(PIPELINE_INSP_COLUMNS.map((c) => c.key)).toEqual([
      'pipeline_name', 'case_name', 'failure_reason', 'failure_count', 'last_occurrence',
      'test_result', 'failure_type', 'handle_result', 'actions',
    ]);
    expect(PIPELINE_INSP_COLUMNS.map((c) => c.label)).toEqual([
      '测试套名称', '用例名称', '失败原因', '失败次数', '构建创建时间',
      '测试结果', '失败分类', '处理结果', '操作',
    ]);
    expect(PIPELINE_INSP_COLUMNS.map((c) => c.width)).toEqual([150, 150, 200, 80, 150, 100, 100, 120, 120]);
    const byKey = Object.fromEntries(PIPELINE_INSP_COLUMNS.map((c) => [c.key, c]));
    expect(byKey.actions.sortable).toBe(false);
    expect(byKey.actions.filterKind).toBe('none');
    expect(byKey.failure_reason.filterKind).toBe('text');
    expect(byKey.test_result.filterKind).toBe('select');
    expect(byKey.failure_count.filterKind).toBe('none');
    expect(PIPELINE_INSP_DEFAULT_COLUMNS).toEqual(PIPELINE_INSP_ALL_KEYS);
  });
});

describe('pipelineInspectionModel · 巡检信息与时间格式', () => {
  it('loadInfo 字段格式化：环境 ip:port、类型缺省、时间范围取 inspect_end_date', () => {
    const view = buildInspectionInfoView({
      id: 7,
      env_ip: '10.0.0.1',
      port: 8443,
      env_type: 'HCI',
      start_time: '2026-01-02T03:04:05Z',
      inspect_end_date: '2026-01-02T04:04:05Z',
      end_time: '2026-01-02T05:04:05Z',
    });
    const start = new Date('2026-01-02T03:04:05Z').toLocaleString('zh-CN');
    const end = new Date('2026-01-02T04:04:05Z').toLocaleString('zh-CN');
    expect(view.id).toBe('7');
    expect(view.envText).toBe('10.0.0.1:8443');
    expect(view.typeText).toBe('HCI');
    expect(view.timeText).toBe(start);
    expect(view.rangeText).toBe(`${start} ~ ${end}`);
  });

  it('缺省字段：端口默认 443、无类型为 -、无 end 时回退 end_time、无时间范围显示 - ~ -', () => {
    const view = buildInspectionInfoView({ env_ip: '10.0.0.2', end_time: '2026-01-03T00:00:00Z' });
    expect(view.envText).toBe('10.0.0.2:443');
    expect(view.typeText).toBe('-');
    expect(view.timeText).toBe('-');
    expect(view.rangeText).toBe(`- ~ ${new Date('2026-01-03T00:00:00Z').toLocaleString('zh-CN')}`);
    expect(buildInspectionInfoView(null).rangeText).toBe('- ~ -');
  });

  it('表格时间格式化与 AI 时间格式化差异（无效值表格 -，AI 原样返回）', () => {
    expect(formatDateTime('')).toBe('-');
    expect(formatDateTime('invalid-date')).toBe('-');
    const expected = `${new Date('2026-01-02T03:04:05Z').getFullYear()}-01-02`;
    expect(formatDateTime('2026-01-02T03:04:05Z').startsWith(expected)).toBe(true);
    expect(formatDateTime('2026-01-02T03:04:05Z')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(formatAiTime(undefined)).toBe('-');
    expect(formatAiTime('not-a-date')).toBe('not-a-date');
    expect(formatAiTime('2026-01-02T03:04:05Z')).toBe(formatDateTime('2026-01-02T03:04:05Z'));
  });

  it('truncateText 空值返回 -，超长追加省略号', () => {
    expect(truncateText('', 10)).toBe('-');
    expect(truncateText(undefined, 10)).toBe('-');
    expect(truncateText('short', 10)).toBe('short');
    expect(truncateText('abcdefghijklmn', 10)).toBe('abcdefghij...');
  });
});

describe('pipelineInspectionModel · 标签映射', () => {
  it('失败分类标签映射与未知回退 tag-other、缺省文案待确认', () => {
    expect(failureTypeTag('待确认')).toEqual({ label: '待确认', cls: 'tag-pending' });
    expect(failureTypeTag('产品bug')).toEqual({ label: '产品bug', cls: 'tag-bug' });
    expect(failureTypeTag('缺失环境')).toEqual({ label: '缺失环境', cls: 'tag-other' });
    expect(failureTypeTag('')).toEqual({ label: '待确认', cls: 'tag-other' });
    expect(failureTypeTag(undefined)).toEqual({ label: '待确认', cls: 'tag-other' });
  });

  it('测试结果映射与未知回退 auto_failed', () => {
    expect(testResultBadge('auto_failed')).toEqual({ label: '自动化失败', cls: 'status-running' });
    expect(testResultBadge('block')).toEqual({ label: '阻塞', cls: 'status-warning' });
    expect(testResultBadge('debug_successed')).toEqual({ label: '调试成功', cls: 'status-success' });
    expect(testResultBadge('other')).toEqual({ label: '自动化失败', cls: 'status-running' });
  });

  it('处理结果：英文/中文映射与未知回退', () => {
    expect(handleResultTag('waiting_bug_to_fixed')).toEqual({ label: '等待bug解决', cls: 'tag-bug' });
    expect(handleResultTag('unhandle')).toEqual({ label: '未处理', cls: 'tag-pending' });
    expect(handleResultTag('处理中')).toEqual({ label: '处理中', cls: 'tag-other' });
    expect(handleResultTag('CI重跑中')).toEqual({ label: 'CI重跑中', cls: 'tag-auto' });
    expect(handleResultTag('custom_value')).toEqual({ label: 'custom_value', cls: 'tag-pending' });
    expect(handleResultTag('')).toEqual({ label: '待确认', cls: 'tag-pending' });
  });

  it('失败记录可分类判断：tmp- 前缀与空 id 不可分类', () => {
    expect(isFailureRecordClassifiable({ id: 'r1' })).toBe(true);
    expect(isFailureRecordClassifiable({ id: 10 })).toBe(true);
    expect(isFailureRecordClassifiable({ id: 'tmp-1' })).toBe(false);
    expect(isFailureRecordClassifiable({})).toBe(false);
    expect(isFailureRecordClassifiable(null)).toBe(false);
  });
});

describe('pipelineInspectionModel · 筛选、搜索与排序', () => {
  it('全局搜索对全列做不区分大小写的子串匹配并去除首尾空格', () => {
    expect(filterInspectionRows(ROWS, '  betaSUITE ', {}, null, null).map((r) => r.id)).toEqual(['r1']);
    expect(filterInspectionRows(ROWS, '环境故障', {}, null, null).map((r) => r.id)).toEqual(['r2']);
    expect(filterInspectionRows(ROWS, '', {}, null, null)).toHaveLength(3);
  });

  it('文本列筛选不区分大小写子串匹配，多列同时满足（AND）', () => {
    expect(filterInspectionRows(ROWS, '', { failure_reason: '超时' }, null, null).map((r) => r.id)).toEqual(['r1']);
    expect(filterInspectionRows(ROWS, '', { failure_reason: '超时', case_name: 'case_a' }, null, null).map((r) => r.id)).toEqual(['r1']);
    expect(filterInspectionRows(ROWS, '', { failure_reason: '超时', case_name: 'case_b' }, null, null)).toHaveLength(0);
    expect(filterInspectionRows(ROWS, '', { case_name: 'CASE_A' }, null, null).map((r) => r.id)).toEqual(['r1']);
    expect(filterInspectionRows(ROWS, '', { case_name: 'CASE' }, null, null).map((r) => r.id)).toEqual(['r1', 'r2', 'tmp-1']);
  });

  it('选择列筛选命中任一选中值（多选 OR）', () => {
    expect(filterInspectionRows(ROWS, '', { test_result: ['auto_failed', 'block'] }, null, null).map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(filterInspectionRows(ROWS, '', { failure_type: ['环境故障'] }, null, null).map((r) => r.id)).toEqual(['r2']);
    expect(filterInspectionRows(ROWS, '', { test_result: [] }, null, null)).toHaveLength(3);
    // 处理结果列按原始字段匹配（展示回退 process_status 不参与筛选）
    expect(filterInspectionRows(ROWS, '', { handle_result: ['处理中'] }, null, null)).toHaveLength(0);
  });

  it('排序：数字列按数值差值，字符串列按 zh-CN 数字感知比较，desc 取反', () => {
    expect(filterInspectionRows(ROWS, '', {}, 'failure_count', 'asc').map((r) => r.id)).toEqual(['tmp-1', 'r1', 'r2']);
    expect(filterInspectionRows(ROWS, '', {}, 'failure_count', 'desc').map((r) => r.id)).toEqual(['r2', 'r1', 'tmp-1']);
    expect(filterInspectionRows(ROWS, '', {}, 'pipeline_name', 'asc').map((r) => r.id)).toEqual(['r2', 'r1', 'tmp-1']);
    expect(filterInspectionRows(ROWS, '', {}, 'pipeline_name', 'desc').map((r) => r.id)).toEqual(['tmp-1', 'r1', 'r2']);
    expect(filterInspectionRows(ROWS, '', {}, null, null).map((r) => r.id)).toEqual(['r1', 'r2', 'tmp-1']);
  });

  it('选择列选项：test_result 使用固定选项，其余从数据去重排序并忽略空值/-', () => {
    expect(columnFilterOptions('test_result', ROWS)).toEqual(['auto_failed', 'block', 'debug_successed']);
    expect(columnFilterOptions('pipeline_name', ROWS)).toEqual(['AlphaSuite', 'BetaSuite', 'GammaSuite']);
    const options = columnFilterOptions('failure_type', ROWS);
    expect(options).toEqual(['产品bug', '环境故障']);
    const weird = [{ pipeline_name: '-' }, { pipeline_name: '' }, { pipeline_name: null }, { pipeline_name: ['A', 'B'] }];
    expect(columnFilterOptions('pipeline_name', weird as never)).toEqual(['A', 'B']);
  });

  it('筛选条件 chips 与计数：select 用中文标签、多值用顿号、搜索计入计数', () => {
    const chips = buildFilterChips({
      case_name: 'case_a',
      test_result: ['auto_failed', 'block'],
      failure_type: ['产品bug'],
    });
    expect(chips).toEqual([
      { key: 'case_name', label: '用例名称：case_a' },
      { key: 'test_result', label: '测试结果：自动化失败、阻塞' },
      { key: 'failure_type', label: '失败分类：产品bug' },
    ]);
    expect(filterCount({}, '')).toBe(0);
    expect(filterCount({}, 'x')).toBe(1);
    expect(filterCount({ case_name: 'a', test_result: ['block'] }, 'x')).toBe(3);
  });
});

describe('pipelineInspectionModel · 列可见性与排序状态', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('parseVisibleColumns：空值/非法 JSON 回退全部列', () => {
    expect(parseVisibleColumns(null)).toEqual(PIPELINE_INSP_ALL_KEYS);
    expect(parseVisibleColumns('{bad')).toEqual(PIPELINE_INSP_ALL_KEYS);
    expect(parseVisibleColumns('{"visible":[],"known":[]}')).toEqual(PIPELINE_INSP_ALL_KEYS);
  });

  it('parseVisibleColumns：新列默认展示、未知列忽略、兼容旧纯数组格式', () => {
    const stored = JSON.stringify({ visible: ['case_name', 'unknown-key'], known: ['case_name'] });
    const visible = parseVisibleColumns(stored);
    expect(visible).toContain('case_name');
    expect(visible).not.toContain('unknown-key');
    expect(visible).toContain('actions');
    expect(visible).toEqual(expect.arrayContaining(PIPELINE_INSP_ALL_KEYS));

    const arrayFormat = parseVisibleColumns(JSON.stringify(['case_name']));
    expect(arrayFormat).toEqual(expect.arrayContaining(['case_name', ...PIPELINE_INSP_ALL_KEYS]));
  });

  it('saveVisibleColumns 写入 {visible, known} 且 loadVisibleColumns 可还原', () => {
    saveVisibleColumns(['case_name', 'failure_reason']);
    const raw = localStorage.getItem(PIPELINE_INSP_STORAGE_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw as string) as { visible: string[]; known: string[] };
    expect(parsed.visible).toEqual(['case_name', 'failure_reason']);
    expect(parsed.known).toEqual(PIPELINE_INSP_ALL_KEYS);
    const loaded = loadVisibleColumns();
    expect(loaded).toContain('case_name');
    expect(loaded).toContain('failure_reason');
  });

  it('applyVisibleColumnsChange：至少保留一列，过滤未知 key 并按列定义顺序归一', () => {
    expect(applyVisibleColumnsChange([])).toBeNull();
    expect(applyVisibleColumnsChange(['unknown'])).toBeNull();
    expect(applyVisibleColumnsChange(['case_name', 'unknown', 5])).toEqual(['case_name']);
    expect(applyVisibleColumnsChange(['actions', 'pipeline_name'])).toEqual(['pipeline_name', 'actions']);
  });

  it('nextSortState：同列交替 asc/desc，新列从 asc 开始，空 key 清空', () => {
    expect(nextSortState(null, null, 'case_name')).toEqual({ sortColumn: 'case_name', sortDirection: 'asc' });
    expect(nextSortState('case_name', 'asc', 'case_name')).toEqual({ sortColumn: 'case_name', sortDirection: 'desc' });
    expect(nextSortState('case_name', 'desc', 'case_name')).toEqual({ sortColumn: 'case_name', sortDirection: 'asc' });
    expect(nextSortState('case_name', 'desc', 'failure_count')).toEqual({ sortColumn: 'failure_count', sortDirection: 'asc' });
    expect(nextSortState('case_name', 'asc', '')).toEqual({ sortColumn: null, sortDirection: null });
  });

  it('详情跳转参数：用例名截取括号前缀、reason 回退 group_signature、缺 pipeline_id 报错', () => {
    const ok = buildDetailNavParams(ROWS[0]);
    expect(ok).toEqual({
      ok: true,
      params: {
        pipeline_id: 'p-1',
        case_filter: '用例 A',
        reason_filter: '自动化执行超时',
        from_failure: '1',
      },
    });
    const fallback = buildDetailNavParams({ pipeline_id: 'p-2', case_name: 'case_b  ', group_signature: 'sig-b' });
    expect(fallback.ok).toBe(true);
    expect(fallback.params).toEqual({
      pipeline_id: 'p-2',
      case_filter: 'case_b',
      reason_filter: 'sig-b',
      from_failure: '1',
    });
    expect(buildDetailNavParams({ case_name: 'x' })).toEqual({ ok: false, error: '该失败记录缺少流水线ID，无法跳转' });
    expect(buildDetailNavParams(null as never)).toEqual({ ok: false, error: '未找到对应的失败记录' });
  });
});

describe('pipelineInspectionModel · AI 分析视图', () => {
  it('进度视图：统计、百分比、耗时、步骤标签与状态图标、异常信息', () => {
    const now = Date.parse('2026-01-02T00:00:10Z');
    const view = buildAiProgressView({
      analyzed: 2,
      skipped: 1,
      failed: 1,
      total: 8,
      startedAt: '2026-01-02T00:00:00Z',
      currentGroups: [
        { step: 'crh_log', stepStatus: 'start', case_name: '用例A' },
        { step: 'llm', stepStatus: 'failed', signature: 'sig-b', extra: { error: '模型异常' } },
        { step: 'unknown_step', stepStatus: 'weird', case_name: '用例C' },
      ],
    }, now);
    expect(view.finished).toBe(4);
    expect(view.total).toBe(8);
    expect(view.percent).toBe(50);
    expect(view.elapsedSec).toBe(10);
    expect(view.analyzed).toBe(2);
    expect(view.skipped).toBe(1);
    expect(view.failed).toBe(1);
    expect(view.groups).toEqual([
      { stepLabel: '获取 CRH 日志', icon: '⏳', caseName: '用例A', error: '' },
      { stepLabel: 'LLM 分析根因', icon: '✗', caseName: 'sig-b', error: '模型异常' },
      { stepLabel: 'unknown_step', icon: '⏳', caseName: '用例C', error: '' },
    ]);
  });

  it('进度视图：空值兜底为 0 与准备中（无 groups），无 startedAt 时耗时为 0', () => {
    const view = buildAiProgressView({ total: 0 }, Date.now());
    expect(view).toMatchObject({ finished: 0, total: 0, percent: 0, elapsedSec: 0, analyzed: 0, skipped: 0, failed: 0, groups: [] });
    expect(buildAiProgressView(null)).toMatchObject({ finished: 0, total: 0, percent: 0, groups: [] });
  });

  it('AI 卡片视图：修复/分析状态、失败原因截断、commit 前 8 位与错误行显隐', () => {
    const view = buildAiCardView({
      case_name: '用例A',
      failure_count: 3,
      fix_status: 'fixed',
      analysis_status: 'failed',
      error_msg: '分析失败原因',
      failure_reason: '原因',
      suspected_root_cause: '根因',
      error_type: 'AssertionError',
      test_file: 'tests/test_a.py',
      last_step_line: 42,
      last_step_desc: '断言失败',
      test_method: 'test_a',
      fix_commit: 'abcdef1234567890',
      fix_commit_message: '修复问题',
      fix_author: '张三',
      fix_date: '2026-01-02T03:04:05Z',
      test_repo: 'repo',
      test_branch: 'main',
      analysis_time: '2026-01-03T03:04:05Z',
    });
    expect(view.caseName).toBe('用例A');
    expect(view.failureCountText).toBe('失败 3 次');
    expect(view.fixLabel).toBe('已修复');
    expect(view.fixCls).toBe('tag-auto');
    expect(view.analysisLabel).toBe('分析失败');
    expect(view.analysisCls).toBe('tag-bug');
    expect(view.errorMsg).toBe('分析失败原因');
    expect(view.errorLine).toBe('分析失败原因');
    expect(view.reasonText).toBe('原因');
    expect(view.reasonTitle).toBe('原因');
    expect(view.suspectedRootCause).toBe('根因');
    expect(view.errorType).toBe('AssertionError');
    expect(view.testFile).toBe('tests/test_a.py');
    expect(view.testFileLine).toBe('42');
    expect(view.testFileDesc).toBe('断言失败');
    expect(view.testMethod).toBe('test_a');
    expect(view.fixCommitShort).toBe('abcdef12');
    expect(view.fixCommitMessage).toBe('修复问题');
    expect(view.fixAuthor).toBe('张三');
    expect(view.testRepo).toBe('repo');
    expect(view.testBranch).toBe('main');
    expect(view.analysisTime).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it('AI 卡片视图：缺省状态与长原因截断 200', () => {
    const longReason = 'x'.repeat(250);
    const view = buildAiCardView({ failure_reason: longReason });
    expect(view.caseName).toBe('-');
    expect(view.failureCountText).toBe('失败 0 次');
    expect(view.fixLabel).toBe('未知');
    expect(view.fixCls).toBe('tag-warn');
    expect(view.analysisLabel).toBe('待分析');
    expect(view.analysisCls).toBe('tag-pending');
    expect(view.errorLine).toBe('');
    expect(view.reasonText).toBe(`${'x'.repeat(200)}...`);
    expect(view.reasonTitle).toBe(longReason);
    expect(view.analysisTime).toBe('-');
    expect(view.fixDate).toBe('-');
  });

  it('触发结果 toast：存在失败为 warn，否则 success，文案与旧脚本一致', () => {
    expect(buildTriggerToast({ analyzed: 2, skipped: 1, failed: 0, total: 5 })).toEqual({
      message: '分析完成: 新增 2，跳过 1，失败 0，共 5 组',
      type: 'success',
    });
    expect(buildTriggerToast({ analyzed: 0, skipped: 0, failed: 1, total: 0 }).type).toBe('warn');
  });

  it('errorMessage 优先取 Error.message，否则转为字符串', () => {
    expect(errorMessage(new Error('网络错误'))).toBe('网络错误');
    expect(errorMessage('HTTP 500')).toBe('HTTP 500');
    expect(errorMessage({ message: '服务异常' })).toBe('服务异常');
    expect(errorMessage({ message: '' })).toBe('[object Object]');
  });
});
