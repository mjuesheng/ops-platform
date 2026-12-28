import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import InspectionDetailPage from './InspectionDetailPage.vue';
import type { InspectionConfirmInfo, InspectionItemRow, InspectionItemType } from '../../api/ops';

const pipelineApi = vi.hoisted(() => ({
  getInspection: vi.fn(),
  getInspectionPipelineFailures: vi.fn(),
  getGitlabConfig: vi.fn(),
}));

const opsApi = vi.hoisted(() => ({
  confirmInspection: vi.fn(),
  getInspectionItems: vi.fn(),
  getInspectionItemTypes: vi.fn(),
}));

vi.mock('../../api/pipeline', () => pipelineApi);
vi.mock('../../api/ops', () => opsApi);

const CORE_FILES = [
  { name: 'core.1', path: '/var/core.1', hostname: 'node-a', size: 2048, time: '2026-01-02T01:00:00Z', status: 'ignored' },
  { name: 'core.2', path: '/var/core.2', hostname: 'node-b', size: 1048576, time: '2026-01-02T02:00:00Z', status: 'collected' },
];

const BANNER_DATA = {
  ignored_count: 1,
  banners: [
    { title: 'bad', name: 'banner1', content: '内容1', isIgnored: false },
    { title: 'ignore', name: 'banner2', content: '内容2', isIgnored: true, ignoreReason: '非bug' },
  ],
};

const INFO: InspectionConfirmInfo = {
  id: 117,
  env_ip: '10.0.0.2',
  port: 443,
  env_type: 'HCI',
  status: 'failed',
  create_time: '2026-01-02T03:04:05Z',
  confirmed: 0,
  report: JSON.stringify({ error: 'SSH 连接失败' }),
  fail_ulog: 3,
  total_alert: 2,
  timeout_ulog: 1,
  issue_count: 4,
  collect_logs: [
    { status: 'success', collect_log_date_range: '2026-01-01 ~ 2026-01-02', download_link: 'http://dl/1' },
    { status: 'failed', error_msg: '采集失败：磁盘已满导致无法继续写入日志文件' },
    { status: 'running', process: 60 },
  ],
};

const TYPES: InspectionItemType[] = [
  { code: 'operation_log', name: '操作日志', icon: '📄', description: '操作日志分析', type: 'builtin' },
  { code: 'alert_log', name: '告警日志', icon: '🔔', description: '告警日志分析', type: 'builtin' },
  { code: 'pipeline_check', name: '流水线检查', icon: '🔧', description: '流水线检查描述', type: 'builtin' },
  { code: 'core_file', name: 'Core文件检查', icon: '💾', description: 'core描述', type: 'builtin' },
  { code: 'banner_alert', name: '横幅告警检查', icon: '📢', description: 'banner描述', type: 'builtin' },
  { code: 'process_check', name: '进程检查', icon: '⚙️', description: '进程描述', type: 'script', script_path: '/opt/check.sh', script_params: '--all' },
];

const ITEMS: InspectionItemRow[] = [
  { item_code: 'operation_log', status: 'completed', start_time: '2026-01-02T03:05:00Z' },
  { item_code: 'alert_log', status: 'completed' },
  { item_code: 'pipeline_check', status: 'completed' },
  { item_code: 'core_file', status: 'completed', result_count: 2, result_summary: `已忽略: 1 个\n__CORE_FILES_JSON__:${JSON.stringify(CORE_FILES)}` },
  { item_code: 'banner_alert', status: 'completed', result_count: 2, result_summary: JSON.stringify(BANNER_DATA) },
  {
    item_code: 'process_check',
    status: 'failed',
    result_count: 0,
    result_summary: JSON.stringify({ ok: false }),
    error_msg: '脚本超时',
    start_time: '2026-01-02T03:06:00Z',
  },
];

let wrapper: VueWrapper | undefined;
let toastMock: ReturnType<typeof vi.fn>;
let switchPageCalls: Array<[string, Record<string, string> | undefined]>;
let openIssueDraftMock: ReturnType<typeof vi.fn>;
let confirmMock: ReturnType<typeof vi.fn>;

function setPageParams(params: Record<string, string> | undefined): void {
  window.getPageParams = (pageName?: string) => (pageName === 'inspection-detail' ? params : undefined);
}

async function mountAndActivate(params: Record<string, string> | undefined = { id: '117' }) {
  setPageParams(params);
  wrapper = mount(InspectionDetailPage, { attachTo: document.body });
  window.dispatchEvent(new Event('inspection-detail-activate'));
  await flushPromises();
  await flushPromises();
  return wrapper;
}

function buttonsByText(root: ParentNode, text: string): HTMLButtonElement[] {
  return [...root.querySelectorAll('button')].filter((button) => button.textContent?.trim() === text) as HTMLButtonElement[];
}

function cards(): HTMLElement[] {
  return [...document.querySelectorAll('.insp-item-card')] as HTMLElement[];
}

function cardByName(name: string): HTMLElement {
  const found = cards().find((card) => card.textContent?.includes(name));
  expect(found, `未找到巡检项卡片 ${name}`).toBeTruthy();
  return found as HTMLElement;
}

beforeEach(() => {
  localStorage.clear();
  toastMock = vi.fn();
  switchPageCalls = [];
  openIssueDraftMock = vi.fn();
  confirmMock = vi.fn().mockReturnValue(true);
  window.showToast = toastMock;
  window.switchPage = (page: string, params?: Record<string, string> | null) => {
    switchPageCalls.push([page, params ?? undefined]);
  };
  window.openIssueDraft = openIssueDraftMock;
  window.confirm = confirmMock as unknown as typeof window.confirm;
  pipelineApi.getInspection.mockReset().mockResolvedValue({ ...INFO });
  pipelineApi.getInspectionPipelineFailures.mockReset().mockResolvedValue({ total: 5, data: [] });
  pipelineApi.getGitlabConfig.mockReset().mockResolvedValue({
    base_url: 'http://gitlab.local',
    project: 'team/repo',
    assignee: 'zhangsan',
    labels: ['ops', 'auto'],
  });
  opsApi.getInspectionItemTypes.mockReset().mockResolvedValue({ data: TYPES });
  opsApi.getInspectionItems.mockReset().mockResolvedValue({ data: ITEMS });
  opsApi.confirmInspection.mockReset().mockResolvedValue({ success: true, message: '确认成功' });
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  Reflect.deleteProperty(window, 'getPageParams');
  Reflect.deleteProperty(window, 'showToast');
  Reflect.deleteProperty(window, 'switchPage');
  Reflect.deleteProperty(window, 'openIssueDraft');
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('InspectionDetailPage · 激活与加载', () => {
  it('缺少巡检ID参数时显示空状态且不请求接口', async () => {
    const w = await mountAndActivate({});
    expect(w.find('#insp-detail-items-container').text()).toContain('缺少巡检ID参数');
    expect(pipelineApi.getInspection).not.toHaveBeenCalled();
    expect(opsApi.getInspectionItems).not.toHaveBeenCalled();
    expect(w.find('#insp-confirm-btn').exists()).toBe(false);
  });

  it('激活后加载概览、失败原因、日志采集状态与巡检项卡片', async () => {
    const w = await mountAndActivate();
    expect(pipelineApi.getInspection).toHaveBeenCalledWith('117');
    expect(opsApi.getInspectionItemTypes).toHaveBeenCalledTimes(1);
    expect(opsApi.getInspectionItems).toHaveBeenCalledWith('117');
    expect(pipelineApi.getInspectionPipelineFailures).toHaveBeenCalledWith('117');
    expect(w.find('#insp-detail-id').text()).toBe('117');
    expect(w.find('#insp-detail-env-ip').text()).toBe('10.0.0.2:443');
    expect(w.find('#insp-detail-status').text()).toBe('失败');
    expect(w.find('#insp-detail-type').text()).toBe('HCI');
    expect(w.find('#insp-detail-progress').text()).toBe('5/6');
    expect(w.find('#insp-detail-error-row').exists()).toBe(true);
    expect(w.find('#insp-detail-error').text()).toBe('SSH 连接失败');

    const collectText = w.find('#insp-detail-collect-logs').text();
    expect(collectText).toContain('2026-01-01 ~ 2026-01-02');
    expect(collectText).toContain('✓ 已采集');
    expect(collectText).toContain('下载链接');
    expect(collectText).toContain('✗ 采集失败');
    expect(collectText).toContain('⏳ 采集中 60%');
    expect(collectText).toContain('采集失败：');
    expect(w.find('.insp-collect-link').attributes('href')).toBe('http://dl/1');

    // 分类与合并规则
    const panelTitles = [...document.querySelectorAll('.insp-category-panel h3')].map((el) => el.textContent || '');
    expect(panelTitles.some((t) => t.includes('平台检查'))).toBe(true);
    expect(panelTitles.some((t) => t.includes('服务检查'))).toBe(true);
    expect(panelTitles.some((t) => t.includes('系统检查'))).toBe(true);
    expect(cards()).toHaveLength(5);
    expect(cardByName('日志巡检')).toBeTruthy();
    expect(cardByName('流水线巡检')).toBeTruthy();
    expect(cardByName('Core文件检查')).toBeTruthy();
    expect(cardByName('横幅告警检查')).toBeTruthy();
    expect(cardByName('进程检查')).toBeTruthy();
    // 日志巡检四项统计
    const logCard = cardByName('日志巡检');
    expect(logCard.textContent).toContain('失败:');
    expect(logCard.textContent).toContain('3');
    expect(logCard.textContent).toContain('超时:');
    expect(logCard.textContent).toContain('告警:');
    expect(logCard.textContent).toContain('提单:');
    // 流水线失败用例来自 pipeline-failures total
    const pipelineCard = cardByName('流水线巡检');
    expect(pipelineCard.querySelector('[data-pipeline-fail-count]')?.textContent?.trim()).toBe('5');
    // core 卡片：新 core / 已忽略
    const coreCard = cardByName('Core文件检查');
    expect(coreCard.textContent).toContain('新 core:');
    expect(coreCard.textContent).toContain('1');
    expect(coreCard.textContent).toContain('已忽略:');
    // 脚本失败卡片
    const processCard = cardByName('进程检查');
    expect(processCard.textContent).toContain('失败');
    expect(buttonsByText(processCard, '查看错误')).toHaveLength(1);
    // 详情按钮
    expect(buttonsByText(coreCard, '查看详情')).toHaveLength(1);
  });

  it('已完成状态且无执行记录时，操作日志与告警日志仍合并为日志巡检卡片', async () => {
    pipelineApi.getInspection.mockResolvedValue({ ...INFO, status: 'completed', report: '' });
    opsApi.getInspectionItems.mockResolvedValue({
      data: [{ item_code: 'pipeline_check', status: 'completed' }],
    });
    pipelineApi.getInspectionPipelineFailures.mockResolvedValue({ total: 2 });
    const w = await mountAndActivate();
    expect(w.find('#insp-detail-status').text()).toBe('已完成');
    expect(w.find('#insp-detail-error-row').exists()).toBe(false);
    expect(cards()).toHaveLength(2);
    expect(cardByName('日志巡检')).toBeTruthy();
    expect(w.find('#insp-detail-progress').text()).toBe('1/1');
  });

  it('巡检项加载失败显示错误信息，列表为空显示空状态', async () => {
    opsApi.getInspectionItems.mockRejectedValue(new Error('巡检项异常'));
    const w = await mountAndActivate();
    expect(w.find('#insp-detail-items-container').text()).toContain('加载失败: 巡检项异常');
  });

  it('无巡检项时显示暂无巡检项执行记录', async () => {
    opsApi.getInspectionItemTypes.mockResolvedValue({ data: TYPES });
    opsApi.getInspectionItems.mockResolvedValue({ data: [] });
    const w = await mountAndActivate();
    expect(w.find('#insp-detail-items-container').text()).toContain('暂无巡检项执行记录');
  });
});

describe('InspectionDetailPage · 确认巡检与页头操作', () => {
  it('未确认时可点击，确认成功后重新加载并提示成功', async () => {
    const userEl = document.createElement('div');
    userEl.id = 'current-user-name';
    userEl.textContent = 'tester';
    document.body.appendChild(userEl);
    const w = await mountAndActivate();
    const btn = w.find('#insp-confirm-btn');
    expect(btn.text()).toBe('✓ 确认巡检');
    await btn.trigger('click');
    await flushPromises();
    expect(confirmMock).toHaveBeenCalledWith('确认此巡检记录的问题已处理？');
    expect(opsApi.confirmInspection).toHaveBeenCalledWith('117', 'tester');
    expect(toastMock).toHaveBeenCalledWith('确认成功', 'success');
    expect(pipelineApi.getInspection).toHaveBeenCalledTimes(2);
  });

  it('已确认时按钮禁用且不调用接口；取消确认不调用接口；失败提示失败信息', async () => {
    const w = await mountAndActivate();
    await w.find('#insp-confirm-btn').trigger('click');
    await flushPromises();
    expect(opsApi.confirmInspection).toHaveBeenCalledTimes(1);

    // 取消
    confirmMock.mockReturnValue(false);
    await w.find('#insp-confirm-btn').trigger('click');
    await flushPromises();
    expect(opsApi.confirmInspection).toHaveBeenCalledTimes(1);

    // 接口返回失败
    confirmMock.mockReturnValue(true);
    opsApi.confirmInspection.mockResolvedValue({ success: false, error: '已处理' });
    await w.find('#insp-confirm-btn').trigger('click');
    await flushPromises();
    expect(toastMock).toHaveBeenCalledWith('确认失败: 已处理', 'error');
  });

  it('已确认记录按钮显示已确认并禁用', async () => {
    pipelineApi.getInspection.mockResolvedValue({ ...INFO, confirmed: 1 });
    const w = await mountAndActivate();
    const btn = w.find('#insp-confirm-btn');
    expect(btn.text()).toBe('✓ 已确认');
    expect((btn.element as HTMLButtonElement).disabled).toBe(true);
    (btn.element as HTMLButtonElement).click();
    await flushPromises();
    expect(opsApi.confirmInspection).not.toHaveBeenCalled();
  });

  it('返回运维页面与刷新按钮行为正确', async () => {
    const w = await mountAndActivate();
    const header = w.find('.insp-header');
    buttonsByText(header.element, '返回运维页面')[0].click();
    expect(switchPageCalls).toEqual([['ops', undefined]]);
    opsApi.getInspectionItems.mockClear();
    buttonsByText(header.element, '刷新')[0].click();
    await flushPromises();
    expect(pipelineApi.getInspection).toHaveBeenCalledTimes(2);
    expect(opsApi.getInspectionItems).toHaveBeenCalledWith('117');
  });
});

describe('InspectionDetailPage · 巡检项操作与详情弹窗', () => {
  it('日志巡检与流水线巡检按钮跳转正确', async () => {
    await mountAndActivate();
    buttonsByText(cardByName('日志巡检'), '查看日志')[0].click();
    expect(switchPageCalls).toEqual([['log-detail', { id: '117', item: 'log_inspection' }]]);
    buttonsByText(cardByName('流水线巡检'), '查看流水线')[0].click();
    expect(switchPageCalls[1]).toEqual(['pipeline-inspection', { id: '117' }]);
  });

  it('Core 文件详情弹窗展示文件列表并可提交问题', async () => {
    await mountAndActivate();
    buttonsByText(cardByName('Core文件检查'), '查看详情')[0].click();
    await flushPromises();
    const modal = document.querySelector('.insp-detail-modal') as HTMLElement | null;
    expect(modal, '详情弹窗未打开').toBeTruthy();
    const modalRoot = modal?.closest('.n-modal') || modal;
    const text = (modalRoot as HTMLElement).textContent || '';
    expect(text).toContain('Core文件列表');
    expect(text).toContain('core.1');
    expect(text).toContain('node-a');
    expect(text).toContain('已忽略');
    expect(text).toContain('core.2');
    expect(text).toContain('node-b');
    const submitButtons = buttonsByText(modalRoot as HTMLElement, '提交问题');
    expect(submitButtons).toHaveLength(2);
    submitButtons[0].click();
    await flushPromises();
    expect(pipelineApi.getGitlabConfig).toHaveBeenCalled();
    expect(openIssueDraftMock).toHaveBeenCalledTimes(1);
    const payload = openIssueDraftMock.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      sourceType: 'core_file',
      failureId: '',
      title: '[Core文件] core.1 - 10.0.0.2',
      baseUrl: 'http://gitlab.local',
      project: 'team/repo',
      assignee: 'zhangsan',
      labels: 'ops, auto',
      loadConfig: false,
    });
    expect(String(payload.description)).toContain('- 节点: node-a');
    expect(String(payload.description)).toContain('- 路径: /var/core.1');
    expect(String(payload.description)).toContain('- 大小: 2.0 KB');
  });

  it('横幅告警详情弹窗展示统计与列表，仅未忽略项可提交问题', async () => {
    await mountAndActivate();
    buttonsByText(cardByName('横幅告警检查'), '查看详情')[0].click();
    await flushPromises();
    const modal = document.querySelector('.insp-detail-modal') as HTMLElement | null;
    expect(modal).toBeTruthy();
    const modalRoot = (modal?.closest('.n-modal') || modal) as HTMLElement;
    const text = modalRoot.textContent || '';
    expect(text).toContain('总数');
    expect(text).toContain('忽略');
    expect(text).toContain('有效');
    expect(text).toContain('bad');
    expect(text).toContain('banner1');
    expect(text).toContain('已忽略: 非bug');
    const submitButtons = buttonsByText(modalRoot, '提交问题');
    expect(submitButtons).toHaveLength(1);
    submitButtons[0].click();
    await flushPromises();
    expect(openIssueDraftMock).toHaveBeenCalledTimes(1);
    const payload = openIssueDraftMock.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      sourceType: 'banner_alert',
      title: '[横幅告警] bad - 10.0.0.2',
      loadConfig: false,
    });
    expect(String(payload.description)).toContain('**横幅告警信息**');
    expect(String(payload.description)).toContain('- 内容: 内容1');
    expect(String(payload.description)).toContain('- 名称: banner1');
  });

  it('脚本巡检项失败时弹窗展示错误信息与脚本信息', async () => {
    await mountAndActivate();
    buttonsByText(cardByName('进程检查'), '查看错误')[0].click();
    await flushPromises();
    const modal = document.querySelector('.insp-detail-modal') as HTMLElement | null;
    expect(modal).toBeTruthy();
    const modalText = ((modal?.closest('.n-modal') || modal) as HTMLElement).textContent || '';
    expect(modalText).toContain('错误信息');
    expect(modalText).toContain('脚本超时');
    expect(modalText).toContain('脚本信息');
    expect(modalText).toContain('/opt/check.sh');
    expect(modalText).toContain('--all');
    expect(modalText).toContain('脚本输出');
    expect(modalText).toContain('"ok": false');
  });

  it('脚本执行结果解析失败时按纯文本展示', async () => {
    opsApi.getInspectionItems.mockResolvedValue({
      data: [{ item_code: 'process_check', status: 'failed', result_summary: 'plain output', error_msg: '' }],
    });
    await mountAndActivate();
    buttonsByText(cardByName('进程检查'), '查看错误')[0].click();
    await flushPromises();
    const pre = document.querySelector('.insp-code-pre');
    expect(pre?.textContent).toBe('plain output');
  });

  it('获取 GitLab 配置失败时提示错误且不打开 Issue 弹窗', async () => {
    pipelineApi.getGitlabConfig.mockRejectedValue(new Error('配置异常'));
    await mountAndActivate();
    buttonsByText(cardByName('Core文件检查'), '查看详情')[0].click();
    await flushPromises();
    const modal = document.querySelector('.insp-detail-modal') as HTMLElement | null;
    buttonsByText((modal?.closest('.n-modal') || modal) as HTMLElement, '提交问题')[0].click();
    await flushPromises();
    expect(openIssueDraftMock).not.toHaveBeenCalled();
    expect(toastMock).toHaveBeenCalledWith('获取GitLab配置失败: 配置异常', 'error');
  });

  it('停用事件重置状态，重新激活后重新加载数据', async () => {
    const w = await mountAndActivate();
    expect(w.find('#insp-detail-id').text()).toBe('117');
    window.dispatchEvent(new Event('inspection-detail-deactivate'));
    await flushPromises();
    expect(w.find('#insp-detail-id').text()).toBe('-');
    expect(w.find('#insp-detail-items-container').text()).toContain('加载中');
    window.dispatchEvent(new Event('inspection-detail-activate'));
    await flushPromises();
    await flushPromises();
    expect(pipelineApi.getInspection).toHaveBeenCalledTimes(2);
    expect(opsApi.getInspectionItems).toHaveBeenCalledTimes(2);
    expect(w.find('#insp-detail-id').text()).toBe('117');
  });
});
