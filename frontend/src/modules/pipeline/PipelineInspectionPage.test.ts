import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import PipelineInspectionPage from './PipelineInspectionPage.vue';

const api = vi.hoisted(() => ({
  getInspection: vi.fn(),
  getInspectionPipelineFailures: vi.fn(),
  getInspectionAnalyzeStatus: vi.fn(),
  getInspectionAiAnalysis: vi.fn(),
  analyzeInspectionFailures: vi.fn(),
}));

vi.mock('../../api/pipeline', () => api);

const INSPECTION = {
  id: 42,
  env_ip: '10.0.0.1',
  port: 8443,
  env_type: 'HCI',
  start_time: '2026-01-02T03:04:05Z',
  inspect_end_date: '2026-01-02T04:04:05Z',
  end_time: '2026-01-02T05:04:05Z',
};

const LONG_REASON = `${'长原因'.repeat(20)}超时`;
const ROWS = [
  {
    id: 'r1',
    pipeline_id: 'p-1',
    pipeline_name: 'BetaSuite',
    real_case_name: '用例 A (linux)',
    case_name: 'case_a',
    failure_reason: LONG_REASON,
    failure_count: 5,
    last_occurrence: '2026-01-02T03:04:05Z',
    test_result: 'auto_failed',
    failure_type: '产品bug',
    handle_result: 'waiting_bug_to_fixed',
  },
  {
    id: 'r2',
    pipeline_id: 'p-2',
    pipeline_name: 'AlphaSuite',
    case_name: 'case_b',
    failure_reason: '环境故障导致失败',
    failure_count: 12,
    last_occurrence: 'not-a-date',
    test_result: 'block',
    failure_type: '环境故障',
    process_status: '处理中',
  },
  {
    id: 'tmp-1',
    pipeline_id: 'p-3',
    pipeline_name: 'GammaSuite',
    case_name: 'case_c',
    failure_reason: '',
    failure_count: 3,
    test_result: 'debug_successed',
    failure_type: '',
    handle_result: 'custom_value',
  },
];

const AI_ROW = {
  case_name: '用例AI',
  failure_count: 2,
  fix_status: 'fixed',
  analysis_status: 'failed',
  error_msg: 'boom',
  failure_reason: 'AI 原因',
  suspected_root_cause: '根因X',
  error_type: 'AssertionError',
  test_file: 'tests/test_x.py',
  last_step_line: 42,
  last_step_desc: '断言失败',
  test_method: 'test_x',
  fix_commit: 'abcdef123456',
  fix_commit_message: '修复说明',
  fix_author: '张三',
  fix_date: '2026-01-02T03:04:05Z',
  test_repo: '仓库名',
  test_branch: 'main',
  analysis_time: '2026-01-03T03:04:05Z',
};

let wrapper: VueWrapper | undefined;
let toastMock: ReturnType<typeof vi.fn>;
let switchPageCalls: Array<[string, Record<string, string> | undefined]>;

function setPageParams(params: Record<string, string> | undefined): void {
  window.getPageParams = (pageName?: string) => (pageName === 'pipeline-inspection' ? params : undefined);
}

async function mountAndActivate(params: Record<string, string> | undefined = { id: '42' }) {
  setPageParams(params);
  wrapper = mount(PipelineInspectionPage, { attachTo: document.body });
  window.dispatchEvent(new Event('pipeline-inspection-activate'));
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

async function openFilter(label: string): Promise<HTMLElement> {
  headerFilterButton(label).click();
  await flushPromises();
  const menu = document.querySelector('.pi-filter-menu') as HTMLElement | null;
  expect(menu, '筛选弹层未打开').toBeTruthy();
  return menu as HTMLElement;
}

beforeEach(() => {
  localStorage.clear();
  toastMock = vi.fn();
  switchPageCalls = [];
  window.showToast = toastMock;
  window.switchPage = (page: string, params?: Record<string, string> | null) => {
    switchPageCalls.push([page, params ?? undefined]);
  };
  api.getInspection.mockReset().mockResolvedValue(INSPECTION);
  api.getInspectionPipelineFailures.mockReset().mockResolvedValue({ data: ROWS, inspection: INSPECTION });
  api.getInspectionAnalyzeStatus.mockReset().mockResolvedValue({ running: false });
  api.getInspectionAiAnalysis.mockReset().mockResolvedValue({ data: [AI_ROW] });
  api.analyzeInspectionFailures.mockReset().mockResolvedValue({ analyzed: 1, skipped: 0, failed: 0, total: 1 });
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.useRealTimers();
  Reflect.deleteProperty(window, 'getPageParams');
  Reflect.deleteProperty(window, 'showToast');
  Reflect.deleteProperty(window, 'switchPage');
  Reflect.deleteProperty(window, 'openClassifyModal');
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('PipelineInspectionPage · 激活与加载', () => {
  it('激活后加载巡检信息与失败列表，按失败次数降序渲染并显示截断/标签/计数', async () => {
    const w = await mountAndActivate();
    expect(api.getInspection).toHaveBeenCalledWith('42');
    expect(api.getInspectionPipelineFailures).toHaveBeenCalledWith('42');
    expect(w.find('#pipeline-insp-id').text()).toBe('42');
    expect(w.find('#pipeline-insp-env-ip').text()).toBe('10.0.0.1:8443');
    expect(w.find('#pipeline-insp-type').text()).toBe('HCI');
    const start = new Date(INSPECTION.start_time).toLocaleString('zh-CN');
    const end = new Date(INSPECTION.inspect_end_date).toLocaleString('zh-CN');
    expect(w.find('#pipeline-insp-range').text()).toBe(`${start} ~ ${end}`);
    expect(w.find('#pipeline-insp-count').text()).toBe('共 3 条');
    for (const label of ['测试套名称', '用例名称', '失败原因', '失败次数', '构建创建时间', '测试结果', '失败分类', '处理结果', '操作']) {
      expect(w.text()).toContain(label);
    }

    const rows = rowsInTable();
    expect(rows).toHaveLength(3);
    // 初始 sortColumn=failure_count, sortDirection=desc：r2(12) > r1(5) > tmp-1(3)
    expect(rows[0].textContent).toContain('AlphaSuite');
    expect(rows[0].textContent).toContain('case_b');
    expect(rows[0].textContent).toContain('12');
    expect(rows[0].textContent).toContain('阻塞');
    expect(rows[0].textContent).toContain('环境故障');
    expect(rows[0].textContent).toContain('处理中');
    expect(rows[0].textContent).not.toContain('2026-01-02');
    expect(rows[1].textContent).toContain('用例 A (linux)');
    expect(rows[1].textContent).toContain('产品bug');
    expect(rows[1].textContent).toContain('等待bug解决');
    expect(rows[1].textContent).toContain('自动化失败');
    expect(rows[1].textContent).toContain(`${LONG_REASON.substring(0, 50)}...`);
    expect(rows[2].textContent).toContain('GammaSuite');
    expect(rows[2].textContent).toContain('调试成功');
    expect(rows[2].textContent).toContain('待确认');
    expect(rows[2].textContent).toContain('custom_value');
    // 失败原因单元格超过 50 字被截断且带 title 原文
    const reasonCell = rows[1].querySelector('.pi-reason') as HTMLElement;
    expect(reasonCell.getAttribute('title')).toBe(LONG_REASON);
    // 失败原因为空显示 '-'
    expect((rows[2].querySelector('.pi-reason') as HTMLElement).textContent).toBe('-');

    // tmp- 前缀记录「分类」按钮禁用并带提示
    const tmpButtons = [...rows[2].querySelectorAll('button')] as HTMLButtonElement[];
    const classifyBtn = tmpButtons.find((b) => b.textContent?.trim() === '分类') as HTMLButtonElement;
    expect(classifyBtn.hasAttribute('disabled')).toBe(true);
    expect(classifyBtn.getAttribute('title')).toBe('无失败分类记录，请到测试套-失败分析页面创建');
    // 正常记录按钮可点
    const okBtns = [...rows[0].querySelectorAll('button')] as HTMLButtonElement[];
    const okClassify = okBtns.find((b) => b.textContent?.trim() === '分类') as HTMLButtonElement;
    expect(okClassify.hasAttribute('disabled')).toBe(false);
  });

  it('缺少巡检 ID 参数时显示空状态且不请求接口', async () => {
    const w = await mountAndActivate({});
    expect(w.find('#pipeline-insp-table-container').text()).toContain('缺少巡检ID参数');
    expect(api.getInspection).not.toHaveBeenCalled();
    expect(api.getInspectionPipelineFailures).not.toHaveBeenCalled();
    expect(w.find('#pipeline-insp-count').text()).toBe('共 0 条');
  });

  it('未找到巡检记录时显示提示与返回按钮，点击返回巡检详情', async () => {
    api.getInspectionPipelineFailures.mockResolvedValue({ data: [], inspection: null });
    const w = await mountAndActivate();
    const notFound = w.find('.pi-notfound');
    expect(notFound.exists()).toBe(true);
    expect(notFound.text()).toContain('未找到 ID 为');
    expect(notFound.text()).toContain('42');
    expect(notFound.text()).toContain('请从运维-巡检历史的"查看"按钮进入');
    expect(w.find('#pipeline-insp-count').text()).toBe('共 0 条');
    const backBtn = notFound.find('button');
    expect(backBtn.text()).toContain('返回巡检详情');
    await backBtn.trigger('click');
    expect(switchPageCalls).toEqual([['inspection-detail', { id: '42' }]]);
  });

  it('列表加载失败显示「加载失败」，巡检信息加载失败给出 toast 反馈', async () => {
    api.getInspection.mockRejectedValue(new Error('巡检接口异常'));
    api.getInspectionPipelineFailures.mockRejectedValue(new Error('列表异常'));
    const w = await mountAndActivate();
    expect(w.find('#pipeline-insp-table-container').text()).toContain('加载失败');
    expect(toastMock).toHaveBeenCalledWith('加载巡检信息失败: 巡检接口异常', 'error');
  });
});

describe('PipelineInspectionPage · 搜索、筛选与清除', () => {
  it('搜索框回车立即过滤、更新计数并显示清除筛选按钮，清除后恢复', async () => {
    const w = await mountAndActivate();
    const input = w.find('.pi-search-wrap input');
    await input.setValue('alpha');
    await w.find('.pi-search-wrap').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(w.find('#pipeline-insp-count').text()).toBe('共 1 条');
    const rows = rowsInTable();
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('AlphaSuite');

    const clearButtons = buttonsByText(w.element, '清除筛选 (1)');
    expect(clearButtons).toHaveLength(1);
    clearButtons[0].click();
    await flushPromises();
    expect(rowsInTable()).toHaveLength(3);
    expect(w.find('#pipeline-insp-count').text()).toBe('共 3 条');
    expect(buttonsByText(w.element, '清除筛选 (1)')).toHaveLength(0);
    expect(buttonsByText(w.element, '清除筛选')).toHaveLength(0);
    expect((w.find('.pi-search-wrap input').element as HTMLInputElement).value).toBe('');
  });

  it('文本列筛选：输入回车应用筛选并生成 chip，点击 chip 移除该列筛选', async () => {
    const w = await mountAndActivate();
    const menu = await openFilter('失败原因');
    const input = menu.querySelector('input') as HTMLInputElement;
    input.value = '环境故障';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushPromises();
    expect(rowsInTable()).toHaveLength(1);
    expect(rowsInTable()[0].textContent).toContain('AlphaSuite');
    expect(w.find('#pipeline-insp-count').text()).toBe('共 1 条');
    const chip = w.find('.pi-chip');
    expect(chip.text()).toContain('失败原因：环境故障');
    expect(buttonsByText(w.element, '清除筛选 (1)')).toHaveLength(1);

    await chip.trigger('click');
    await flushPromises();
    expect(rowsInTable()).toHaveLength(3);
    expect(w.find('#pipeline-insp-count').text()).toBe('共 3 条');
    expect(w.find('.pi-chip').exists()).toBe(false);
  });

  it('选择列筛选：多选「阻塞」后按测试结果过滤并显示中文标签 chip', async () => {
    const w = await mountAndActivate();
    const menu = await openFilter('测试结果');
    const checkboxes = [...menu.querySelectorAll('[role="checkbox"]')] as HTMLElement[];
    // 选项顺序：全部、自动化失败、阻塞、调试成功
    expect(checkboxes).toHaveLength(4);
    checkboxes[2].click();
    await flushPromises();
    expect(rowsInTable()).toHaveLength(1);
    expect(rowsInTable()[0].textContent).toContain('AlphaSuite');
    expect(w.find('#pipeline-insp-count').text()).toBe('共 1 条');
    expect(w.find('.pi-chip').text()).toContain('测试结果：阻塞');
  });
});

describe('PipelineInspectionPage · 操作按钮', () => {
  it('点击详情跳转 pipeline-detail，分类按钮调用 openClassifyModal 或提示未加载', async () => {
    await mountAndActivate();
    const rows = rowsInTable();
    const detailBtn = buttonsByText(rows[0], '详情')[0];
    detailBtn.click();
    expect(switchPageCalls).toEqual([[
      'pipeline-detail',
      {
        pipeline_id: 'p-2',
        case_filter: 'case_b',
        reason_filter: '环境故障导致失败',
        from_failure: '1',
      },
    ]]);

    const classifyBtn = buttonsByText(rows[0], '分类')[0];
    classifyBtn.click();
    await flushPromises();
    expect(toastMock).toHaveBeenCalledWith('分类函数未加载', 'info');

    const openClassifyModal = vi.fn();
    window.openClassifyModal = openClassifyModal;
    classifyBtn.click();
    await flushPromises();
    expect(openClassifyModal).toHaveBeenCalledWith('r2', '环境故障', '处理中', expect.objectContaining({ id: 'r2' }));
  });

  it('返回巡检详情与刷新按钮可用', async () => {
    const w = await mountAndActivate();
    const headerButtons = [...w.find('.pi-actions').element.querySelectorAll('button')] as HTMLButtonElement[];
    const backBtn = headerButtons.find((b) => b.textContent?.includes('返回巡检详情')) as HTMLButtonElement;
    const refreshBtn = headerButtons.find((b) => b.textContent?.includes('刷新')) as HTMLButtonElement;
    backBtn.click();
    expect(switchPageCalls).toEqual([['inspection-detail', { id: '42' }]]);
    expect(api.getInspection).toHaveBeenCalledTimes(1);
    refreshBtn.click();
    await flushPromises();
    expect(api.getInspection).toHaveBeenCalledTimes(2);
    expect(api.getInspectionPipelineFailures).toHaveBeenCalledTimes(2);
  });

  it('重新分析传 force=true、AI 分析失败传 false，完成后提示并重新加载', async () => {
    api.analyzeInspectionFailures.mockResolvedValue({ analyzed: 1, skipped: 0, failed: 1, total: 2 });
    const w = await mountAndActivate();
    await w.find('#pipeline-insp-tab-ai').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(api.getInspectionAnalyzeStatus).toHaveBeenCalledWith('42');
    expect(api.getInspectionAiAnalysis).toHaveBeenCalledWith('42');

    const aiContainer = w.find('#pipeline-insp-ai-container');
    expect(aiContainer.text()).toContain('用例AI');
    expect(aiContainer.text()).toContain('失败 2 次');
    expect(aiContainer.text()).toContain('已修复');
    expect(aiContainer.text()).toContain('分析失败');
    expect(aiContainer.text()).toContain('根因X');
    expect(aiContainer.text()).toContain('AssertionError');
    expect(aiContainer.text()).toContain('tests/test_x.py:42');
    expect(aiContainer.text()).toContain('断言失败');
    expect(aiContainer.text()).toContain('test_x');
    expect(aiContainer.text()).toContain('abcdef12');
    expect(aiContainer.text()).toContain('修复说明');
    expect(aiContainer.text()).toContain('张三');
    expect(aiContainer.text()).toContain('仓库名');
    expect(aiContainer.text()).toContain('main');
    expect(aiContainer.text()).toContain('分析时间:');
    expect(aiContainer.text()).toContain('错误: boom');
    expect(aiContainer.text()).toContain('共 1 条');

    const retryBtn = buttonsByText(aiContainer.element, '重新分析')[0];
    retryBtn.click();
    await flushPromises();
    await flushPromises();
    expect(api.analyzeInspectionFailures).toHaveBeenLastCalledWith('42', true);
    expect(toastMock).toHaveBeenCalledWith(
      '分析完成: 新增 1，跳过 0，失败 1，共 2 组',
      'warn',
    );
    expect(api.getInspectionAiAnalysis).toHaveBeenCalledTimes(2);

    const triggerBtn = buttonsByText(aiContainer.element, 'AI 分析失败')[0];
    triggerBtn.click();
    await flushPromises();
    await flushPromises();
    expect(api.analyzeInspectionFailures).toHaveBeenLastCalledWith('42', false);
  });

  it('AI 分析为空显示空状态并可触发分析', async () => {
    api.getInspectionAiAnalysis.mockResolvedValue({ data: [] });
    const w = await mountAndActivate();
    await w.find('#pipeline-insp-tab-ai').trigger('click');
    await flushPromises();
    await flushPromises();
    const aiContainer = w.find('#pipeline-insp-ai-container');
    expect(aiContainer.text()).toContain('暂无 AI 分析结果');
    const btn = buttonsByText(aiContainer.element, 'AI 分析失败')[0];
    expect(btn).toBeTruthy();
    btn.click();
    await flushPromises();
    await flushPromises();
    expect(api.analyzeInspectionFailures).toHaveBeenCalledWith('42', false);
    expect(toastMock).toHaveBeenCalledWith('分析完成: 新增 1，跳过 0，失败 0，共 1 组', 'success');
  });
});

describe('PipelineInspectionPage · AI 分析进度与轮询', () => {
  it('AI 页签初始隐藏；后台运行中进入进度视图，轮询结束拉取结果并提示完成', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const startedAt = new Date(Date.now() - 5000).toISOString();
    api.getInspectionAnalyzeStatus
      .mockResolvedValueOnce({
        running: true,
        progress: {
          analyzed: 1,
          skipped: 0,
          failed: 0,
          total: 4,
          startedAt,
          currentGroups: [{ step: 'llm', stepStatus: 'start', case_name: '用例AI' }],
        },
      })
      .mockResolvedValueOnce({ running: false });
    const w = await mountAndActivate();
    expect(w.find('#pipeline-insp-panel-ai').attributes('style')).toContain('display: none');

    await w.find('#pipeline-insp-tab-ai').trigger('click');
    await flushPromises();
    await flushPromises();
    const aiContainer = w.find('#pipeline-insp-ai-container');
    expect(aiContainer.text()).toContain('分析中');
    expect(aiContainer.text()).toContain('25%');
    expect(aiContainer.text()).toContain('新增 1，跳过 0，失败 0');
    expect(aiContainer.text()).toContain('LLM 分析根因');
    expect(aiContainer.text()).toContain('用例AI');
    expect(aiContainer.text()).toContain('已耗时');
    expect(api.getInspectionAiAnalysis).not.toHaveBeenCalled();

    vi.advanceTimersByTime(2000);
    await flushPromises();
    await flushPromises();
    expect(api.getInspectionAnalyzeStatus).toHaveBeenCalledTimes(2);
    expect(api.getInspectionAiAnalysis).toHaveBeenCalledTimes(1);
    expect(toastMock).toHaveBeenCalledWith('AI 分析完成', 'success');
    expect(w.find('#pipeline-insp-ai-container').text()).toContain('用例AI');
  });

  it('后台已在运行（already_running）时进入进度视图并保持轮询，切换失败用例页签停止轮询', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const startedAt = new Date(Date.now() - 1000).toISOString();
    api.getInspectionAnalyzeStatus.mockResolvedValue({
      running: true,
      progress: {
        analyzed: 0,
        skipped: 0,
        failed: 0,
        total: 2,
        startedAt,
        currentGroups: [{ step: 'crh_log', stepStatus: 'start', signature: 'sig-1' }],
      },
    });
    const w = await mountAndActivate();
    await w.find('#pipeline-insp-tab-ai').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(api.getInspectionAnalyzeStatus).toHaveBeenCalledTimes(1);
    expect(w.find('#pipeline-insp-ai-container').text()).toContain('0%');
    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(api.getInspectionAnalyzeStatus).toHaveBeenCalledTimes(2);

    await w.find('#pipeline-insp-tab-failures').trigger('click');
    await flushPromises();
    vi.advanceTimersByTime(4000);
    await flushPromises();
    expect(api.getInspectionAnalyzeStatus).toHaveBeenCalledTimes(2);
  });

  it('组件卸载后清理轮询定时器', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    api.getInspectionAnalyzeStatus.mockResolvedValue({
      running: true,
      progress: { analyzed: 0, skipped: 0, failed: 0, total: 2, startedAt: new Date().toISOString(), currentGroups: [] },
    });
    const w = await mountAndActivate();
    await w.find('#pipeline-insp-tab-ai').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(api.getInspectionAnalyzeStatus).toHaveBeenCalledTimes(1);
    w.unmount();
    wrapper = undefined;
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(api.getInspectionAnalyzeStatus).toHaveBeenCalledTimes(1);
  });

  it('切换巡检后忽略上一巡检的过期 AI 轮询结果', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    api.getInspectionAnalyzeStatus
      .mockResolvedValueOnce({
        running: true,
        progress: {
          analyzed: 0,
          skipped: 0,
          failed: 0,
          total: 2,
          startedAt: new Date().toISOString(),
          currentGroups: [],
        },
      })
      .mockResolvedValueOnce({ running: false });
    let resolveAi!: (value: unknown) => void;
    const aiPromise = new Promise((resolve) => {
      resolveAi = resolve;
    });
    api.getInspectionAiAnalysis.mockReturnValueOnce(aiPromise);
    const w = await mountAndActivate();
    await w.find('#pipeline-insp-tab-ai').trigger('click');
    await flushPromises();
    await flushPromises();
    vi.advanceTimersByTime(2000);
    await flushPromises();
    await flushPromises();
    expect(api.getInspectionAiAnalysis).toHaveBeenCalledWith('42');

    window.dispatchEvent(new Event('pipeline-inspection-deactivate'));
    await flushPromises();
    setPageParams({ id: '77' });
    api.getInspection.mockResolvedValueOnce({ ...INSPECTION, id: 77 });
    window.dispatchEvent(new Event('pipeline-inspection-activate'));
    await flushPromises();
    await flushPromises();

    resolveAi({ data: [AI_ROW] });
    await flushPromises();
    await flushPromises();
    expect(toastMock).not.toHaveBeenCalledWith('AI 分析完成', 'success');
    expect(w.find('#pipeline-insp-ai-container').text()).not.toContain('用例AI');
  });

  it('轮询回调慢于 2 秒时不重入，不会重复拉取或重复提示', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const progress = {
      analyzed: 0,
      skipped: 0,
      failed: 0,
      total: 2,
      startedAt: new Date().toISOString(),
      currentGroups: [],
    };
    let resolveStatus!: (value: unknown) => void;
    const statusPromise = new Promise((resolve) => {
      resolveStatus = resolve;
    });
    api.getInspectionAnalyzeStatus
      .mockResolvedValueOnce({ running: true, progress })
      .mockReturnValueOnce(statusPromise)
      .mockResolvedValueOnce({ running: false });
    const w = await mountAndActivate();
    await w.find('#pipeline-insp-tab-ai').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(api.getInspectionAnalyzeStatus).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(api.getInspectionAnalyzeStatus).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(api.getInspectionAnalyzeStatus).toHaveBeenCalledTimes(2);

    resolveStatus({ running: false });
    await flushPromises();
    await flushPromises();
    expect(api.getInspectionAiAnalysis).toHaveBeenCalledTimes(1);
    expect(toastMock).toHaveBeenCalledTimes(1);
    expect(toastMock).toHaveBeenCalledWith('AI 分析完成', 'success');

    vi.advanceTimersByTime(4000);
    await flushPromises();
    expect(api.getInspectionAnalyzeStatus).toHaveBeenCalledTimes(2);
    expect(api.getInspectionAiAnalysis).toHaveBeenCalledTimes(1);
    expect(toastMock).toHaveBeenCalledTimes(1);
  });
});

describe('PipelineInspectionPage · 生命周期与清理', () => {
  it('页面容器不在 #page-cache 内时挂载自动激活，卸载后不再响应激活事件', async () => {
    const holder = document.createElement('div');
    holder.id = 'page-pipeline-inspection';
    document.body.appendChild(holder);
    setPageParams({ id: '42' });
    wrapper = mount(PipelineInspectionPage, { attachTo: holder });
    await flushPromises();
    await flushPromises();
    expect(api.getInspection).toHaveBeenCalledTimes(1);
    expect(api.getInspectionPipelineFailures).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    wrapper = undefined;
    window.dispatchEvent(new Event('pipeline-inspection-activate'));
    await flushPromises();
    expect(api.getInspection).toHaveBeenCalledTimes(1);
  });

  it('页面容器在 #page-cache 内时不自动激活，等待激活事件', async () => {
    const cache = document.createElement('div');
    cache.id = 'page-cache';
    const holder = document.createElement('div');
    holder.id = 'page-pipeline-inspection';
    cache.appendChild(holder);
    document.body.appendChild(cache);
    setPageParams({ id: '42' });
    wrapper = mount(PipelineInspectionPage, { attachTo: holder });
    await flushPromises();
    expect(api.getInspection).not.toHaveBeenCalled();
    expect(api.getInspectionPipelineFailures).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pipeline-inspection-activate'));
    await flushPromises();
    await flushPromises();
    expect(api.getInspection).toHaveBeenCalledWith('42');
    expect(api.getInspectionPipelineFailures).toHaveBeenCalledWith('42');
  });

  it('收到停用事件后重置状态与数据，再次激活重新读取参数并加载', async () => {
    const w = await mountAndActivate({ id: '42' });
    expect(w.find('#pipeline-insp-count').text()).toBe('共 3 条');
    window.dispatchEvent(new Event('pipeline-inspection-deactivate'));
    await flushPromises();
    expect(w.find('#pipeline-insp-count').text()).toBe('共 0 条');
    expect(w.find('#pipeline-insp-id').text()).toBe('-');
    expect(rowsInTable()).toHaveLength(0);

    setPageParams({ id: '77' });
    api.getInspection.mockResolvedValueOnce({ ...INSPECTION, id: 77 });
    window.dispatchEvent(new Event('pipeline-inspection-activate'));
    await flushPromises();
    await flushPromises();
    expect(api.getInspection).toHaveBeenLastCalledWith('77');
    expect(api.getInspectionPipelineFailures).toHaveBeenLastCalledWith('77');
    expect(w.find('#pipeline-insp-id').text()).toBe('77');
    expect(w.find('#pipeline-insp-count').text()).toBe('共 3 条');
  });
});
