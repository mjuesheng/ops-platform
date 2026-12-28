import { describe, expect, it } from 'vitest';
import {
  buildInspectionInfoView,
  buildLogDetailFieldViews,
  buildLogIssueDraft,
  buildMatchPayload,
  buildSimilarLogViews,
  columnFilterOptions,
  compareLogValues,
  diagnosisResultText,
  diagnosisScriptText,
  filterLogRows,
  formatDateTime,
  isValidLogType,
  loadVisibleColumns,
  logTypeBadge,
  logTypeLabel,
  matchColumnFilter,
  saveVisibleColumns,
  searchLogRows,
  severityBadge,
  sortLogRows,
  statusBadge,
  LOG_COLUMNS_BY_TYPE,
  LOG_DEFAULT_VISIBLE_BY_TYPE,
  LOG_STORAGE_KEY_BY_TYPE,
} from './logDetailModel';
import type { InspectionLogRow, OpsLogDetail } from '../../api/ops';

function memStorage(seed: Record<string, string> = {}) {
  const store = { ...seed };
  return {
    store,
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
  };
}

describe('logDetailModel · 类型与徽标', () => {
  it('日志类型校验与中文名', () => {
    expect(isValidLogType('hci_ulog')).toBe(true);
    expect(isValidLogType('scp_alert')).toBe(true);
    expect(isValidLogType('other')).toBe(false);
    expect(isValidLogType(null)).toBe(false);
    expect(logTypeLabel('hci_ulog')).toBe('HCI操作');
    expect(logTypeLabel('scp_alert')).toBe('SCP告警');
    expect(logTypeLabel('weird')).toBe('weird');
  });

  it('状态徽标覆盖 0/1/2/3 与中文状态', () => {
    expect(statusBadge(0)).toEqual({ text: '正常', cls: 'tag tag-auto' });
    expect(statusBadge('成功')).toEqual({ text: '正常', cls: 'tag tag-auto' });
    expect(statusBadge(1)).toEqual({ text: '失败', cls: 'tag tag-bug' });
    expect(statusBadge('失败')).toEqual({ text: '失败', cls: 'tag tag-bug' });
    expect(statusBadge(2)).toEqual({ text: '超时', cls: 'tag tag-pending' });
    expect(statusBadge(3)).toEqual({ text: '跳过', cls: 'tag tag-muted' });
    expect(statusBadge('告警')).toEqual({ text: '告警', cls: 'tag tag-pending' });
    expect(statusBadge('乱写')).toEqual({ text: '乱写', cls: 'tag tag-muted' });
    expect(statusBadge(null)).toEqual({ text: '-', cls: 'tag tag-muted' });
  });

  it('告警级别徽标与 tab 类型徽标', () => {
    expect(severityBadge('紧急')).toEqual({ text: '紧急', cls: 'tag tag-bug' });
    expect(severityBadge('major')).toEqual({ text: 'major', cls: 'tag tag-pending' });
    expect(severityBadge('次要')).toEqual({ text: '次要', cls: 'tag tag-other' });
    expect(severityBadge('warning')).toEqual({ text: 'warning', cls: 'tag tag-muted' });
    expect(severityBadge('其他')).toEqual({ text: '其他', cls: 'tag tag-muted' });
    expect(logTypeBadge('hci_ulog').cls).toBe('tag tag-other');
    expect(logTypeBadge('hci_alert').cls).toBe('tag tag-pending');
    expect(logTypeBadge('scp_ulog').cls).toBe('tag tag-env');
    expect(logTypeBadge('scp_alert').cls).toBe('tag tag-bug');
  });

  it('时间格式化兼容空格分隔与非法值', () => {
    expect(formatDateTime('2026-01-02 03:04:05')).toBe('2026-01-02 03:04:05');
    expect(formatDateTime('2026-01-02T03:04:05')).toBe('2026-01-02 03:04:05');
    expect(formatDateTime('')).toBe('-');
    expect(formatDateTime(null, '无')).toBe('无');
    expect(formatDateTime('not-a-date')).toBe('not-a-date');
  });
});

describe('logDetailModel · 列可见性', () => {
  it('四种类型都有列定义、默认可见列和存储键', () => {
    expect(LOG_COLUMNS_BY_TYPE.hci_ulog.map((c) => c.key)).toContain('errcode_tracing');
    expect(LOG_DEFAULT_VISIBLE_BY_TYPE.hci_ulog).toContain('description');
    expect(LOG_DEFAULT_VISIBLE_BY_TYPE.hci_alert).not.toContain('description');
    expect(LOG_DEFAULT_VISIBLE_BY_TYPE.scp_ulog).not.toContain('description');
    expect(LOG_DEFAULT_VISIBLE_BY_TYPE.scp_alert).not.toContain('description');
    expect(LOG_STORAGE_KEY_BY_TYPE.scp_alert).toBe('log-detail-visible-columns-scp-alert');
  });

  it('无存储时返回默认可见列', () => {
    const storage = memStorage();
    expect(loadVisibleColumns('hci_alert', storage)).toEqual(LOG_DEFAULT_VISIBLE_BY_TYPE.hci_alert);
  });

  it('v2 格式：过滤已删除列，unknown 新列自动追加', () => {
    const storage = memStorage({
      [LOG_STORAGE_KEY_BY_TYPE.hci_alert]: JSON.stringify({
        visible: ['datetime', 'deleted_col'],
        known: ['datetime', 'hostname'],
      }),
    });
    const visible = loadVisibleColumns('hci_alert', storage);
    expect(visible).not.toContain('deleted_col');
    expect(visible).toContain('datetime');
    expect(visible).toContain('target');
    expect(visible).toContain('status');
  });

  it('旧数组格式：用默认列补齐缺失项并剔除未知列', () => {
    const storage = memStorage({
      [LOG_STORAGE_KEY_BY_TYPE.scp_ulog]: JSON.stringify(['datetime', 'state', 'nope']),
    });
    const visible = loadVisibleColumns('scp_ulog', storage);
    expect(visible).not.toContain('nope');
    expect(visible).toContain('datetime');
    expect(visible).toContain('state');
    expect(visible).toContain('action');
  });

  it('非法 JSON 回退默认，保存写入 v2 格式', () => {
    const storage = memStorage({ [LOG_STORAGE_KEY_BY_TYPE.hci_ulog]: 'not-json' });
    expect(loadVisibleColumns('hci_ulog', storage)).toEqual(LOG_DEFAULT_VISIBLE_BY_TYPE.hci_ulog);
    saveVisibleColumns('hci_ulog', ['type'], storage);
    expect(JSON.parse(storage.store[LOG_STORAGE_KEY_BY_TYPE.hci_ulog])).toEqual({
      visible: ['type'],
      known: LOG_COLUMNS_BY_TYPE.hci_ulog.map((c) => c.key),
    });
  });
});

describe('logDetailModel · 筛选、排序、搜索', () => {
  const rows: InspectionLogRow[] = [
    { id: 1, log_type: 'hci_ulog', type: '登录', target: 'node-1', errcode_tracing: 'E100', description: 'create vm' },
    { id: 2, log_type: 'hci_ulog', type: '创建', target: 'node-2', errcode_tracing: '', description: 'CREATE disk' },
    { id: 3, log_type: 'hci_ulog', type: '登录', target: 'node-1', errcode_tracing: 'E200', description: '' },
  ];

  it('错误码筛选项：无错误码排第一', () => {
    expect(columnFilterOptions('hci_ulog', 'errcode_tracing', rows as unknown as Record<string, unknown>[])).toEqual([
      '(无错误码)',
      'E100',
      'E200',
    ]);
  });

  it('普通列筛选项去重排序并忽略空值', () => {
    expect(columnFilterOptions('hci_ulog', 'type', rows as unknown as Record<string, unknown>[])).toEqual([
      '创建',
      '登录',
    ]);
    expect(columnFilterOptions('hci_ulog', 'missing', rows as unknown as Record<string, unknown>[])).toEqual([]);
  });

  it('多列筛选以 AND 组合；(无错误码) 命中空错误码', () => {
    expect(filterLogRows('hci_ulog', rows, { type: ['登录'] }).map((r) => r.id)).toEqual([1, 3]);
    expect(filterLogRows('hci_ulog', rows, { type: ['登录'], errcode_tracing: ['E200'] }).map((r) => r.id)).toEqual([3]);
    expect(filterLogRows('hci_ulog', rows, { errcode_tracing: ['(无错误码)'] }).map((r) => r.id)).toEqual([2]);
    expect(matchColumnFilter('hci_ulog', 'type', { type: '登录' }, ['创建'])).toBe(false);
    expect(filterLogRows('hci_ulog', rows, {})).toBe(rows);
  });

  it('排序：数字相减、字符串 zh-CN numeric、未指定返回原数组', () => {
    expect(compareLogValues(2, 10)).toBe(-8);
    expect(compareLogValues('a10', 'a2')).toBeGreaterThan(0);
    const byId = [
      { id: 3, log_type: 'hci_ulog', errcode_tracing: 10 },
      { id: 1, log_type: 'hci_ulog', errcode_tracing: 2 },
    ] as InspectionLogRow[];
    expect(sortLogRows(byId, 'errcode_tracing', 'asc').map((r) => r.errcode_tracing)).toEqual([2, 10]);
    expect(sortLogRows(byId, 'errcode_tracing', 'desc').map((r) => r.errcode_tracing)).toEqual([10, 2]);
    expect(sortLogRows(rows, null, 'asc')).toBe(rows);
    expect(sortLogRows(rows, 'type', null)).toBe(rows);
  });

  it('全局搜索按当前类型所有列、不区分大小写', () => {
    expect(searchLogRows('hci_ulog', rows, 'DISK').map((r) => r.id)).toEqual([2]);
    expect(searchLogRows('hci_ulog', rows, 'E100').map((r) => r.id)).toEqual([1]);
    expect(searchLogRows('hci_ulog', rows, '   ')).toBe(rows);
    // 非当前类型列不参与搜索（errcode_tracing 只在 hci_ulog 列中）
    expect(searchLogRows('hci_alert', rows, 'E100')).toEqual([]);
  });
});

describe('logDetailModel · 视图与 Issue 草稿', () => {
  it('巡检概览视图模型', () => {
    const vm = buildInspectionInfoView({
      id: 7,
      env_ip: '10.0.0.1',
      port: '8443',
      fail_ulog: 2,
      total_alert: 3,
      timeout_ulog: 1,
      env_type: 'HCI',
      create_time: '2026-01-02T03:04:05Z',
      report: '报告内容',
    });
    expect(vm).toMatchObject({
      id: '7',
      envText: '10.0.0.1:8443',
      failText: '2',
      alertText: '3',
      timeoutText: '1',
      typeText: 'HCI',
      report: '报告内容',
    });
    expect(buildInspectionInfoView(null)).toMatchObject({ id: '-', envText: '-', failText: '-', timeText: '-' });
    expect(buildInspectionInfoView({ env_ip: '1.1.1.1' }).envText).toBe('1.1.1.1:443');
  });

  it('日志详情字段：基础 4 项 + 类型字段 + 问题模板与空值替换', () => {
    const log: OpsLogDetail = {
      id: 9,
      log_type: 'scp_ulog',
      occurrence_count: 3,
      time_period: '今日',
      object_type: 'vm',
      object_name: '',
      action: '删除',
      state: 1,
      td_template: '模板',
    };
    const fields = buildLogDetailFieldViews(log);
    expect(fields.slice(0, 4)).toEqual([
      { label: '日志ID', value: '9', full: false },
      { label: '日志类型', value: 'SCP操作', full: false },
      { label: '出现次数', value: '3', full: false },
      { label: '时间段', value: '今日', full: false },
    ]);
    const byLabel = Object.fromEntries(fields.map((f) => [f.label, f]));
    expect(byLabel['对象名称']).toEqual({ label: '对象名称', value: '-', full: false });
    expect(byLabel['状态'].value).toBe('1');
    expect(byLabel['描述']).toEqual({ label: '描述', value: '-', full: true });
    expect(byLabel['问题模板']).toEqual({ label: '问题模板', value: '模板', full: true });
  });

  it('相似历史日志视图', () => {
    const views = buildSimilarLogViews([
      { log_type: 'hci_alert', hostname: 'node-1', create_time: '2026-01-02T03:04:05Z', issue_url: 'http://x/1' },
      { log_type: 'scp_alert' },
    ]);
    expect(views[0].typeLabel).toBe('HCI告警');
    expect(views[0].hostname).toBe('node-1');
    expect(views[0].issueUrl).toBe('http://x/1');
    expect(views[0].timeText).not.toBe('-');
    expect(views[1]).toEqual({ typeLabel: 'SCP告警', hostname: '-', timeText: '-', issueUrl: '' });
    expect(buildSimilarLogViews(undefined)).toEqual([]);
  });

  it('诊断匹配载荷、脚本文本、结果文本', () => {
    expect(buildMatchPayload({ log_type: 'hci_ulog', description: 'd', action: '创建' })).toEqual({
      log_type: 'hci_ulog',
      description: 'd',
      type: '创建',
    });
    expect(buildMatchPayload({ log_type: 'hci_alert', type: '告警' })).toEqual({
      log_type: 'hci_alert',
      description: undefined,
      type: '告警',
    });
    expect(
      diagnosisScriptText([
        { name: '脚本A', script_description: '描述A' },
        { name: '脚本B' },
      ]),
    ).toBe('脚本A - 描述A\n脚本B - ');
    expect(diagnosisResultText('out')).toBe('out');
    expect(diagnosisResultText('', 'bad')).toBe('无输出\n\n[警告] bad');
    expect(diagnosisResultText(undefined)).toBe('无输出');
  });

  it('日志 Issue 草稿：标题、采集链接前缀、GitLab 配置回退', () => {
    const log: OpsLogDetail = {
      id: 5,
      hostname: 'node-1',
      type: '创建',
      description: 'a'.repeat(60),
      td_template: '模板正文',
      collect_links: [{ date: '2026-01-01', link: 'http://log/1' }],
      action: 'deleted_action',
    };
    const draft = buildLogIssueDraft(log, { base_url: 'http://g', project: 'p', assignee: 'u', labels: ['l1', 'l2'] }, 5);
    expect(draft.title).toBe(`[node-1] 创建失败: ${'a'.repeat(50)}...`);
    expect(draft.description).toBe('**采集日志链接：**  \n2026-01-01日志: http://log/1  \n\n模板正文');
    expect(draft).toMatchObject({
      sourceType: 'log',
      failureId: '5',
      baseUrl: 'http://g',
      project: 'p',
      assignee: 'u',
      labels: 'l1, l2',
      loadConfig: false,
    });
    const fallback = buildLogIssueDraft({}, undefined, 1);
    expect(fallback.title).toBe('[未知] 未知操作失败: ');
    expect(fallback.description).toBe('');
    expect(fallback.baseUrl).toBe('http://code.sangfor.org');
    expect(fallback.labels).toBe('');
  });
});
