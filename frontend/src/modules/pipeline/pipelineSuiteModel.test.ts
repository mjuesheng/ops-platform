import { describe, expect, it } from 'vitest';
import {
  BATCH_ACTION_GROUPS,
  DEFAULT_EXECUTOR_LABEL,
  DEFAULT_EXECUTOR_LABEL_FILTER,
  DEFAULT_SUITE_COLUMNS,
  SUITE_BATCH_LIMIT,
  SUITE_COLUMNS_STORAGE_KEY,
  SUITE_COLUMN_DEFS,
  SUITE_PAGE_SIZE,
  asRecord,
  autoResolveTimeConflicts,
  batchEnvActionLabel,
  buildBatchEnvHtml,
  buildBatchTimedTaskPayloads,
  buildSuiteDetailHtml,
  buildTimedTaskBadgesHtml,
  crhPipelineUrl,
  crhTimedTaskToLocal,
  envVersionText,
  errorMessage,
  escapeHtml,
  expandSuiteFields,
  filterSuiteRows,
  formatDate,
  getPipelineEnvIps,
  getStatusClass,
  mergeSuiteDetail,
  mergeTimedTasksForDisplay,
  normalizeVisibleColumns,
  paginateSuiteRows,
  parseBatchEnvIps,
  parseEditOutcome,
  parseIpList,
  validateBatchTimedTasks,
  type SuiteRow,
} from './pipelineSuiteModel';
import type { TimedTaskEntry } from './sceneWorkspaceModel';

function row(overrides: Partial<SuiteRow> = {}): SuiteRow {
  return {
    id: 1,
    pipeline_id: 'qa-first',
    name: '流水线 A',
    version: '1.0',
    env_version: '192.0.2.10',
    ...overrides,
  };
}

function timedTask(overrides: Partial<TimedTaskEntry> = {}): TimedTaskEntry {
  return {
    repo_url: 'https://git.example.com/qa/framework.git',
    branch: 'master',
    trigger_time: '18:00:00',
    trigger_date: [0, 1, 2, 3, 4, 5, 6],
    variables: [{ name: 'ENV_VERSION', value: '192.0.2.10' }],
    tag: 'nightly',
    is_active: true,
    ...overrides,
  };
}

describe('pipelineSuiteModel 常量与列定义', () => {
  it('常量保持旧实现口径', () => {
    expect(SUITE_BATCH_LIMIT).toBe(200);
    expect(SUITE_PAGE_SIZE).toBe(20);
    expect(SUITE_COLUMNS_STORAGE_KEY).toBe('test-suite-columns');
    expect(DEFAULT_SUITE_COLUMNS).toEqual(['name', 'version', 'timed_tasks', 'env_version', 'actions']);
    expect(DEFAULT_EXECUTOR_LABEL_FILTER).toBe('稳定性');
    expect(DEFAULT_EXECUTOR_LABEL).toBe('稳定性-CI执行机');
  });

  it('列定义包含合同要求的五列且居中的列使用 align center', () => {
    const keys = SUITE_COLUMN_DEFS.map((def) => def.key);
    for (const key of ['name', 'version', 'timed_tasks', 'env_version', 'actions']) {
      expect(keys).toContain(key);
    }
    const centered = ['suite_type', 'status', 'is_active', 'concurrency', 'progress', 'issue_count'];
    for (const key of centered) {
      expect(SUITE_COLUMN_DEFS.find((def) => def.key === key)?.align).toBe('center');
    }
    expect(SUITE_COLUMN_DEFS.find((def) => def.key === 'name')?.align).toBe('left');
  });

  it('normalizeVisibleColumns 过滤未知列、按列定义排序，空值回退默认列', () => {
    expect(normalizeVisibleColumns(['actions', 'name', 'unknown', 42])).toEqual(['name', 'actions']);
    expect(normalizeVisibleColumns('not-array')).toEqual([...DEFAULT_SUITE_COLUMNS]);
    expect(normalizeVisibleColumns([])).toEqual([...DEFAULT_SUITE_COLUMNS]);
  });
});

describe('pipelineSuiteModel 基础工具', () => {
  it('asRecord 只接受普通对象，errorMessage 读取 Error.message', () => {
    expect(asRecord({ a: 1 })).toEqual({ a: 1 });
    expect(asRecord(null)).toEqual({});
    expect(asRecord([1, 2])).toEqual({});
    expect(asRecord('text')).toEqual({});
    expect(errorMessage(new Error('失败'))).toBe('失败');
    expect(errorMessage('失败')).toBe('失败');
  });

  it('escapeHtml 转义五类特殊字符', () => {
    expect(escapeHtml('<a href="x">&\'</a>')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
    expect(escapeHtml(null)).toBe('');
  });

  it('parseIpList 只保留合法 IP 段', () => {
    expect(parseIpList('192.0.2.10, 192.0.2.20 abc 10.0.0.1')).toEqual(['192.0.2.10', '192.0.2.20', '10.0.0.1']);
    expect(parseIpList('')).toEqual([]);
    expect(parseIpList(undefined)).toEqual([]);
  });

  it('getPipelineEnvIps 优先使用定时任务 ENV_VERSION，空时回退 env_version', () => {
    const withTask = row({
      env_version: '192.0.2.10',
      timed_tasks: [{ variables: [{ name: 'ENV_VERSION', value: '192.0.2.30, 192.0.2.31' }] }],
    });
    expect(getPipelineEnvIps(withTask)).toEqual(['192.0.2.30', '192.0.2.31']);
    expect(getPipelineEnvIps(row())).toEqual(['192.0.2.10']);
    expect(envVersionText(row({ env_version: '192.0.2.10, 无效' }))).toBe('192.0.2.10');
  });

  it('getStatusClass 映射旧状态样式类', () => {
    expect(getStatusClass('执行中')).toBe('running');
    expect(getStatusClass('使用中')).toBe('running');
    expect(getStatusClass('已完成')).toBe('success');
    expect(getStatusClass('待执行')).toBe('pending');
    expect(getStatusClass('失败')).toBe('failed');
    expect(getStatusClass('中断')).toBe('interrupted');
    expect(getStatusClass('空闲')).toBe('idle');
    expect(getStatusClass('异常')).toBe('error');
    expect(getStatusClass('离线')).toBe('maintenance');
    expect(getStatusClass('未知')).toBe('');
    expect(getStatusClass(undefined)).toBe('');
  });

  it('formatDate 空值显示 -，非法值原样返回', () => {
    expect(formatDate('')).toBe('-');
    expect(formatDate(null)).toBe('-');
    expect(formatDate('not-a-date')).toBe('not-a-date');
    const formatted = formatDate('2026-01-02T03:04:05');
    expect(formatted).not.toBe('-');
    expect(formatted).not.toBe('not-a-date');
  });
});

describe('pipelineSuiteModel 定时任务展示', () => {
  it('mergeTimedTasksForDisplay 合并同配置不同触发时间并按周/每天/原样展示', () => {
    const merged = mergeTimedTasksForDisplay([
      {
        repo_url: 'r1',
        branch: 'master',
        trigger_datetime_type: 'week',
        trigger_datetime: { trigger_date: [0, 1, 2, 3, 4, 5, 6], trigger_time: '18:00:00' },
        variables: [{ name: 'ENV_VERSION', value: '192.0.2.10' }],
      },
      {
        repo_url: 'r1',
        branch: 'master',
        trigger_datetime_type: 'week',
        trigger_datetime: { trigger_date: [0, 1, 2, 3, 4, 5, 6], trigger_time: '09:00:00' },
        variables: [{ name: 'ENV_VERSION', value: '192.0.2.10' }],
      },
      {
        repo_url: 'r2',
        branch: 'master',
        trigger_datetime_type: 'week',
        trigger_datetime: { trigger_date: [1, 3], trigger_time: '10:30:00' },
        variables: [],
      },
      {
        repo_url: 'r3',
        branch: 'master',
        trigger_datetime_type: 'day',
        trigger_datetime: { trigger_date: [], trigger_time: '07:00:00' },
        variables: [],
      },
      {
        repo_url: 'r4',
        branch: 'master',
        trigger_datetime_type: 'cron',
        trigger_datetime: { trigger_date: [0, 1, 2, 3, 4, 5, 6], trigger_time: '12:00:00' },
        variables: [],
      },
    ]);
    expect(merged).toHaveLength(4);
    expect(merged[0]).toMatchObject({
      text: '每天 09:00:00,18:00:00',
      envIp: '192.0.2.10',
      times: ['09:00:00', '18:00:00'],
      days: [0, 1, 2, 3, 4, 5, 6],
    });
    expect(merged[1].text).toBe('周一周三 10:30:00');
    expect(merged[2].text).toBe('每天 07:00:00');
    expect(merged[3].text).toBe('12:00:00');
    expect(mergeTimedTasksForDisplay(null)).toEqual([]);
  });

  it('buildTimedTaskBadgesHtml 空任务显示 -，否则生成含环境 IP 的徽标', () => {
    expect(buildTimedTaskBadgesHtml([])).toBe('<span style="color:var(--t2)">-</span>');
    const html = buildTimedTaskBadgesHtml([
      {
        repo_url: 'r1',
        branch: 'master',
        trigger_datetime_type: 'week',
        trigger_datetime: { trigger_date: [0, 1, 2, 3, 4, 5, 6], trigger_time: '18:00:00' },
        variables: [{ name: 'ENV_VERSION', value: '192.0.2.10' }],
      },
    ]);
    expect(html).toContain('每天 18:00:00');
    expect(html).toContain('192.0.2.10');
    expect(html).toContain('border-radius:12px');
  });
});

describe('pipelineSuiteModel 详情', () => {
  it('buildSuiteDetailHtml 输出旧字段并转义特殊字符', () => {
    const html = buildSuiteDetailHtml(
      row({
        pipeline_num: 'num-9',
        suite_type: 'stability',
        tester: '<张三>',
        status: '失败',
        progress: 50,
        issue_count: 3,
        path: 'a/b',
        feature: 'feat',
        timed_tasks: [],
      }),
    );
    expect(html).toContain('class="detail-grid"');
    expect(html).toContain('<label>流水线ID</label><span>qa-first</span>');
    expect(html).toContain('<label>流水线编号</label><span>num-9</span>');
    expect(html).toContain('<label>类型</label><span>稳定性</span>');
    expect(html).toContain('<label>路径</label>');
    expect(html).toContain('class="detail-item full"');
    expect(html).toContain('&lt;张三&gt;');
    expect(html).not.toContain('<张三>');
    expect(html).toContain('class="st failed"');
    expect(html).toContain('50%');
    expect(html).toContain('color:var(--r)');
    expect(html).toContain('<label>环境</label>');
    expect(html).toContain('class="env-tag"');
  });

  it('buildSuiteDetailHtml 问题数为 0 用绿色、禁用状态与空值兜底', () => {
    const html = buildSuiteDetailHtml(row({ issue_count: 0, is_active: false }));
    expect(html).toContain('color:var(--g)');
    expect(html).toContain('<label>启用</label><span>禁用</span>');
    expect(html).toContain('<label>描述</label><span>-</span>');
  });

  it('mergeSuiteDetail 只覆盖非空字段并保留缓存值', () => {
    const merged = mergeSuiteDetail(row({ tester: '原责任人', env_version: '192.0.2.10' }), {
      tester: '新责任人',
      env_version: '',
      pipeline_num: null,
      concurrency: 4,
    });
    expect(merged.tester).toBe('新责任人');
    expect(merged.env_version).toBe('192.0.2.10');
    expect(merged.pipeline_num).toBeUndefined();
    expect(merged.concurrency).toBe(4);
    expect(merged.name).toBe('流水线 A');
  });

  it('expandSuiteFields 生成内联明细字段', () => {
    const fields = expandSuiteFields(
      row({ tester: '李四', status: '已完成', progress: 100, config_cpu_type: 'arm', tlx_tag: 'T1' }),
    );
    const map = Object.fromEntries(fields.map((item) => [item.label, item.value]));
    expect(map['流水线ID']).toBe('qa-first');
    expect(map['责任人']).toBe('李四');
    expect(map['进度']).toBe('100%');
    expect(map['CPU类型']).toBe('arm');
    expect(map['TL级别']).toBe('T1');
    expect(map['环境']).toBe('192.0.2.10');
  });

  it('crhPipelineUrl 拼装外链参数，缺 pipeline_id 返回空串', () => {
    const url = crhPipelineUrl(row({ name: '流水线 A', feature: 'f1' }));
    expect(url).toContain(
      'https://crh.sangfor.com/#/ares/test-manage/assembly-line-manage/components/standardlinetab/detail',
    );
    expect(url).toContain('id=qa-first');
    expect(url).toContain('name=%E6%B5%81%E6%B0%B4%E7%BA%BF%20A');
    expect(url).toContain('tab=LineTable');
    expect(url).toContain('feature=f1');
    expect(url).toContain('pageTab=buildProcess');
    expect(crhPipelineUrl(row({ pipeline_id: '' }))).toBe('');
    expect(crhPipelineUrl(row())).not.toContain('feature=');
  });
});

describe('pipelineSuiteModel 筛选与分页', () => {
  const rows: SuiteRow[] = [
    row({ id: 1, pipeline_id: 'p1', name: '清单流水线 A', env_version: '192.0.2.10', status: '失败', tester: '张三' }),
    row({ id: 2, pipeline_id: 'p2', name: '清单流水线 B', env_version: '192.0.2.20', status: '已完成', tester: '李四' }),
  ];
  const baseFilters = { sceneId: '', status: '', keyword: '', envIp: '' };

  it('环境筛选按 env_version 的 IP 子串匹配且不区分大小写', () => {
    expect(filterSuiteRows(rows, { ...baseFilters, envIp: '192.0.2.20' }, []).map((r) => r.id)).toEqual([2]);
    expect(filterSuiteRows(rows, { ...baseFilters, envIp: '192.0.2' }, []).map((r) => r.id)).toEqual([1, 2]);
  });

  it('状态筛选与关键词筛选', () => {
    expect(filterSuiteRows(rows, { ...baseFilters, status: '失败' }, []).map((r) => r.id)).toEqual([1]);
    expect(filterSuiteRows(rows, { ...baseFilters, keyword: '李四' }, []).map((r) => r.id)).toEqual([2]);
    expect(filterSuiteRows(rows, { ...baseFilters, keyword: '清单' }, []).map((r) => r.id)).toEqual([1, 2]);
    expect(filterSuiteRows(rows, { ...baseFilters, keyword: '不存在' }, [])).toEqual([]);
  });

  it('场景筛选按场景 pipelines 的 pipeline_id 过滤，不存在或空场景返回空列表', () => {
    const scenes = [
      { id: 1, name: '验收测试场景', pipelines: [{ pipeline_id: 'p1' }] },
      { id: 2, name: '空场景', pipelines: [] },
    ];
    expect(filterSuiteRows(rows, { ...baseFilters, sceneId: '1' }, scenes).map((r) => r.id)).toEqual([1]);
    expect(filterSuiteRows(rows, { ...baseFilters, sceneId: '2' }, scenes)).toEqual([]);
    expect(filterSuiteRows(rows, { ...baseFilters, sceneId: '999' }, scenes)).toEqual([]);
  });

  it('paginateSuiteRows 计算总页数并将页码钳制在合法范围', () => {
    const big = Array.from({ length: 45 }, (_, i) => row({ id: i + 1, pipeline_id: `p-${i + 1}` }));
    const page1 = paginateSuiteRows(big, 1, 20);
    expect(page1).toMatchObject({ page: 1, totalPages: 3 });
    expect(page1.items).toHaveLength(20);
    expect(page1.items[0].id).toBe(1);
    const page3 = paginateSuiteRows(big, 99, 20);
    expect(page3.page).toBe(3);
    expect(page3.items).toHaveLength(5);
    expect(page3.items[0].id).toBe(41);
    const clamped = paginateSuiteRows(big, 0, 20);
    expect(clamped.page).toBe(1);
    expect(paginateSuiteRows([], 5, 20)).toMatchObject({ page: 1, totalPages: 1, items: [] });
  });
});

describe('pipelineSuiteModel 批量改环境', () => {
  it('batchEnvActionLabel 与 parseBatchEnvIps 保持旧口径', () => {
    expect(batchEnvActionLabel('add')).toBe('添加');
    expect(batchEnvActionLabel('remove')).toBe('移除');
    expect(batchEnvActionLabel('overwrite')).toBe('覆盖');
    expect(parseBatchEnvIps('192.0.2.10, 192.0.2.20\n10.0.0.1 abc 1.2')).toEqual([
      '192.0.2.10',
      '192.0.2.20',
      '10.0.0.1',
      '1.2',
    ]);
    expect(parseBatchEnvIps('')).toEqual([]);
  });

  it('buildBatchEnvHtml 无选中时禁用已选范围并提示先勾选', () => {
    const html = buildBatchEnvHtml({ selectedCount: 0, totalCount: 3 });
    expect(html).toContain('id="batch-env-action"');
    expect(html).toContain('id="batch-env-ips"');
    expect(html).toContain('name="batch-env-scope" value="selected" disabled');
    expect(html).toContain('name="batch-env-scope" value="all" checked');
    expect(html).toContain('先点「批量编辑」勾选流水线');
    expect(html).toContain('已勾选的流水线（0 条）');
    expect(html).toContain('当前列表全部流水线（3 条）');
    expect(html).toContain('data-batch-env-submit');
    expect(html).toContain('data-batch-env-cancel');
    expect(html).toContain('批量改环境');
    expect(html).toContain('<option value="add">');
    expect(html).toContain('<option value="remove">');
    expect(html).toContain('<option value="overwrite">');
  });

  it('buildBatchEnvHtml 有选中时默认勾选已选范围并显示条数', () => {
    const html = buildBatchEnvHtml({ selectedCount: 2, totalCount: 5 });
    expect(html).toContain('name="batch-env-scope" value="selected" checked');
    expect(html).toContain('name="batch-env-scope" value="all">');
    expect(html).not.toContain('先点「批量编辑」勾选流水线');
    expect(html).toContain('已勾选的流水线（2 条）');
    expect(html).toContain('当前列表全部流水线（5 条）');
  });
});

describe('pipelineSuiteModel 批量动作与定时任务', () => {
  it('BATCH_ACTION_GROUPS 分为基础信息/执行与调度/环境与路径三组', () => {
    expect(BATCH_ACTION_GROUPS.map((group) => group.title)).toEqual(['基础信息', '执行与调度', '环境与路径']);
    const keys = BATCH_ACTION_GROUPS.flatMap((group) => group.items.map((item) => item.key));
    expect(keys).toEqual([
      'tester',
      'ecloud',
      'epoch',
      'catalog',
      'active',
      'concurrency',
      'overtime',
      'executor',
      'timedTasks',
      'batchEnv',
      'deleteEnvTimed',
      'move',
    ]);
  });

  it('crhTimedTaskToLocal 映射 CRH 任务字段并保留 _crh_id', () => {
    const local = crhTimedTaskToLocal({
      id: 77,
      repo_url: 'r1',
      branch: '',
      tag: 't',
      is_active: false,
      trigger_datetime: { trigger_date: [1, 2], trigger_time: '08:00:00' },
      variables: [{ name: 'ENV_VERSION', value: '192.0.2.10' }, { name: null, value: 'x' }],
    });
    expect(local).toMatchObject({
      repo_url: 'r1',
      branch: 'master',
      trigger_time: '08:00:00',
      trigger_date: [1, 2],
      tag: 't',
      is_active: false,
      _crh_id: 77,
    });
    expect(local.variables).toEqual([
      { name: 'ENV_VERSION', value: '192.0.2.10' },
      { name: '', value: 'x' },
    ]);
    const fallback = crhTimedTaskToLocal({});
    expect(fallback.trigger_time).toBe('00:00:00');
    expect(fallback.trigger_date).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(fallback.is_active).toBe(true);
  });

  it('validateBatchTimedTasks 按旧提示顺序校验', () => {
    expect(validateBatchTimedTasks([timedTask({ trigger_time: '' })])).toBe('定时任务 #1: 触发时间不能为空');
    expect(validateBatchTimedTasks([timedTask({ trigger_time: '9:00' })])).toBe(
      '定时任务 #1: 触发时间 "9:00" 格式错误，应为 HH:MM:SS',
    );
    expect(validateBatchTimedTasks([timedTask({ trigger_time: '18:00:00, 9:99:00' })])).toBe(
      '定时任务 #1: 触发时间 "9:99:00" 格式错误，应为 HH:MM:SS',
    );
    expect(validateBatchTimedTasks([timedTask({ trigger_date: [] })])).toBe('定时任务 #1: 请至少选择一天');
    expect(validateBatchTimedTasks([timedTask()])).toBeNull();
  });

  it('buildBatchTimedTaskPayloads 拆分触发时间、过滤空变量名、单次触发保留 id 并解决秒冲突', () => {
    const payloads = buildBatchTimedTaskPayloads([
      timedTask({
        trigger_time: '18:00:00, 09:00:00, 18:00:00',
        trigger_date: [5, 0, 3],
        _crh_id: 12,
        variables: [
          { name: 'ENV_VERSION', value: '192.0.2.10' },
          { name: '', value: 'ignored' },
        ],
      }),
      timedTask({ trigger_time: '09:00:03', variables: [] }),
    ]);
    expect(payloads.map((p) => p.trigger_datetime.trigger_time)).toEqual(['09:00:00', '18:00:00', '09:00:01']);
    expect(payloads[0].trigger_datetime.trigger_date).toEqual([0, 3, 5]);
    expect(payloads[0].trigger_datetime_type).toBe('week');
    expect(payloads[0].variables).toEqual([{ name: 'ENV_VERSION', value: '192.0.2.10' }]);
    expect(payloads[0].id).toBeUndefined();
    expect(payloads[1].id).toBeUndefined();
    expect(payloads[1].branch).toBe('master');
  });

  it('单触发时间保留 _crh_id，autoResolveTimeConflicts 秒数溢出回绕到同分钟空闲秒', () => {
    const single = buildBatchTimedTaskPayloads([timedTask({ trigger_time: '10:00:00', _crh_id: 5 })]);
    expect(single[0].id).toBe(5);
    const resolved = autoResolveTimeConflicts([
      { trigger_datetime: { trigger_date: [0], trigger_time: '10:00:00' }, repo_url: 'r', branch: 'm', tag: '' },
      { trigger_datetime: { trigger_date: [0], trigger_time: '10:00:00' }, repo_url: 'r', branch: 'm', tag: '' },
    ].map((item) => ({
      branch: item.branch,
      tag: item.tag,
      repo_url: item.repo_url,
      is_active: true,
      trigger_datetime_type: 'week' as const,
      trigger_datetime: item.trigger_datetime,
      variables: [],
    })));
    expect(resolved.map((p) => p.trigger_datetime.trigger_time)).toEqual(['10:00:00', '10:00:01']);
    const clamped = autoResolveTimeConflicts(
      [0, 1, 2].map(() => ({
        branch: 'm',
        tag: '',
        repo_url: 'r',
        is_active: true,
        trigger_datetime_type: 'week' as const,
        trigger_datetime: { trigger_date: [0], trigger_time: '10:00:59' },
        variables: [],
      })),
    );
    expect(clamped.map((p) => p.trigger_datetime.trigger_time)).toEqual(['10:00:59', '10:00:00', '10:00:01']);
  });

  it('parseEditOutcome 解析 error/success/failed', () => {
    expect(parseEditOutcome({ error: '令牌失效' })).toEqual({
      error: '令牌失效',
      succ: 0,
      fail: 0,
      failed: [],
    });
    const outcome = parseEditOutcome({
      success: [{ id: 1 }, { id: 2 }],
      failed: [{ id: 3, error: '未找到' }],
    });
    expect(outcome.error).toBeUndefined();
    expect(outcome.succ).toBe(2);
    expect(outcome.fail).toBe(1);
    expect(outcome.failed).toEqual([{ id: 3, error: '未找到' }]);
  });
});
