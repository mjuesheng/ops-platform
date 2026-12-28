import { describe, expect, it, vi } from 'vitest';
import {
  buildBannerIssueDescription,
  buildBannerIssueTitle,
  buildBannerViews,
  buildCollectLogViews,
  buildCoreFileViews,
  buildCoreIssueDescription,
  buildCoreIssueTitle,
  buildInspectionCategories,
  buildInspectionHeaderView,
  buildInspectionIssueDraft,
  buildItemActionView,
  buildItemDetailView,
  buildItemResultView,
  formatFileSize,
  getInspectionDetailWindow,
  inspectionItemStatusView,
  inspectionProgress,
  inspectionStatusView,
  parseFailureReason,
  patchPipelineFailureCount,
  showInspectionDetailToast,
  errorText,
  type InspectionCategory,
  type InspectionItemEntry,
} from './inspectionDetailModel';
import type { InspectionConfirmInfo, InspectionItemRow, InspectionItemType } from '../../api/ops';

const TYPES: InspectionItemType[] = [
  { code: 'operation_log', name: '操作日志', icon: '📄', description: '操作日志检查', type: 'builtin' },
  { code: 'alert_log', name: '告警日志', icon: '🔔', description: '告警日志检查', type: 'builtin' },
  { code: 'pipeline_check', name: '流水线巡检', icon: '🔧', description: '流水线', type: 'builtin' },
  { code: 'core_file', name: 'Core文件', icon: '💥', description: 'core', type: 'builtin' },
  { code: 'banner_alert', name: '横幅告警', icon: '📢', description: 'banner', type: 'builtin' },
  { code: 'process_check', name: '进程检查', icon: '⚙️', description: 'proc', type: 'builtin' },
  { code: 'never_run', name: '未执行项', icon: '❓', description: 'none', type: 'builtin' },
];

const ITEMS: InspectionItemRow[] = [
  { item_code: 'operation_log', status: 'completed', result_count: 0 },
  { item_code: 'pipeline_check', status: 'completed', result_count: 0 },
  { item_code: 'core_file', status: 'completed', result_count: 2, result_summary: '已忽略: 1 个' },
  { item_code: 'banner_alert', status: 'completed', result_count: 1, result_summary: JSON.stringify({ banners: [{ title: 'b1' }], ignored_count: 0 }) },
  { item_code: 'process_check', status: 'failed', result_count: 0, error_msg: 'boom' },
];

function makeEntry(over: Partial<InspectionItemEntry>): InspectionItemEntry {
  return {
    code: 'generic',
    name: '通用',
    icon: '📋',
    description: '',
    status: 'completed',
    executed: true,
    resultCount: null,
    resultSummary: '',
    errorMsg: '',
    startTime: '',
    isLogCombined: false,
    isPipelineCheck: false,
    ...over,
  };
}

describe('inspectionDetailModel · 状态与失败原因', () => {
  it('巡检状态与巡检项状态映射', () => {
    expect(inspectionStatusView('running')).toEqual({ text: '进行中', tone: 'info' });
    expect(inspectionStatusView('completed')).toEqual({ text: '已完成', tone: 'ok' });
    expect(inspectionStatusView('failed')).toEqual({ text: '失败', tone: 'fail' });
    expect(inspectionStatusView('weird')).toEqual({ text: 'weird', tone: 'muted' });
    expect(inspectionStatusView(undefined)).toEqual({ text: 'unknown', tone: 'muted' });
    expect(inspectionItemStatusView('pending')).toEqual({ text: '待执行', tone: 'muted' });
    expect(inspectionItemStatusView('warning')).toEqual({ text: '警告', tone: 'warn' });
    expect(inspectionItemStatusView('skipped')).toEqual({ text: '已跳过', tone: 'muted' });
    expect(inspectionItemStatusView(undefined)).toEqual({ text: '待执行', tone: 'muted' });
  });

  it('失败原因：仅 failed 状态解析，非失败返回空串', () => {
    expect(parseFailureReason({ status: 'completed', report: '{"timeout":true}' })).toBe('');
    expect(parseFailureReason({ status: 'failed' })).toBe('巡检失败（具体原因未知）');
    expect(parseFailureReason({ status: 'failed', report: '{"login_failed":true,"login_user":"admin","login_password":"pw"}' })).toBe(
      '前台登录失败（用户名或密码错误）\n登录账号：admin\n登录密码：pw',
    );
    expect(parseFailureReason({ status: 'failed', error_message: '{"ssh_failed":true}' })).toBe('SSH 连接失败');
    expect(parseFailureReason({ status: 'failed', report: '{"ssh_failed":true,"ssh_user":"root","ssh_password":"p"}' })).toBe(
      'SSH 连接失败\nSSH 账号：root\nSSH 密码：p',
    );
    expect(parseFailureReason({ status: 'failed', report: '{"timeout":true}' })).toBe('巡检超时');
    expect(parseFailureReason({ status: 'failed', report: '{"network_error":"refused"}' })).toBe('网络错误：refused');
    expect(parseFailureReason({ status: 'failed', report: '{"error":"E"}' })).toBe('E');
    expect(parseFailureReason({ status: 'failed', report: '{"message":"M"}' })).toBe('M');
    expect(parseFailureReason({ status: 'failed', report: '{"errorMsg":"EM"}' })).toBe('EM');
    expect(parseFailureReason({ status: 'failed', report: '纯文本原因' })).toBe('纯文本原因');
    expect(parseFailureReason({ status: 'failed', report: '{"other":1}' })).toBe('{"other":1}');
  });

  it('头部视图：环境、时间、确认按钮状态', () => {
    const pendingConfirm = buildInspectionHeaderView({
      id: 9,
      env_ip: '10.0.0.1',
      port: 8443,
      env_type: 'HCI',
      status: 'completed',
      create_time: '2026-01-02T03:04:05Z',
      confirmed: 0,
    });
    expect(pendingConfirm).toMatchObject({
      id: '9',
      envText: '10.0.0.1:8443',
      statusText: '已完成',
      statusTone: 'ok',
      envType: 'HCI',
      failureReason: '',
      confirmDisabled: false,
      confirmText: '✓ 确认巡检',
      confirmTone: 'warn',
    });
    expect(pendingConfirm.timeText).not.toBe('-');
    const done = buildInspectionHeaderView({ id: 10, confirmed: 1 });
    expect(done).toMatchObject({
      id: '10',
      envText: '-',
      confirmDisabled: true,
      confirmText: '✓ 已确认',
      confirmTone: 'ok',
    });
    expect(buildInspectionHeaderView({ env_ip: '1.1.1.1' }).envText).toBe('1.1.1.1:443');
    expect(buildInspectionHeaderView(null)).toMatchObject({ id: '-', envText: '-', envType: '-', timeText: '-' });
  });

  it('日志采集状态行', () => {
    const views = buildCollectLogViews([
      { status: 'success', collect_log_date_range: '2026-01-01~02', download_link: 'http://dl' },
      { status: 'running', process: 40, collect_date: '2026-01-03' },
      { status: 'failed', error_msg: 'x'.repeat(50) },
      { status: 'not_collected' },
      { status: 'other' },
    ]);
    expect(views[0]).toMatchObject({
      dateRange: '2026-01-01~02',
      statusText: '✓ 已采集',
      tone: 'ok',
      downloadLink: 'http://dl',
    });
    expect(views[1]).toMatchObject({
      dateRange: '2026-01-03',
      statusText: '⏳ 采集中 40%',
      tone: 'info',
      downloadLink: '',
    });
    expect(views[2]).toMatchObject({
      statusText: '✗ 采集失败',
      tone: 'fail',
      errorText: `${'x'.repeat(30)}...`,
      errorTitle: 'x'.repeat(50),
    });
    expect(views[3]).toMatchObject({ statusText: '○ 未采集', tone: 'muted', dateRange: '-' });
    expect(views[4]).toMatchObject({ statusText: 'other', tone: 'muted' });
    expect(buildCollectLogViews(undefined)).toEqual([]);
  });
});

describe('inspectionDetailModel · 分组与进度', () => {
  it('日志合并项只出现一次，pipeline 在平台，core 在服务，其余在系统，未执行的类型不展示', () => {
    const categories = buildInspectionCategories(TYPES, ITEMS, { status: 'completed', collect_logs: [] } as InspectionConfirmInfo);
    const byKey = Object.fromEntries(categories.map((c) => [c.key, c]));
    expect(byKey.platform.items.map((i) => i.code)).toEqual(['log_inspection', 'pipeline_check', 'banner_alert']);
    expect(byKey.platform.items[0]).toMatchObject({
      name: '日志巡检',
      icon: '📊',
      description: '操作日志和告警日志分析',
      isLogCombined: true,
      isPipelineCheck: false,
    });
    expect(byKey.platform.items[1]).toMatchObject({
      name: '流水线巡检',
      description: '本环境在巡检时间范围内流水线失败用例分析',
      isPipelineCheck: true,
    });
    expect(byKey.service.items.map((i) => i.code)).toEqual(['core_file']);
    expect(byKey.system.items.map((i) => i.code)).toEqual(['process_check']);
    const allCodes = categories.flatMap((c) => c.items.map((i) => i.code));
    expect(allCodes).not.toContain('never_run');
    expect(allCodes).not.toContain('operation_log');
    expect(allCodes).not.toContain('alert_log');
  });

  it('巡检 completed 且未 login_failed 时日志项回退为已完成', () => {
    const categories = buildInspectionCategories(TYPES, [], { status: 'completed', login_failed: false });
    expect(categories.flatMap((c) => c.items.map((i) => i.code))).toEqual(['log_inspection']);
    const withLoginFailed = buildInspectionCategories(TYPES, [], { status: 'completed', login_failed: true });
    expect(withLoginFailed).toEqual([]);
    const running = buildInspectionCategories(TYPES, [], { status: 'running' });
    expect(running).toEqual([]);
  });

  it('进度与流水线失败数注入不修改原对象', () => {
    expect(inspectionProgress(ITEMS)).toEqual({ completed: 4, total: 5, text: '4/5' });
    expect(inspectionProgress(undefined)).toEqual({ completed: 0, total: 0, text: '0/0' });
    const categories = buildInspectionCategories(TYPES, ITEMS, { status: 'completed' });
    const patched = patchPipelineFailureCount(categories, 7);
    const find = (list: InspectionCategory[]) => list.flatMap((c) => c.items).find((i) => i.isPipelineCheck);
    expect(find(categories)?.resultCount).toBe(0);
    expect(find(patched)?.resultCount).toBe(7);
    expect(find(patched)).not.toBe(find(categories));
  });
});

describe('inspectionDetailModel · 卡片结果与操作', () => {
  it('流水线巡检结果：completed/warning 显示失败用例数，pending 显示未执行', () => {
    expect(buildItemResultView(makeEntry({ isPipelineCheck: true, status: 'completed', resultCount: 0 }), null)).toEqual({
      kind: 'parts',
      parts: [{ label: '失败用例:', value: '0', tone: 'ok' }],
      text: '',
    });
    expect(buildItemResultView(makeEntry({ isPipelineCheck: true, status: 'warning', resultCount: 3 }), null).parts[0]).toEqual({
      label: '失败用例:',
      value: '3',
      tone: 'fail',
    });
    expect(buildItemResultView(makeEntry({ isPipelineCheck: true, status: 'pending', resultCount: null }), null)).toEqual({
      kind: 'text',
      parts: [],
      text: '未执行',
    });
  });

  it('日志合并项结果使用巡检统计', () => {
    const view = buildItemResultView(makeEntry({ isLogCombined: true, code: 'log_inspection' }), {
      fail_ulog: 2,
      timeout_ulog: 1,
      total_alert: 3,
      issue_count: 4,
    } as InspectionConfirmInfo);
    expect(view).toEqual({
      kind: 'parts',
      parts: [
        { label: '失败:', value: '2', tone: 'fail' },
        { label: '超时:', value: '1', tone: 'warn' },
        { label: '告警:', value: '3', tone: 'warn' },
        { label: '提单:', value: '4', tone: 'info' },
      ],
      text: '',
    });
    const zeros = buildItemResultView(makeEntry({ isLogCombined: true }), null);
    expect(zeros.parts.map((p) => p.tone)).toEqual(['ok', 'neutral', 'neutral', 'neutral']);
  });

  it('横幅告警与 core 文件结果摘要', () => {
    const banner = buildItemResultView(
      makeEntry({
        code: 'banner_alert',
        resultCount: 2,
        resultSummary: JSON.stringify({ banners: [1, 2], ignored_count: 1 }),
      }),
      null,
    );
    expect(banner).toEqual({
      kind: 'parts',
      parts: [
        { label: '总数:', value: '2', tone: 'warn' },
        { label: '忽略:', value: '1', tone: 'neutral' },
      ],
      text: '',
    });
    expect(
      buildItemResultView(makeEntry({ code: 'banner_alert', resultCount: 2, resultSummary: 'not-json' }), null),
    ).toEqual({ kind: 'parts', parts: [{ label: '', value: '2 条', tone: 'warn' }], text: '' });

    expect(
      buildItemResultView(makeEntry({ code: 'core_file', resultCount: 5, resultSummary: '共5个，已忽略: 2 个' }), null),
    ).toEqual({
      kind: 'parts',
      parts: [
        { label: '新 core:', value: '3', tone: 'fail' },
        { label: '已忽略:', value: '2', tone: 'neutral' },
      ],
      text: '',
    });
  });

  it('通用结果：数字条数与文本摘要', () => {
    expect(buildItemResultView(makeEntry({ resultCount: 0 }), null)).toEqual({
      kind: 'parts',
      parts: [{ label: '', value: '0 条', tone: 'ok' }],
      text: '',
    });
    expect(buildItemResultView(makeEntry({ resultCount: 4 }), null).parts[0].tone).toBe('warn');
    expect(buildItemResultView(makeEntry({ resultSummary: '摘要文本' }), null)).toEqual({
      kind: 'text',
      parts: [],
      text: '摘要文本',
    });
    expect(buildItemResultView(makeEntry({}), null)).toEqual({ kind: 'text', parts: [], text: '-' });
  });

  it('操作按钮规则', () => {
    expect(buildItemActionView(makeEntry({ isPipelineCheck: true, status: 'completed' }))).toEqual({
      kind: 'pipeline',
      label: '查看流水线',
      primary: true,
      logType: '',
    });
    expect(buildItemActionView(makeEntry({ isPipelineCheck: true, status: 'warning' }))?.kind).toBe('pipeline');
    expect(buildItemActionView(makeEntry({ isPipelineCheck: true, status: 'running' }))?.kind).toBe('pipeline');
    expect(buildItemActionView(makeEntry({ isPipelineCheck: true, status: 'failed' }))).toEqual({
      kind: 'detail',
      label: '查看错误',
      primary: false,
      logType: '',
    });
    expect(buildItemActionView(makeEntry({ isPipelineCheck: true, status: 'pending' }))).toBeNull();

    expect(buildItemActionView(makeEntry({ isLogCombined: true, code: 'log_inspection', status: 'completed' }))).toEqual({
      kind: 'log',
      label: '查看日志',
      primary: true,
      logType: '',
    });
    expect(buildItemActionView(makeEntry({ code: 'operation_log', status: 'running' }))?.logType).toBe('ulog');
    expect(buildItemActionView(makeEntry({ code: 'alert_log', status: 'completed' }))?.logType).toBe('alert');

    expect(buildItemActionView(makeEntry({ status: 'completed' }))).toEqual({
      kind: 'detail',
      label: '查看详情',
      primary: false,
      logType: '',
    });
    expect(buildItemActionView(makeEntry({ status: 'warning' }))?.label).toBe('查看详情');
    expect(buildItemActionView(makeEntry({ status: 'failed' }))?.label).toBe('查看错误');
    expect(buildItemActionView(makeEntry({ executed: false, status: 'pending' }))).toEqual({
      kind: 'execute',
      label: '执行',
      primary: false,
      logType: '',
    });
    expect(buildItemActionView(makeEntry({ status: 'skipped' }))).toBeNull();
  });
});

describe('inspectionDetailModel · 详情弹窗视图', () => {
  it('文件大小格式化', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(1023)).toBe('1023 B');
    expect(formatFileSize(1024)).toBe('1.0 KB');
    expect(formatFileSize(1024 * 1024 * 2.5)).toBe('2.5 MB');
    expect(formatFileSize(1024 * 1024 * 1024 * 1.234)).toBe('1.23 GB');
    expect(formatFileSize(undefined)).toBe('0 B');
  });

  it('core 文件详情：解析 __CORE_FILES_JSON__ 与状态徽标', () => {
    const summary = `已忽略: 1 个__CORE_FILES_JSON__:${JSON.stringify([
      { name: 'core.1', path: '/tmp/core.1', hostname: 'node-1', size: 2048, time: '2026-01-02T03:04:05Z', status: 'ignored' },
      { name: 'core.2', path: '/tmp/core.2', hostname: 'node-2', size: 10, status: 'uncollected' },
      { name: 'core.3', path: '/tmp/core.3', hostname: 'node-3', size: 100, status: 'collected' },
    ])}`;
    const files = buildCoreFileViews(summary);
    expect(files.map((f) => [f.name, f.statusText, f.statusTone])).toEqual([
      ['core.1', '已忽略', 'muted'],
      ['core.2', '未采集', 'warn'],
      ['core.3', '已采集', 'ok'],
    ]);
    expect(files[0].sizeText).toBe('2.0 KB');
    expect(files[1].timeText).toBe('-');
    expect(files[2].sizeText).toBe('100 B');
    expect(buildCoreFileViews('无内容')).toEqual([]);
    expect(buildCoreFileViews('__CORE_FILES_JSON__:not-json')).toEqual([]);
  });

  it('横幅告警详情：统计与待处理/已忽略状态', () => {
    const view = buildBannerViews(
      JSON.stringify({
        banners: [
          { title: '横幅A', name: 'n1', category: 'c1' },
          { content: '内容B', isIgnored: true, ignoreReason: '非bug' },
        ],
        ignored_count: 1,
      }),
    );
    expect(view.stats).toEqual({ total: 2, ignored: 1, active: 1, activeTone: 'warn' });
    expect(view.banners[0]).toMatchObject({
      headerText: '横幅A',
      statusText: '待处理',
      statusTone: 'warn',
      isIgnored: false,
      canSubmit: true,
    });
    expect(view.banners[1]).toMatchObject({
      headerText: '内容B',
      statusText: '已忽略: 非bug',
      statusTone: 'muted',
      isIgnored: true,
      canSubmit: false,
    });
    expect(buildBannerViews('').stats).toBeNull();
    expect(buildBannerViews('').banners).toEqual([]);
  });

  it('详情视图按类型分派 script / core / banner / 静态说明 / generic', () => {
    const scriptEntry = makeEntry({
      code: 'custom_script',
      resultSummary: '{"ok":true}',
      itemType: { code: 'custom_script', name: '自定义脚本', icon: '🧪', type: 'script', script_path: '/a.sh' },
    });
    const script = buildItemDetailView(scriptEntry);
    expect(script.kind).toBe('script');
    expect(script.title).toBe('🧪 自定义脚本');
    expect(script.scriptPath).toBe('/a.sh');
    expect(script.scriptParams).toBe('无');
    expect(script.hasScriptOutput).toBe(true);
    expect(script.scriptOutput).toBe('{\n  "ok": true\n}');

    const scriptPlain = buildItemDetailView(makeEntry({ resultSummary: 'plain', itemType: { type: 'script' } }));
    expect(scriptPlain.title).toBe('📋 generic');
    expect(scriptPlain.scriptOutput).toBe('plain');

    const core = buildItemDetailView(makeEntry({ code: 'core_file', resultSummary: 'prefix __CORE_FILES_JSON__:[]' }));
    expect(core.kind).toBe('core_file');
    expect(core.summaryText).toBe('');

    const banner = buildItemDetailView(makeEntry({ code: 'banner_alert', resultSummary: '{"banners":[]}' }));
    expect(banner.kind).toBe('banner_alert');
    expect(banner.bannerStats).toBeNull();

    const proc = buildItemDetailView(makeEntry({ code: 'process_check', resultSummary: 'proc summary' }));
    expect(proc.kind).toBe('process_check');
    expect(proc.staticInfo?.label).toBe('后台进程检查');
    expect(proc.summaryText).toBe('proc summary');

    const generic = buildItemDetailView(makeEntry({ code: 'other', resultSummary: 'text', errorMsg: 'err', startTime: '' }));
    expect(generic.kind).toBe('generic');
    expect(generic.title).toBe('📋 other');
    expect(generic.errorText).toBe('err');
    expect(generic.startTimeText).toBe('-');
    expect(generic.staticInfo).toBeNull();
  });
});

describe('inspectionDetailModel · Issue 草稿与 window 适配', () => {
  const ctx = { envIp: '10.0.0.1', envType: 'HCI' };

  it('core 文件 Issue 标题与正文', () => {
    expect(buildCoreIssueTitle(ctx, 'core.123')).toBe('[Core文件] core.123 - 10.0.0.1');
    const desc = buildCoreIssueDescription(ctx, {
      name: 'core.123',
      path: '/tmp/core.123',
      hostname: 'node-1',
      timeRaw: '2026-01-02T03:04:05Z',
      sizeRaw: 2048,
    });
    expect(desc).toContain('**环境信息**');
    expect(desc).toContain('- IP: 10.0.0.1');
    expect(desc).toContain('- 类型: HCI');
    expect(desc).toContain('- 节点: node-1');
    expect(desc).toContain('- 文件名: core.123');
    expect(desc).toContain('- 路径: /tmp/core.123');
    expect(desc).toContain('- 大小: 2.0 KB');
    expect(desc).not.toContain('undefined');
    expect(desc).toContain('请填写core文件分析结果或问题描述...');
    const noTime = buildCoreIssueDescription(ctx, { name: 'f', path: 'p', hostname: 'h', timeRaw: '', sizeRaw: 0 });
    expect(noTime).toContain('- 时间: -');
    expect(noTime).toContain('- 大小: 0 B');
  });

  it('横幅告警 Issue 标题与正文（空字段用 - 占位）', () => {
    const banner = {
      key: 'banner-0',
      headerText: '标题X',
      statusText: '待处理',
      statusTone: 'warn' as const,
      isIgnored: false,
      title: '',
      content: '内容X',
      name: '',
      category: '',
      canSubmit: true,
    };
    expect(buildBannerIssueTitle(ctx, banner)).toBe('[横幅告警] 标题X - 10.0.0.1');
    const desc = buildBannerIssueDescription(ctx, { ...banner, title: '标题X', name: 'N', category: 'C' });
    expect(desc).toContain('- 标题: 标题X');
    expect(desc).toContain('- 内容: 内容X');
    expect(desc).toContain('- 名称: N');
    expect(desc).toContain('- 类型: C');
    expect(desc).toContain('请填写横幅告警分析结果或问题描述...');
    const placeholders = buildBannerIssueDescription(ctx, banner);
    expect(placeholders).toContain('- 标题: -');
    expect(placeholders).toContain('- 名称: -');
    expect(placeholders).toContain('- 类型: -');
  });

  it('巡检 Issue 草稿构造与配置回退', () => {
    expect(
      buildInspectionIssueDraft('core_file', 'T', 'D', { base_url: 'http://g', project: 'p', assignee: 'a', labels: ['l1', 'l2'] }),
    ).toEqual({
      sourceType: 'core_file',
      failureId: '',
      title: 'T',
      description: 'D',
      baseUrl: 'http://g',
      project: 'p',
      assignee: 'a',
      labels: 'l1, l2',
      loadConfig: false,
    });
    expect(buildInspectionIssueDraft('banner_alert', 'T', 'D', null)).toMatchObject({
      sourceType: 'banner_alert',
      baseUrl: 'http://code.sangfor.org',
      project: '',
      assignee: '',
      labels: '',
      loadConfig: false,
    });
  });

  it('window 适配：toast/confirm/switchPage 缺失时安全降级', () => {
    const win = getInspectionDetailWindow();
    const origToast = win.showToast;
    const toast = vi.fn();
    win.showToast = toast;
    showInspectionDetailToast('提示', 'error');
    expect(toast).toHaveBeenCalledWith('提示', 'error');
    delete win.showToast;
    expect(() => showInspectionDetailToast('noop')).not.toThrow();
    win.showToast = origToast;
    expect(errorText(new Error('boom'))).toBe('boom');
    expect(errorText('plain')).toBe('plain');
  });
});
