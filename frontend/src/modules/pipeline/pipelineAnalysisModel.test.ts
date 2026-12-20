import { describe, expect, it } from 'vitest';
import {
  FAIL_PAGE_SIZE,
  batchCaseIds,
  batchResultToast,
  batchSelectedCountText,
  batchSummaryText,
  buildBatchPayload,
  buildClassifyForm,
  buildClassifyPayload,
  buildFailureListQuery,
  buildSimilarQuery,
  createBatchClassifyForm,
  detailText,
  detailValueList,
  envRowKey,
  errorMessage,
  failedReasonDetailTemplate,
  failureTypeTag,
  filterSimilarGroups,
  formatDateTime,
  formatNumber,
  groupDetailKey,
  groupSimilarDetail,
  handleResultTag,
  normalizeEnvRows,
  normalizeOverview,
  optionDetailKey,
  parseColumnFilters,
  parseCrhOptions,
  parseServerSort,
  parseSimilarGroups,
  parseTestResultDetail,
  processStatusTag,
  responseErrorText,
  similarCaseName,
  similarDetailTime,
  similarPipelinesText,
  similarReasonText,
  testResultBadge,
  truncateText,
  unclassifiedColor,
  apiErrorText,
  addBugId,
  removeBugId,
  setDetailText,
  toggleDetailValue,
  validateBatchForm,
  validateClassifyForm,
  type CrhOptions,
} from './pipelineAnalysisModel';

const CRH_PAYLOAD: Record<string, unknown> = {
  test_result_options: [
    { value: 'auto_successed', label: '自动化成功' },
    { value: 'auto_failed', label: '自动化失败' },
    { value: 'unexecuted', label: '未执行' },
    { value: 'running', label: '执行中' },
    { value: 'block', label: '阻塞' },
    { value: 'debug_successed', label: '调试成功' },
  ],
  handle_result_options: [
    { value: 'unhandle', label: '未处理' },
    { value: 'handling', label: '处理中' },
  ],
  fail_reason_options: [
    {
      value: 'product_bug',
      label: '产品bug',
      subType: 'tagInput',
      subKey: 'product_bug',
    },
    {
      value: 'lack_env',
      label: '缺少环境',
      subType: 'checkbox',
      subKey: 'lack_env',
      subGroups: [
        {
          label: '存储',
          options: [
            { value: 'FC_storage', label: 'FC存储' },
            { value: 'iscsi_storage', label: 'iscsi存储' },
          ],
        },
      ],
    },
    {
      value: 'env_malfunction',
      label: '环境故障',
      subType: 'groupedCheckbox',
      subGroups: [
        { label: '用例因素', key: 'case_errors', options: [{ value: 'environmental_residues', label: '环境残留' }] },
        { label: '硬件因素', key: 'hardware_errors', options: [{ value: 'SSD', label: 'SSD' }] },
      ],
    },
    {
      value: 'infrastructure',
      label: '基础设施',
      subType: 'checkbox',
      subKey: 'infrastructure',
      subOptions: [{ value: 'auto_frame', label: '自动化框架' }],
    },
  ],
  blocked_reason_options: [
    { value: 'product_bug', label: '产品bug', subType: 'tagInput', subKey: 'product_bug' },
    { value: 'other', label: '其他', subType: 'textInput' },
  ],
};

describe('pipelineAnalysisModel 格式化与标签映射', () => {
  it('truncateText 空值回退占位符并按长度截断', () => {
    expect(truncateText('', 50)).toBe('-');
    expect(truncateText(null, 50)).toBe('-');
    expect(truncateText('短原因', 50)).toBe('短原因');
    const long = 'x'.repeat(60);
    expect(truncateText(long, 50)).toBe(`${'x'.repeat(50)}...`);
  });

  it('formatDateTime 无效值回退占位符并输出本地时间', () => {
    expect(formatDateTime(null)).toBe('-');
    expect(formatDateTime('')).toBe('-');
    expect(formatDateTime('not-a-date')).toBe('-');
    expect(formatDateTime('2026-12-01T10:20:00')).toBe('2026-12-01 10:20');
  });

  it('formatNumber 使用千分位', () => {
    expect(formatNumber(12345)).toBe('12,345');
    expect(formatNumber(undefined)).toBe('0');
  });

  it('失败分类/处理结果/处理状态标签与旧映射一致', () => {
    expect(failureTypeTag('产品bug')).toEqual({ text: '产品bug', cls: 'tag-bug' });
    expect(failureTypeTag('缺少环境')).toEqual({ text: '缺少环境', cls: 'tag-env' });
    expect(failureTypeTag(undefined)).toEqual({ text: '待确认', cls: 'tag-pending' });
    expect(failureTypeTag('未知分类')).toEqual({ text: '未知分类', cls: 'tag-other' });

    expect(handleResultTag('unhandle')).toEqual({ text: '未处理', cls: 'tag-pending' });
    expect(handleResultTag('manual_passed')).toEqual({ text: '人工执行通过', cls: 'tag-auto' });
    expect(handleResultTag('waiting_bug_to_fixed')).toEqual({ text: '等待bug解决', cls: 'tag-bug' });
    expect(handleResultTag('未知状态')).toEqual({ text: '未知状态', cls: 'tag-pending' });

    expect(processStatusTag('处理中')).toEqual({ text: '处理中', cls: 'tag-other' });
    expect(processStatusTag('')).toEqual({ text: '待确认', cls: 'tag-pending' });
  });

  it('测试结果徽标映射与未知值回退', () => {
    expect(testResultBadge('auto_failed')).toEqual({ label: '自动化失败', cls: 'fail-status-fail' });
    expect(testResultBadge('block')).toEqual({ label: '阻塞', cls: 'fail-status-warning' });
    expect(testResultBadge('custom')).toEqual({ label: 'custom', cls: 'fail-status-pending' });
    expect(testResultBadge(undefined)).toEqual({ label: '-', cls: 'fail-status-pending' });
  });

  it('错误信息提取：error/message/msg 与异常对象', () => {
    expect(responseErrorText({ error: '接口报错' })).toBe('接口报错');
    expect(responseErrorText({ success: true })).toBe('');
    expect(apiErrorText({ success: false })).toBe('操作失败');
    expect(apiErrorText({ success: false, message: '校验失败' })).toBe('校验失败');
    expect(apiErrorText({ success: true })).toBe('');
    expect(errorMessage(new Error('网络异常'))).toBe('网络异常');
    expect(errorMessage('直接字符串')).toBe('直接字符串');
  });
});

describe('pipelineAnalysisModel 失败总览', () => {
  it('normalizeOverview 缺失字段回退默认值', () => {
    expect(normalizeOverview({})).toEqual({
      total: 0,
      issue_linked_count: 0,
      unclassified_count: 0,
      unclassified_pct: 0,
      top_pipeline: { name: '-', count: 0 },
      top_failure_type: { name: '-', count: 0 },
    });
    expect(normalizeOverview({ total: 5, top_pipeline: { name: '', count: 2 } })).toMatchObject({
      total: 5,
      top_pipeline: { name: '-', count: 2 },
    });
    expect(
      normalizeOverview({
        total: 9,
        unclassified_count: 3,
        unclassified_pct: 33,
        issue_linked_count: 1,
        top_pipeline: { name: '清单流水线 A', count: 4 },
        top_failure_type: { name: '产品bug', count: 2 },
      }),
    ).toEqual({
      total: 9,
      unclassified_count: 3,
      unclassified_pct: 33,
      issue_linked_count: 1,
      top_pipeline: { name: '清单流水线 A', count: 4 },
      top_failure_type: { name: '产品bug', count: 2 },
    });
  });

  it('待分类占比颜色阈值：>30 红、>10 黄、其余绿', () => {
    expect(unclassifiedColor(31)).toBe('var(--r)');
    expect(unclassifiedColor(30)).toBe('var(--y)');
    expect(unclassifiedColor(11)).toBe('var(--y)');
    expect(unclassifiedColor(10)).toBe('var(--g)');
  });
});

describe('pipelineAnalysisModel 失败列表查询与排序', () => {
  it('buildFailureListQuery 组装与旧 onPageChange 一致的参数', () => {
    expect(
      buildFailureListQuery({
        page: 1,
        limit: FAIL_PAGE_SIZE,
        dateRange: 'all',
        groupSimilar: true,
        sceneId: '',
        search: '',
        sortColumn: 'failure_count',
        sortDirection: 'desc',
        filters: {},
      }),
    ).toEqual({
      page: 1,
      limit: 50,
      sort: 'failure_count_desc',
      group_similar: '1',
      date_range: 'all',
    });
  });

  it('buildFailureListQuery 包含搜索、场景、日期与列筛选', () => {
    expect(
      buildFailureListQuery({
        page: 2,
        limit: 50,
        dateRange: 'yesterday',
        groupSimilar: false,
        sceneId: '7',
        search: '  QA 连接超时 ',
        sortColumn: 'case_name',
        sortDirection: 'asc',
        filters: { test_result: ['auto_failed', 'block'], failure_type: [] },
      }),
    ).toEqual({
      page: 2,
      limit: 50,
      failure_reason: 'QA 连接超时',
      sort: 'case_name_asc',
      test_result: 'auto_failed,block',
      scene_id: '7',
      group_similar: '0',
      date_range: 'yesterday',
    });
  });

  it('parseColumnFilters 兼容数组与字符串', () => {
    expect(parseColumnFilters({ test_result: ['auto_failed', 'block'], failure_type: '缺少环境', empty: [], nothing: null })).toEqual({
      test_result: ['auto_failed', 'block'],
      failure_type: ['缺少环境'],
    });
    expect(parseColumnFilters(null)).toEqual({});
  });

  it('parseServerSort 解析 naive-ui 排序状态并在清空时回退', () => {
    expect(parseServerSort({ columnKey: 'failure_count', order: 'ascend' }, 'failure_count')).toEqual({
      column: 'failure_count',
      direction: 'asc',
    });
    expect(parseServerSort([{ columnKey: 'case_name', order: 'descend' }], 'failure_count')).toEqual({
      column: 'case_name',
      direction: 'desc',
    });
    expect(parseServerSort(null, 'failure_count')).toEqual({ column: 'failure_count', direction: 'desc' });
    expect(parseServerSort({ columnKey: 'case_name', order: false }, 'failure_count')).toEqual({
      column: 'failure_count',
      direction: 'desc',
    });
  });

  it('行 key 与批量选中统计文本', () => {
    expect(batchSelectedCountText([{ id: 1, failure_reason: 'A' }, { id: 2, failure_reason: 'A' }, { id: 3, failure_reason: 'B' }])).toBe(
      '已选 3（2 种失败原因）',
    );
    expect(batchSelectedCountText([])).toBe('已选 0（0 种失败原因）');
  });
});

describe('pipelineAnalysisModel 相似原因', () => {
  it('buildSimilarQuery 与旧 grouped-by-reason 参数一致，场景筛选时传 pipeline_id 空串', () => {
    expect(buildSimilarQuery({ dateRange: 'yesterday', sceneId: '' })).toEqual({
      group_similar: '1',
      min_count: '1',
      limit: '200',
      date_range: 'yesterday',
    });
    expect(buildSimilarQuery({ dateRange: 'all', sceneId: '9' })).toEqual({
      group_similar: '1',
      min_count: '1',
      limit: '200',
      date_range: 'all',
      pipeline_id: '',
    });
  });

  it('parseSimilarGroups 过滤缺少 group_signature 的脏记录', () => {
    const groups = parseSimilarGroups([
      {
        failure_reason: 'QA 连接超时',
        group_signature: 'qa-timeout',
        fail_count: 3,
        pipeline_count: 1,
        unhandled_count: 2,
        pipeline_names: ['清单流水线 A'],
        member_reasons: ['QA 连接超时', 'QA 连接超时2'],
      },
      { failure_reason: '无签名' },
      null,
    ]);
    expect(groups).toEqual([
      {
        failure_reason: 'QA 连接超时',
        group_signature: 'qa-timeout',
        fail_count: 3,
        pipeline_count: 1,
        unhandled_count: 2,
        pipeline_names: ['清单流水线 A'],
        member_reasons: ['QA 连接超时', 'QA 连接超时2'],
      },
    ]);
    expect(parseSimilarGroups(undefined)).toEqual([]);
  });

  it('filterSimilarGroups 按关键字不区分大小写过滤', () => {
    const groups = parseSimilarGroups([
      { failure_reason: 'QA 连接超时', group_signature: 'a' },
      { failure_reason: '环境版本不匹配', group_signature: 'b' },
    ]);
    expect(filterSimilarGroups(groups, '连接').map((g) => g.group_signature)).toEqual(['a']);
    expect(filterSimilarGroups(groups, '  ').length).toBe(2);
    expect(filterSimilarGroups(groups, '不存在')).toEqual([]);
  });

  it('similarReasonText 截断 200 字、similarPipelinesText 超过 3 条追加等N条', () => {
    const group = parseSimilarGroups([
      {
        failure_reason: 'r'.repeat(220),
        group_signature: 's',
        pipeline_names: ['A', 'B', 'C', 'D'],
      },
    ])[0];
    expect(similarReasonText(group)).toBe('r'.repeat(200));
    expect(similarPipelinesText(group)).toBe('A、B、C 等4条');
    const small = parseSimilarGroups([{ failure_reason: 'x', group_signature: 's2', pipeline_names: ['A'] }])[0];
    expect(similarPipelinesText(small)).toBe('A');
  });

  it('groupSimilarDetail 按流水线分组并按用例数降序', () => {
    const rows = [
      { id: 1, pipeline_name: '小流水线' },
      { id: 2, pipeline_name: '大流水线' },
      { id: 3, pipeline_name: '大流水线' },
      { id: 4 },
    ];
    expect(groupSimilarDetail(rows)).toEqual([
      { pipelineName: '大流水线', items: [rows[1], rows[2]] },
      { pipelineName: '小流水线', items: [rows[0]] },
      { pipelineName: '(无流水线)', items: [rows[3]] },
    ]);
  });

  it('similarCaseName 去掉用例括号后缀、similarDetailTime 无效返回空串', () => {
    expect(similarCaseName({ case_name: '验收用例 (node1)' })).toBe('验收用例');
    expect(similarCaseName({ real_case_name: '真实名称 (node2)' })).toBe('真实名称');
    expect(similarCaseName({})).toBe('');
    expect(similarDetailTime(null)).toBe('');
    expect(similarDetailTime('bad')).toBe('');
    expect(similarDetailTime('2026-12-01T10:20:00')).toMatch(/2026/);
  });
});

describe('pipelineAnalysisModel 分类与批量分类', () => {
  it('parseCrhOptions 解析四类选项与子选项结构', () => {
    const options = parseCrhOptions(CRH_PAYLOAD);
    expect(options.testResultOptions.map((o) => o.value)).toEqual([
      'auto_successed',
      'auto_failed',
      'unexecuted',
      'running',
      'block',
      'debug_successed',
    ]);
    expect(options.handleResultOptions).toEqual([
      { value: 'unhandle', label: '未处理' },
      { value: 'handling', label: '处理中' },
    ]);
    const lackEnv = options.failReasonOptions.find((o) => o.value === 'lack_env');
    expect(lackEnv?.subType).toBe('checkbox');
    expect(lackEnv?.subGroups?.[0].label).toBe('存储');
    expect(lackEnv?.subGroups?.[0].options.map((o) => o.value)).toEqual(['FC_storage', 'iscsi_storage']);
    const envMalfunction = options.failReasonOptions.find((o) => o.value === 'env_malfunction');
    expect(envMalfunction?.subGroups?.map((g) => g.key)).toEqual(['case_errors', 'hardware_errors']);
    expect(options.blockedReasonOptions[1]).toEqual({ value: 'other', label: '其他', subType: 'textInput' });
    expect(parseCrhOptions(null)).toEqual({
      testResultOptions: [],
      handleResultOptions: [],
      failReasonOptions: [],
      blockedReasonOptions: [],
    });
  });

  it('分组/顶层明细键对缺失 key 回退父选项（修正旧 lack_env 写入 undefined）', () => {
    const options: CrhOptions = parseCrhOptions(CRH_PAYLOAD);
    const lackEnv = options.failReasonOptions.find((o) => o.value === 'lack_env');
    const group = lackEnv?.subGroups?.[0];
    expect(group).toBeDefined();
    if (!group || !lackEnv) return;
    expect(groupDetailKey(group, optionDetailKey(lackEnv))).toBe('lack_env');
    const envMalfunction = options.failReasonOptions.find((o) => o.value === 'env_malfunction');
    expect(groupDetailKey(envMalfunction?.subGroups?.[0] ?? { label: '', options: [] }, 'env_malfunction')).toBe('case_errors');
    const other = options.blockedReasonOptions.find((o) => o.value === 'other');
    expect(other ? optionDetailKey(other) : '').toBe('other');
  });

  it('parseTestResultDetail 支持字符串 JSON 与对象', () => {
    expect(parseTestResultDetail('{"failed_reason":"lack_env","failed_reason_detail":{"lack_env":["FC_storage"]}}')).toEqual({
      failed_reason: 'lack_env',
      failed_reason_detail: { lack_env: ['FC_storage'] },
      blocked_reason: '',
      blocked_reason_detail: '',
    });
    expect(parseTestResultDetail('坏 JSON')).toEqual({
      failed_reason: '',
      failed_reason_detail: {},
      blocked_reason: '',
      blocked_reason_detail: '',
    });
    expect(parseTestResultDetail({ blocked_reason: 'other', blocked_reason_detail: { other: '说明' } })).toMatchObject({
      blocked_reason: 'other',
      blocked_reason_detail: { other: '说明' },
    });
  });

  it('buildClassifyForm：无行时用默认值，有 test_result_detail 时优先，否则按 failure_type 映射', () => {
    expect(buildClassifyForm('31', null, '产品bug')).toEqual({
      id: '31',
      test_result: 'auto_failed',
      failed_reason: '',
      failed_reason_detail: {},
      blocked_reason: '',
      blocked_reason_detail: '',
      handle_result: 'unhandle',
      result_desc: '',
    });
    const fromType = buildClassifyForm('31', { id: 31, failure_type: '缺少环境', result_desc: '旧备注' }, '缺少环境');
    expect(fromType.failed_reason).toBe('lack_env');
    expect(fromType.result_desc).toBe('旧备注');
    const fromDetail = buildClassifyForm(
      '31',
      {
        id: 31,
        test_result_detail: JSON.stringify({
          failed_reason: 'product_bug',
          failed_reason_detail: { product_bug: ['BUG-9'] },
        }),
        handle_result: 'handling',
      },
      '缺少环境',
    );
    expect(fromDetail.failed_reason).toBe('product_bug');
    expect(fromDetail.failed_reason_detail).toEqual({ product_bug: ['BUG-9'] });
    expect(fromDetail.handle_result).toBe('handling');
  });

  it('validateClassifyForm 按旧校验顺序返回错误文案', () => {
    const base = buildClassifyForm('', null, '');
    expect(validateClassifyForm(base)).toBe('缺少记录ID');
    const withId = buildClassifyForm('31', null, '');
    expect(validateClassifyForm(withId)).toBe('请选择失败原因');
    const withReason = { ...withId, failed_reason: 'product_bug' };
    expect(validateClassifyForm(withReason)).toBe('请选择处理结果');
    const withHandle = { ...withReason, handle_result: 'handling' };
    expect(validateClassifyForm(withHandle)).toBe('');
    const block = { ...withId, test_result: 'block', handle_result: 'handling' };
    expect(validateClassifyForm(block)).toBe('请选择阻塞原因');
    expect(validateClassifyForm({ ...block, blocked_reason: 'other' })).toBe('');
  });

  it('buildClassifyPayload 映射 failure_type/process_status 并组装 test_result_detail', () => {
    const payload = buildClassifyPayload({
      id: '31',
      test_result: 'auto_failed',
      failed_reason: 'lack_env',
      failed_reason_detail: { lack_env: ['FC_storage'] },
      blocked_reason: '',
      blocked_reason_detail: '',
      handle_result: 'handling',
      result_desc: '已定位',
    });
    expect(payload).toEqual({
      failure_type: '缺少环境',
      process_status: '处理中',
      test_result: 'auto_failed',
      test_result_detail: {
        failed_reason: 'lack_env',
        failed_reason_detail: { lack_env: ['FC_storage'] },
        blocked_reason: '',
        blocked_reason_detail: '',
      },
      handle_result: 'handling',
      result_desc: '已定位',
    });
    expect(
      buildClassifyPayload({
        id: '32',
        test_result: 'block',
        failed_reason: '',
        failed_reason_detail: {},
        blocked_reason: 'other',
        blocked_reason_detail: { other: '说明' },
        handle_result: 'unhandle',
        result_desc: '',
      }),
    ).toMatchObject({
      failure_type: '待确认',
      process_status: '待确认',
      test_result: 'block',
      test_result_detail: {
        failed_reason: '',
        failed_reason_detail: {},
        blocked_reason: 'other',
        blocked_reason_detail: { other: '说明' },
      },
    });
  });

  it('明细读写工具函数：模板、勾选、文本、BugID 增删去重', () => {
    expect(failedReasonDetailTemplate()).toEqual({
      product_bug: [],
      lack_env: [],
      infrastructure: [],
      product_changes: [],
      automation_issues: [],
      case_errors: [],
      hardware_errors: [],
      other: [],
    });
    let detail: Record<string, unknown> = {};
    detail = toggleDetailValue(detail, 'product_changes', 'demand_change', true);
    detail = toggleDetailValue(detail, 'product_changes', 'demand_change', true);
    expect(detailValueList(detail, 'product_changes')).toEqual(['demand_change']);
    detail = toggleDetailValue(detail, 'product_changes', 'demand_change', false);
    expect(detailValueList(detail, 'product_changes')).toEqual([]);
    detail = setDetailText(detail, 'lack_tool', '填写说明');
    expect(detailText(detail, 'lack_tool')).toBe('填写说明');
    detail = addBugId(detail, '  BUG-1  ');
    detail = addBugId(detail, 'BUG-1');
    detail = addBugId(detail, '   ');
    expect(detailValueList(detail, 'product_bug')).toEqual(['BUG-1']);
    detail = removeBugId(detail, 'BUG-1');
    expect(detailValueList(detail, 'product_bug')).toEqual([]);
  });

  it('批量分类：表单默认、校验顺序、载荷与提示文案', () => {
    const form = createBatchClassifyForm();
    expect(form).toEqual({
      test_result: 'auto_failed',
      failed_reason: '',
      failed_reason_detail: {},
      blocked_reason: '',
      blocked_reason_detail: '',
      handle_result: 'unhandle',
      result_desc: '',
    });
    const rows = [{ id: 31, failure_reason: 'QA 连接超时' }];
    expect(validateBatchForm(form, [])).toBe('请先勾选要批量分类的失败用例');
    expect(validateBatchForm({ ...form, test_result: '' }, rows)).toBe('请选择测试结果');
    expect(validateBatchForm(form, rows)).toBe('请选择失败分类');
    expect(validateBatchForm({ ...form, failed_reason: 'lack_env' }, rows)).toBe('请选择处理结果');
    expect(validateBatchForm({ ...form, test_result: 'block', handle_result: 'handling' }, rows)).toBe('请选择阻塞原因');
    expect(validateBatchForm({ ...form, failed_reason: 'lack_env', handle_result: 'handling' }, [{ failure_reason: 'x' }])).toBe(
      '选中行无有效 case id',
    );
    const done = { ...form, failed_reason: 'lack_env', handle_result: 'handling', result_desc: '批量备注' };
    expect(validateBatchForm(done, rows)).toBe('');
    expect(buildBatchPayload(done, rows)).toEqual({
      case_ids: [31],
      test_result: 'auto_failed',
      test_result_detail: {
        failed_reason: 'lack_env',
        failed_reason_detail: {},
        blocked_reason: '',
        blocked_reason_detail: '',
      },
      handle_result: 'handling',
      result_desc: '批量备注',
    });
    expect(batchCaseIds([{ id: 1 }, { id: '' }, { id: undefined }, { id: 2 }])).toEqual([1, 2]);
    expect(batchSummaryText([{ id: 1, failure_reason: 'A' }, { id: 2, failure_reason: 'A' }])).toEqual({
      count: 2,
      reasonCount: 1,
    });
    expect(batchResultToast(3, 5)).toBe('批量分类完成，更新 3 条（精确匹配勾选的 5 条）');
  });
});

describe('pipelineAnalysisModel 执行统计', () => {
  it('normalizeEnvRows 规范化行字段并生成稳定 key', () => {
    const rows = normalizeEnvRows([
      {
        case_name: '验收统计用例',
        pipeline_name: '清单流水线 A',
        env_list: '192.0.2.10, 192.0.2.20',
        total_runs: 9,
        pass_count: '7',
        has_success: 1,
      },
      null,
      { case_name: 123 },
    ]);
    expect(rows).toEqual([
      {
        key: 'env-0',
        case_name: '验收统计用例',
        pipeline_name: '清单流水线 A',
        env_list: '192.0.2.10, 192.0.2.20',
        has_success: 1,
        total_runs: 9,
        pass_count: 7,
      },
      {
        key: 'env-2',
        case_name: '',
        pipeline_name: '',
        env_list: '',
        has_success: 0,
        total_runs: 0,
        pass_count: 0,
      },
    ]);
    expect(envRowKey(rows[0])).toBe('env-0');
  });
});
