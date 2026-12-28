import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import LogDetailPage from './LogDetailPage.vue';
import type { InspectionLogRow } from '../../api/ops';

const opsApi = vi.hoisted(() => ({
  getInspectionLogs: vi.fn(),
  getOpsLog: vi.fn(),
  matchExperience: vi.fn(),
  executeExperience: vi.fn(),
  getInspectionItemTypes: vi.fn(),
  getInspectionItems: vi.fn(),
  confirmInspection: vi.fn(),
}));

const pipelineApi = vi.hoisted(() => ({
  getGitlabConfig: vi.fn(),
  getInspection: vi.fn(),
}));

vi.mock('../../api/ops', () => opsApi);
vi.mock('../../api/pipeline', () => pipelineApi);

const INFO = {
  id: 7,
  env_ip: '10.0.0.1',
  port: 8443,
  fail_ulog: 2,
  total_alert: 1,
  timeout_ulog: 3,
  env_type: 'HCI',
  start_time: '2026-01-02T03:04:05Z',
  report: '巡检报告内容',
  status: 'completed',
};

const HCI_ULOG_ROWS: InspectionLogRow[] = [
  {
    id: 1,
    log_type: 'hci_ulog',
    type: '登录',
    target: 'node-1',
    start_time: '2026-01-02T03:04:05',
    errcode_tracing: 'E100',
    description: '登录成功',
    time_period: '2026-01-02 03:00:00',
    issue_url: 'http://issue/1',
  },
  {
    id: 2,
    log_type: 'hci_ulog',
    type: '创建',
    target: 'node-2',
    start_time: '2026-01-02T00:00:00',
    errcode_tracing: '',
    description: 'CREATE disk',
    time_period: '2026-01-02 04:00:00',
  },
  {
    id: 3,
    log_type: 'pipeline_check',
    pipeline_id: 'p-1',
    type: '流水线',
    target: 'node-3',
    start_time: '2026-01-02T03:30:00',
    errcode_tracing: '',
    description: '流水线失败',
    time_period: '2026-01-02 03:30:00',
  },
];

const HCI_ALERT_ROWS: InspectionLogRow[] = [
  {
    id: 4,
    log_type: 'hci_alert',
    hostname: 'host-a',
    target: 'node-a',
    type: '告警',
    description: 'CPU 高',
    status: 1,
    alarm_name: 'CPU告警',
    severity_level: '紧急',
    time_period: '2026-01-02 05:00:00',
  },
];

let wrapper: VueWrapper | undefined;
let toastMock: ReturnType<typeof vi.fn>;
let switchPageCalls: Array<[string, Record<string, string> | undefined]>;
let openIssueDraftMock: ReturnType<typeof vi.fn>;
let openMock: { mockRestore: () => void; mock: { calls: unknown[][] } };

const MATCH = [
  { id: 1, name: '诊断A', script_description: '查看日志', script_command: 'echo hi' },
  { id: 2, name: '诊断B', script_description: '检查磁盘', script_command: '' },
];

function setPageParams(params: Record<string, string> | undefined): void {
  window.getPageParams = (pageName?: string) => (pageName === 'log-detail' ? params : undefined);
}

function defaultLogs(opts: { log_type?: string; status?: string } = {}) {
  const byType: Record<string, InspectionLogRow[]> = {
    hci_ulog: HCI_ULOG_ROWS,
    hci_alert: HCI_ALERT_ROWS,
    scp_ulog: [],
    scp_alert: [],
  };
  const rows = byType[opts.log_type || ''] || [];
  if (opts.status === '失败') {
    return { total: 1, data: rows.filter((row) => row.id === 1) };
  }
  return { total: rows.length, data: rows };
}

async function mountAndActivate(params: Record<string, string> | undefined = { id: '7' }) {
  setPageParams(params);
  wrapper = mount(LogDetailPage, { attachTo: document.body });
  window.dispatchEvent(new Event('log-detail-activate'));
  await flushPromises();
  await flushPromises();
  return wrapper;
}

function rowsInTable(): HTMLElement[] {
  return [...document.querySelectorAll('tbody tr')] as HTMLElement[];
}

function buttonsByText(root: ParentNode, text: string): HTMLButtonElement[] {
  return [...root.querySelectorAll('button')].filter((button) => button.textContent?.trim() === text) as HTMLButtonElement[];
}

function headerFilterButton(label: string): HTMLElement {
  const ths = [...document.querySelectorAll('thead th')] as HTMLElement[];
  const th = ths.find((el) => (el.textContent || '').trim().startsWith(label));
  expect(th, `未找到表头 ${label}`).toBeTruthy();
  const trigger = (th as HTMLElement).querySelector('[data-data-table-filter]') as HTMLElement | null;
  expect(trigger, `未找到 ${label} 的筛选按钮`).toBeTruthy();
  return trigger as HTMLElement;
}

beforeEach(() => {
  localStorage.clear();
  toastMock = vi.fn();
  switchPageCalls = [];
  openIssueDraftMock = vi.fn();
  window.showToast = toastMock;
  window.switchPage = (page: string, params?: Record<string, string> | null) => {
    switchPageCalls.push([page, params ?? undefined]);
  };
  window.openIssueDraft = openIssueDraftMock;
  openMock = vi.spyOn(window, 'open').mockImplementation(() => null);
  pipelineApi.getInspection.mockReset().mockResolvedValue(INFO);
  pipelineApi.getGitlabConfig.mockReset().mockResolvedValue({
    base_url: 'http://gitlab.local',
    project: 'team/repo',
    assignee: 'zhangsan',
    labels: ['ops', 'auto'],
  });
  opsApi.getInspectionLogs.mockReset().mockImplementation((_id: string, opts: { log_type?: string; status?: string }) => (
    Promise.resolve(defaultLogs(opts))
  ));
  opsApi.matchExperience.mockReset().mockResolvedValue({ data: [] });
  opsApi.executeExperience.mockReset().mockResolvedValue({ success: true, output: '诊断输出' });
  opsApi.getOpsLog.mockReset().mockImplementation((id: string) => Promise.resolve(
    id === '2'
      ? {
        id: 2,
        log_type: 'hci_ulog',
        type: '创建',
        target: 'node-2',
        description: 'CREATE disk',
        td_template: '问题模板内容',
        issue_url: '',
        similar_logs: [],
      }
      : {
        id: 1,
        log_type: 'hci_ulog',
        type: '登录',
        target: 'node-1',
        occurrence_count: 2,
        time_period: '2026-01-02 03:00:00',
        description: '登录成功',
        td_template: '问题模板内容',
        issue_url: 'http://issue/1',
        similar_logs: [
          { log_type: 'hci_ulog', hostname: 'old-host', create_time: '2026-01-01T00:00:00Z', issue_url: 'http://issue/9' },
        ],
      },
  ));
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  openMock.mockRestore();
  Reflect.deleteProperty(window, 'getPageParams');
  Reflect.deleteProperty(window, 'showToast');
  Reflect.deleteProperty(window, 'switchPage');
  Reflect.deleteProperty(window, 'openIssueDraft');
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('LogDetailPage · 激活与加载', () => {
  it('缺少巡检ID参数时显示空状态且不请求接口', async () => {
    const w = await mountAndActivate({});
    expect(w.find('#log-detail-table-container').text()).toContain('缺少巡检ID参数');
    expect(w.find('#log-detail-count-info').text()).toBe('共 0 条');
    expect(opsApi.getInspectionLogs).not.toHaveBeenCalled();
    expect(pipelineApi.getInspection).not.toHaveBeenCalled();
  });

  it('激活后加载巡检信息与四类日志，展示概览、报告与行数据', async () => {
    const w = await mountAndActivate();
    expect(pipelineApi.getInspection).toHaveBeenCalledWith('7');
    expect(opsApi.getInspectionLogs).toHaveBeenCalledTimes(4);
    for (const type of ['hci_ulog', 'hci_alert', 'scp_ulog', 'scp_alert']) {
      expect(opsApi.getInspectionLogs).toHaveBeenCalledWith(
        '7',
        { log_type: type, status: undefined, page: 1, limit: 5000 },
      );
    }
    expect(w.find('#log-detail-inspection-id').text()).toBe('7');
    expect(w.find('#log-detail-env-ip').text()).toBe('10.0.0.1:8443');
    expect(w.find('#log-detail-info-fail').text()).toBe('2');
    expect(w.find('#log-detail-info-alert').text()).toBe('1');
    expect(w.find('#log-detail-info-timeout').text()).toBe('3');
    expect(w.find('#log-detail-info-type').text()).toBe('HCI');
    expect(w.find('#log-detail-info-time').text()).not.toBe('-');
    expect(w.find('#log-detail-report-section').exists()).toBe(true);
    expect(w.find('#log-detail-report-content').text()).toBe('巡检报告内容');
    expect(w.find('#log-detail-count-info').text()).toBe('共 3 条');
    const rows = rowsInTable();
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('登录');
    expect(rows[0].textContent).toContain('node-1');
    expect(rows[0].textContent).toContain('E100');
    expect(rows[0].textContent).toContain('登录成功');
    expect(buttonsByText(rows[0], '查看问题')).toHaveLength(1);
    expect(buttonsByText(rows[0], '创建问题')).toHaveLength(0);
    expect(buttonsByText(rows[1], '创建问题')).toHaveLength(1);
    expect(buttonsByText(rows[2], '查看流水线')).toHaveLength(1);
    // tab 计数
    expect(w.find('[data-count-type="hci_ulog"]').text()).toBe('3');
    expect(w.find('[data-count-type="hci_alert"]').text()).toBe('1');
    expect(w.find('[data-count-type="scp_ulog"]').text()).toBe('0');
  });

  it('未指定 log_type 时自动切到第一个有数据的 tab', async () => {
    opsApi.getInspectionLogs.mockImplementation((_id: string, opts: { log_type?: string }) => {
      if (opts.log_type === 'hci_alert') return Promise.resolve({ total: 1, data: HCI_ALERT_ROWS });
      return Promise.resolve({ total: 0, data: [] });
    });
    const w = await mountAndActivate();
    expect(w.find('.log-detail-tab.active').attributes('data-log-type')).toBe('hci_alert');
    expect(w.find('#log-detail-count-info').text()).toBe('共 1 条');
    const rows = rowsInTable();
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('host-a');
  });

  it('URL 指定 log_type 时固定 tab，不自动切换', async () => {
    const w = await mountAndActivate({ id: '7', log_type: 'hci_alert' });
    expect(w.find('.log-detail-tab.active').attributes('data-log-type')).toBe('hci_alert');
    const rows = rowsInTable();
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('host-a');
    // hci_alert 默认隐藏描述列
    expect(document.querySelectorAll('thead th').length).toBeGreaterThan(0);
    expect(w.text()).not.toContain('CPU 高');
  });

  it('日志加载失败显示错误态', async () => {
    opsApi.getInspectionLogs.mockRejectedValue(new Error('boom'));
    const w = await mountAndActivate();
    expect(w.find('#log-detail-table-container').text()).toContain('日志加载失败');
  });
});

describe('LogDetailPage · 筛选与搜索', () => {
  it('切换 tab 拉取对应行的数据并重新匹配诊断', async () => {
    const w = await mountAndActivate();
    const before = opsApi.matchExperience.mock.calls.length;
    expect(before).toBe(3);
    await w.find('[data-log-type="hci_alert"]').trigger('click');
    await flushPromises();
    expect(w.find('.log-detail-tab.active').attributes('data-log-type')).toBe('hci_alert');
    const rows = rowsInTable();
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('告警');
    expect(rows[0].textContent).toContain('失败');
    expect(opsApi.matchExperience.mock.calls.length).toBe(before + 1);
  });

  it('状态下拉修改后按 status 重新请求并更新列表', async () => {
    const w = await mountAndActivate();
    const select = w.find('#log-detail-status-filter').element as HTMLSelectElement;
    select.value = '失败';
    await w.find('#log-detail-status-filter').trigger('change');
    await flushPromises();
    const lastFour = opsApi.getInspectionLogs.mock.calls.slice(-4);
    for (const call of lastFour) {
      expect(call[1].status).toBe('失败');
    }
    expect(w.find('#log-detail-count-info').text()).toBe('共 1 条');
    expect(rowsInTable()).toHaveLength(1);
  });

  it('搜索回车过滤并显示清除筛选，清除后恢复', async () => {
    const w = await mountAndActivate();
    const input = w.find('.ld-search-wrap input');
    await input.setValue('create');
    await w.find('.ld-search-wrap').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(rowsInTable()).toHaveLength(1);
    expect(rowsInTable()[0].textContent).toContain('CREATE disk');
    // 计数沿用旧实现口径：当前类型全量条数，不随前端筛选变化
    expect(w.find('#log-detail-count-info').text()).toBe('共 3 条');
    const clear = buttonsByText(w.element, '清除筛选');
    expect(clear).toHaveLength(1);
    clear[0].click();
    await flushPromises();
    expect(rowsInTable()).toHaveLength(3);
    expect(w.find('#log-detail-count-info').text()).toBe('共 3 条');
  });

  it('选择列筛选生成 chip，点击 chip 移除该列筛选', async () => {
    const w = await mountAndActivate();
    headerFilterButton('行为').click();
    await flushPromises();
    const menu = document.querySelector('.ld-filter-menu') as HTMLElement | null;
    expect(menu, '筛选弹层未打开').toBeTruthy();
    const checkboxes = [...(menu as HTMLElement).querySelectorAll('[role="checkbox"]')] as HTMLElement[];
    expect(checkboxes).toHaveLength(4);
    checkboxes[1].click();
    await flushPromises();
    expect(rowsInTable()).toHaveLength(1);
    expect(rowsInTable()[0].textContent).toContain('node-2');
    const chip = w.find('.ld-chip');
    expect(chip.exists()).toBe(true);
    expect(chip.text()).toContain('创建');
    await chip.trigger('click');
    await flushPromises();
    expect(rowsInTable()).toHaveLength(3);
    expect(w.find('.ld-chip').exists()).toBe(false);
  });

  it('列排序：点击可排序表头切升序/降序', async () => {
    await mountAndActivate();
    const headers = [...document.querySelectorAll('thead th')] as HTMLElement[];
    const startTh = headers.find((th) => (th.textContent || '').includes('开始时间'));
    expect(startTh).toBeTruthy();
    (startTh as HTMLElement).click();
    await flushPromises();
    expect(rowsInTable()[0].textContent).toContain('node-2');
    (startTh as HTMLElement).click();
    await flushPromises();
    expect(rowsInTable()[0].textContent).toContain('node-3');
  });
});

describe('LogDetailPage · 行操作与弹窗', () => {
  it('查看流水线跳转 pipeline-detail，查看问题打开 issue 链接', async () => {
    await mountAndActivate();
    const rows = rowsInTable();
    buttonsByText(rows[2], '查看流水线')[0].click();
    expect(switchPageCalls).toEqual([['pipeline-detail', { pipeline_id: 'p-1' }]]);
    buttonsByText(rows[0], '查看问题')[0].click();
    expect(openMock).toHaveBeenCalledWith('http://issue/1', '_blank');
  });

  it('点击详情加载日志详情弹窗，有关联 issue 时不显示创建问题', async () => {
    await mountAndActivate();
    buttonsByText(rowsInTable()[0], '详情')[0].click();
    await flushPromises();
    expect(opsApi.getOpsLog).toHaveBeenCalledWith('1');
    expect(document.querySelector('#log-detail-info-modal')?.textContent).toContain('问题模板内容');
    expect(document.querySelector('#log-detail-info-modal')?.textContent).toContain('相似历史日志 (已关联Issue)');
    expect(document.querySelector('#log-detail-info-modal')?.textContent).toContain('old-host');
    const modals = [...document.querySelectorAll('.n-modal')] as HTMLElement[];
    expect(buttonsByText(modals[modals.length - 1], '创建问题')).toHaveLength(0);
  });

  it('创建问题拉取日志与 GitLab 配置后调用 openIssueDraft', async () => {
    await mountAndActivate();
    buttonsByText(rowsInTable()[1], '创建问题')[0].click();
    await flushPromises();
    expect(opsApi.getOpsLog).toHaveBeenCalledWith('2');
    expect(pipelineApi.getGitlabConfig).toHaveBeenCalled();
    expect(openIssueDraftMock).toHaveBeenCalledTimes(1);
    const payload = openIssueDraftMock.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      sourceType: 'log',
      failureId: '2',
      baseUrl: 'http://gitlab.local',
      project: 'team/repo',
      assignee: 'zhangsan',
      loadConfig: false,
    });
    expect(String(payload.title)).toContain('创建失败');
    expect(String(payload.title)).toContain('CREATE disk');
    expect(String(payload.description)).toContain('问题模板内容');
  });

  it('详情弹窗内可创建问题，获取详情失败给出 toast', async () => {
    opsApi.getOpsLog.mockRejectedValue(new Error('详情异常'));
    await mountAndActivate();
    buttonsByText(rowsInTable()[0], '详情')[0].click();
    await flushPromises();
    expect(toastMock).toHaveBeenCalledWith('获取日志详情失败: 详情异常', 'error');
  });

  it('诊断按钮打开诊断弹窗并执行脚本，结果展示到弹窗', async () => {
    opsApi.matchExperience.mockImplementation((payload: { description?: string }) => (
      Promise.resolve({ data: payload.description === 'CREATE disk' ? MATCH : [] })
    ));
    opsApi.getOpsLog.mockResolvedValue({
      id: 2,
      log_type: 'hci_ulog',
      type: '创建',
      description: 'CREATE disk',
      issue_url: '',
      similar_logs: [],
    });
    await mountAndActivate();
    await flushPromises();
    const diagBtn = document.querySelector('#diag-btn-2') as HTMLButtonElement | null;
    expect(diagBtn).toBeTruthy();
    diagBtn?.click();
    await flushPromises();
    expect(document.querySelector('#log-detail-diag-modal')?.textContent).toContain('诊断A - 查看日志');
    expect(document.querySelector('#log-detail-diag-modal')?.textContent).toContain('echo hi');
    const nodeInput = document.querySelector('#log-diag-node-ip input') as HTMLInputElement | null;
    expect(nodeInput?.value).toBe('node-2');
    const modals = [...document.querySelectorAll('.n-modal')] as HTMLElement[];
    buttonsByText(modals[modals.length - 1], '执行诊断')[0].click();
    await flushPromises();
    expect(pipelineApi.getInspection).toHaveBeenCalledWith('7');
    expect(opsApi.executeExperience).toHaveBeenCalledWith({
      experience_id: 1,
      env_ip: '10.0.0.1',
      node_ip: 'node-2',
      inspection_id: '7',
      log_id: '2',
    });
    expect(document.querySelector('.ld-diag-result')?.textContent).toBe('诊断输出');
  });

  it('执行诊断失败时展示错误信息', async () => {
    opsApi.matchExperience.mockImplementation((payload: { description?: string }) => (
      Promise.resolve({ data: payload.description === 'CREATE disk' ? MATCH : [] })
    ));
    opsApi.executeExperience.mockResolvedValue({ success: false, error: '脚本执行失败' });
    await mountAndActivate();
    await flushPromises();
    (document.querySelector('#diag-btn-2') as HTMLButtonElement).click();
    await flushPromises();
    const modals = [...document.querySelectorAll('.n-modal')] as HTMLElement[];
    buttonsByText(modals[modals.length - 1], '执行诊断')[0].click();
    await flushPromises();
    expect(document.querySelector('.ld-diag-error')?.textContent).toBe('脚本执行失败');
  });

  it('返回按钮与刷新按钮行为正确', async () => {
    const w = await mountAndActivate();
    expect(pipelineApi.getInspection).toHaveBeenCalledTimes(1);
    const header = w.find('.ld-header');
    const backInspection = buttonsByText(header.element, '返回巡检详情')[0];
    backInspection.click();
    buttonsByText(header.element, '返回运维页面')[0].click();
    expect(switchPageCalls).toEqual([
      ['inspection-detail', { id: '7' }],
      ['ops', undefined],
    ]);
    opsApi.getInspectionLogs.mockClear();
    buttonsByText(header.element, '刷新')[0].click();
    await flushPromises();
    expect(opsApi.getInspectionLogs).toHaveBeenCalledTimes(4);
  });
});
