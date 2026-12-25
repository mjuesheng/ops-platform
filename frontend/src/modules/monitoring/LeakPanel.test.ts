import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const messageMock = vi.hoisted(() => ({
  warning: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { createNaiveUiMock } = await import('./leakTestHelpers');
  return createNaiveUiMock(messageMock);
});

vi.mock('../../api/monitor', () => ({
  getLeakList: vi.fn(),
  getMonitorList: vi.fn(),
  getNodeProcessCount: vi.fn(),
  getResourceLeakCheck: vi.fn(),
  getLeakExcludedProcesses: vi.fn(),
  getAllPrometheusProcesses: vi.fn(),
  addLeakExcludedProcess: vi.fn(),
  removeLeakExcludedProcess: vi.fn(),
  getLeakKnownAnnotations: vi.fn(),
  addLeakKnownAnnotation: vi.fn(),
  removeLeakKnownAnnotation: vi.fn(),
}));

import LeakPanel from './LeakPanel.vue';
import LeakExcludeModal from './LeakExcludeModal.vue';
import LeakKnownModal from './LeakKnownModal.vue';
import {
  addLeakExcludedProcess,
  addLeakKnownAnnotation,
  getAllPrometheusProcesses,
  getLeakExcludedProcesses,
  getLeakKnownAnnotations,
  getLeakList,
  getMonitorList,
  getNodeProcessCount,
  getResourceLeakCheck,
  removeLeakExcludedProcess,
  removeLeakKnownAnnotation,
} from '../../api/monitor';
import type { CodeResult, LeakCluster, LeakIssuePayload, LeakProcess } from '../../api/monitor';

const mockGetLeakList = vi.mocked(getLeakList);
const mockGetMonitorList = vi.mocked(getMonitorList);
const mockGetNodeProcessCount = vi.mocked(getNodeProcessCount);
const mockGetResourceLeakCheck = vi.mocked(getResourceLeakCheck);
const mockGetExcluded = vi.mocked(getLeakExcludedProcesses);
const mockGetProcesses = vi.mocked(getAllPrometheusProcesses);
const mockAddExcluded = vi.mocked(addLeakExcludedProcess);
const mockRemoveExcluded = vi.mocked(removeLeakExcludedProcess);
const mockGetKnown = vi.mocked(getLeakKnownAnnotations);
const mockAddKnown = vi.mocked(addLeakKnownAnnotation);
const mockRemoveKnown = vi.mocked(removeLeakKnownAnnotation);

function leakProc(over: Partial<LeakProcess> = {}): LeakProcess {
  return {
    process: 'G2H',
    type: 'memory',
    r_value: 0.95,
    is_leak: true,
    analysis: '增长明显',
    ...over,
  };
}

const KNOWN_PROC: LeakProcess = leakProc({
  process: 'G2H',
  is_known: true,
  known_reason: '已知原因',
  known_td_id: 'TD-1',
});

const NEW_PROC: LeakProcess = leakProc({
  process: 'G2H-2',
  type: 'handle',
  r_value: 0.87,
  is_known: false,
  analysis: '',
});

const OK_PROC: LeakProcess = leakProc({
  process: 'node_exporter',
  type: 'memory',
  r_value: 0.1,
  is_leak: false,
  analysis: '',
});

const LEAK_CLUSTER: LeakCluster = {
  cluster_ip: '10.0.0.1',
  run_at: '2026-01-01 10:00:00',
  run_type: 1,
  days: 7,
  time_range: '近7天',
  from_ts: '1700000000000',
  to_ts: '1700604800000',
  product: 'hci',
  monitor_enabled: true,
  env_exists: true,
  total_process_count: 20,
  leak_count: 2,
  has_leak: true,
  all_nodes: {
    '10.0.0.11': [KNOWN_PROC, NEW_PROC, OK_PROC],
    '10.0.0.12': [OK_PROC],
  },
};

const NORMAL_CLUSTER: LeakCluster = {
  cluster_ip: '10.0.0.2',
  run_at: '2026-01-01 11:00:00',
  run_type: 0,
  days: 3,
  product: 'acg',
  version: '2.0',
  monitor_enabled: false,
  env_exists: true,
  total_process_count: 10,
  leak_count: 0,
  has_leak: false,
  all_nodes: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetLeakList.mockResolvedValue({ code: 0, data: [] });
  mockGetMonitorList.mockResolvedValue({ code: 0, data: [] });
  mockGetNodeProcessCount.mockResolvedValue({ code: 0, data: { process_count: 12 } });
  mockGetResourceLeakCheck.mockResolvedValue({ code: 0 });
  mockGetExcluded.mockResolvedValue({ code: 0, data: [] });
  mockGetProcesses.mockResolvedValue({ code: 0, data: ['G2H', 'node_exporter'] });
  mockAddExcluded.mockResolvedValue({ code: 0 });
  mockRemoveExcluded.mockResolvedValue({ code: 0 });
  mockGetKnown.mockResolvedValue({ code: 0, data: [] });
  mockAddKnown.mockResolvedValue({ code: 0 });
  mockRemoveKnown.mockResolvedValue({ code: 0 });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete window._openLeakIssueModal;
});

async function mountPanel() {
  const wrapper = mount(LeakPanel);
  await flushPromises();
  return wrapper;
}

function toggleOnlyLeak(wrapper: Awaited<ReturnType<typeof mountPanel>>, checked: boolean) {
  const input = wrapper.find('#leak-only-toggle input');
  (input.element as HTMLInputElement).checked = checked;
  return input.trigger('change');
}

describe('LeakPanel · 初始加载与错误', () => {
  it('初始显示加载中，空数据时显示空态并回退到监控清单填充集群下拉', async () => {
    let resolveList: ((value: CodeResult<LeakCluster[]>) => void) | undefined;
    mockGetLeakList.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    const w = mount(LeakPanel);
    expect(w.find('.leak-loading').text()).toBe('加载中...');
    expect(w.find('#leak-list-section').text()).toContain('加载中...');
    expect(mockGetLeakList).toHaveBeenCalledWith({
      clusterIp: '',
      type: 'all',
      threshold: 0.9,
      annualRise: 0.5,
      totalRise: 0.05,
    });

    resolveList?.({ code: 0, data: [] });
    await flushPromises();
    expect(w.find('#leak-list-section').text()).toContain('暂无检测记录');
    expect(w.find('#leak-list-section').text()).toContain('点击「检测」发起资源泄露分析');
    expect(w.find('#leak-detail-section').text()).toContain('点击左侧集群查看详情');
    expect(mockGetMonitorList).toHaveBeenCalledTimes(1);
  });

  it('列表接口异常、失败码与无消息失败码显示对应「加载失败」文案', async () => {
    mockGetLeakList.mockRejectedValueOnce(new Error('boom'));
    const w1 = await mountPanel();
    expect(w1.find('.leak-list-error').text()).toBe('加载失败: boom');
    w1.unmount();

    mockGetLeakList.mockResolvedValueOnce({ code: -1, msg: '服务异常' });
    const w2 = await mountPanel();
    expect(w2.find('.leak-list-error').text()).toBe('加载失败: 服务异常');
    w2.unmount();

    mockGetLeakList.mockResolvedValueOnce({ code: -1 });
    const w3 = await mountPanel();
    expect(w3.find('.leak-list-error').text()).toBe('加载失败: 接口暂不可用');
    w3.unmount();
  });

  it('监控清单获取失败时提示并显示「暂无可检测环境」占位', async () => {
    mockGetMonitorList.mockRejectedValue(new Error('网络错误'));
    const w = await mountPanel();
    expect(messageMock.warning).toHaveBeenCalledWith('获取可检测集群失败: 网络错误');
    expect(w.find('#leak-cluster-select').text()).toContain('暂无可检测环境');
    expect((w.find('#leak-cluster-select').element as HTMLSelectElement).value).toBe('');
  });

  it('监控清单中仅取含 monitor_nodes 的 cluster_ip 填充可选集群并默认选中首个', async () => {
    mockGetMonitorList.mockResolvedValue({
      code: 0,
      data: [
        { cluster_ip: '10.0.0.9', monitor_nodes: '{"nodes":{"10.0.0.91":{"nodeExporter":"up"}}}' },
        { cluster_ip: '10.0.0.8', monitor_nodes: '' },
        { cluster_ip: '10.0.0.7', monitor_nodes: { nodes: { '10.0.0.71': { nodeExporter: 'up' } } } },
        { cluster_ip: '10.0.0.9', monitor_nodes: '{"nodes":{"10.0.0.91":{}}}' },
      ],
    });
    const w = await mountPanel();
    const select = w.find('#leak-cluster-select');
    expect(select.text()).toContain('10.0.0.9');
    expect(select.text()).toContain('10.0.0.7');
    expect(select.text()).not.toContain('10.0.0.8');
    expect((select.element as HTMLSelectElement).value).toBe('10.0.0.9');
  });
});

describe('LeakPanel · 列表与筛选', () => {
  it('有数据时渲染统计条、集群列表项、选中态与节点详情', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [NORMAL_CLUSTER, LEAK_CLUSTER] });
    const w = await mountPanel();

    const strip = w.find('#leak-stat-strip');
    expect(strip.exists()).toBe(true);
    expect(strip.text()).toContain('启用监控 1');
    expect(strip.text()).toContain('历史 1');
    expect(strip.text()).toContain('停用 1 / 删除 0');
    expect(strip.text()).toContain('已检测 2');
    expect(strip.text()).toContain('有泄露 1');
    expect(strip.text()).toContain('泄露进程 2');
    expect(strip.text()).toContain('检测进程 30');
    expect(strip.text()).toContain('正常 1');
    expect(strip.text()).toContain('筛选 1/2');

    const items = w.findAll('.leak-item');
    expect(items).toHaveLength(1);
    expect(items[0].attributes('data-ip')).toBe('10.0.0.1');
    expect(items[0].classes()).toEqual(expect.arrayContaining(['selected', 'has-leak']));
    expect(items[0].find('.leak-item-ip').text()).toBe('10.0.0.1');
    expect(items[0].text()).toContain('⚠ 2 泄露');
    expect(items[0].text()).toContain('· 2 节点');
    expect(items[0].find('.leak-run-type').text()).toBe('M');

    const detail = w.find('#leak-detail-section');
    expect(detail.text()).toContain('10.0.0.1');
    expect(detail.text()).toContain('⚠ 2 个泄露进程');
    expect(detail.text()).toContain('手动');
    expect(detail.text()).toContain('7天');

    const node11 = w.find('[data-leak-node="10.0.0.11"]');
    expect(node11.exists()).toBe(true);
    expect(node11.classes()).toContain('has-leak');
    expect(node11.text()).toContain('泄露 2');
    expect(node11.find('[data-total-count]').text()).toBe('12');
    expect(node11.find('.leak-total-count').attributes('data-total-count')).toBe('12');
    expect(node11.text()).toContain('查看泄露进程 (2)');
    const node12 = w.find('[data-leak-node="10.0.0.12"]');
    expect(node12.exists()).toBe(true);
    expect(node12.classes()).not.toContain('has-leak');
    expect(node12.text()).toContain('无泄露');
    expect(node12.find('.leak-leak-btn').exists()).toBe(false);
    expect(mockGetNodeProcessCount).toHaveBeenCalledWith('10.0.0.11');
    expect(mockGetNodeProcessCount).toHaveBeenCalledWith('10.0.0.12');

    // 取消「仅看有泄露」后展示全部集群（有泄露排前）并支持切换选中
    await toggleOnlyLeak(w, false);
    await flushPromises();
    const allItems = w.findAll('.leak-item');
    expect(allItems).toHaveLength(2);
    expect(allItems[0].find('.leak-item-ip').text()).toBe('10.0.0.1');
    expect(allItems[1].find('.leak-item-ip').text()).toBe('10.0.0.2');
    expect(allItems[1].classes()).toContain('normal');
    expect(w.find('#leak-only-toggle').classes()).not.toContain('on');

    await allItems[1].trigger('click');
    await flushPromises();
    expect(w.find('#leak-detail-section').text()).toContain('10.0.0.2');
    expect(w.find('#leak-detail-section').text()).toContain('✓ 无泄露');
    expect(w.find('#leak-detail-section').text()).toContain('自动');
    expect(w.find('.leak-detail-empty-inline').text()).toBe('无节点数据');
  });

  it('仅看有泄露且全部集群正常时显示过滤空态提示，取消勾选后展示全部', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [NORMAL_CLUSTER] });
    const w = await mountPanel();
    expect(w.find('.leak-empty-reason').text()).toBe(
      '当前过滤条件下无有泄露集群，可取消「仅看有泄露」查看全部',
    );
    expect(w.find('#leak-detail-section').text()).toContain('当前无有泄露集群');

    await toggleOnlyLeak(w, false);
    await flushPromises();
    const items = w.findAll('.leak-item');
    expect(items).toHaveLength(1);
    expect(items[0].find('.leak-item-ip').text()).toBe('10.0.0.2');
    expect(w.find('#leak-detail-section').text()).toContain('10.0.0.2');
  });

  it('搜索输入 150ms 防抖后过滤集群，无匹配时显示「无匹配集群」', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [NORMAL_CLUSTER, LEAK_CLUSTER] });
    const w = await mountPanel();
    await toggleOnlyLeak(w, false);
    await flushPromises();
    expect(w.findAll('.leak-item')).toHaveLength(2);

    const input = w.find('#leak-search');
    await input.setValue('10.0.0.2');
    await new Promise((resolve) => setTimeout(resolve, 180));
    await flushPromises();
    const items = w.findAll('.leak-item');
    expect(items).toHaveLength(1);
    expect(items[0].find('.leak-item-ip').text()).toBe('10.0.0.2');
    expect(w.find('#leak-detail-section').text()).toContain('10.0.0.2');
    expect(w.find('#leak-stat-strip').text()).toContain('筛选 1/2');

    await input.setValue('不存在');
    await new Promise((resolve) => setTimeout(resolve, 180));
    await flushPromises();
    expect(w.findAll('.leak-item')).toHaveLength(0);
    expect(w.find('.leak-empty-reason').text()).toBe('无匹配集群');
  });

  it('类型切换、阈值/涨幅裁剪与一键列出所有泄露均按参数重新加载', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [LEAK_CLUSTER] });
    const w = await mountPanel();
    expect(w.find('#leak-type-all').classes()).toContain('active');

    await w.find('#leak-type-memory').trigger('click');
    await flushPromises();
    expect(w.find('#leak-type-memory').classes()).toContain('active');
    expect(w.find('#leak-type-all').classes()).not.toContain('active');
    expect(mockGetLeakList).toHaveBeenLastCalledWith({
      clusterIp: '',
      type: 'memory',
      threshold: 0.9,
      annualRise: 0.5,
      totalRise: 0.05,
    });

    await w.find('#leak-type-handle').trigger('click');
    await flushPromises();
    expect(mockGetLeakList).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'handle' }));

    const threshold = w.find('#leak-threshold');
    await threshold.setValue('2');
    expect((threshold.element as HTMLInputElement).value).toBe('1');
    await w.find('#leak-min-annual').setValue('2000');
    await w.find('#leak-min-total').setValue('200');
    await w.find('.leak-filter-btn').trigger('click');
    await flushPromises();
    expect(mockGetLeakList).toHaveBeenLastCalledWith({
      clusterIp: '',
      type: 'handle',
      threshold: 1,
      annualRise: 10,
      totalRise: 1,
    });

    await threshold.setValue('-0.5');
    await w.find('#leak-min-annual').setValue('-5');
    await w.find('#leak-min-total').setValue('0');
    await w.find('.leak-filter-btn').trigger('click');
    await flushPromises();
    expect(mockGetLeakList).toHaveBeenLastCalledWith({
      clusterIp: '',
      type: 'handle',
      threshold: 0,
      annualRise: 0,
      totalRise: 0,
    });

    await w.find('.leak-all-btn').trigger('click');
    await flushPromises();
    expect(mockGetLeakList).toHaveBeenLastCalledWith({
      clusterIp: '',
      type: 'all',
      threshold: 0,
      annualRise: 0,
      totalRise: 0,
    });
    expect(w.find('#leak-type-all').classes()).toContain('active');
    expect((w.find('#leak-only-toggle input').element as HTMLInputElement).checked).toBe(true);
  });

  it('保留旧界面的全部 DOM 锚点与按钮文案', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [LEAK_CLUSTER] });
    const w = await mountPanel();
    const ids = [
      'leak-confirm-overlay',
      'leak-confirm-msg',
      'leak-stat-strip',
      'leak-search',
      'leak-type-all',
      'leak-type-memory',
      'leak-type-handle',
      'leak-threshold',
      'leak-min-annual',
      'leak-min-total',
      'leak-only-toggle',
      'leak-exclude-btn',
      'leak-known-btn',
      'leak-cluster-select',
      'leak-days-select',
      'leak-run-btn',
      'leak-status',
      'leak-list-section',
      'leak-detail-section',
    ];
    for (const id of ids) {
      expect(w.find(`#${id}`).exists(), id).toBe(true);
    }
    expect(w.find('.leak-panel').exists()).toBe(true);
    expect(w.find('.control-panel.leak-control').exists()).toBe(true);
    expect(w.find('.leak-layout').exists()).toBe(true);
    expect(w.find('#leak-exclude-btn').text()).toBe('排除进程');
    expect(w.find('#leak-known-btn').text()).toBe('已知标注');
    expect(w.find('.leak-all-btn').text()).toBe('一键列出所有泄露');
    expect(w.find('#leak-run-btn').text()).toBe('检测');
  });
});

describe('LeakPanel · 手动检测', () => {
  it('未选择集群点击检测时弹出确认框，点击确定关闭', async () => {
    const w = await mountPanel();
    expect(w.find('#leak-cluster-select').text()).toContain('暂无可检测环境');
    await w.find('#leak-run-btn').trigger('click');
    await flushPromises();

    const overlay = w.find('#leak-confirm-overlay');
    expect(overlay.exists()).toBe(true);
    expect((overlay.element as HTMLElement).style.display).not.toBe('none');
    expect(w.find('#leak-confirm-msg').text()).toBe('请先选择一个集群');
    expect(mockGetResourceLeakCheck).not.toHaveBeenCalled();

    const okBtn = w.findAll('button').find((b) => b.text() === '确定');
    expect(okBtn).toBeTruthy();
    await okBtn!.trigger('click');
    await flushPromises();
    expect((overlay.element as HTMLElement).style.display).toBe('none');
    expect(w.find('#leak-confirm-msg').text()).toBe('');
  });

  it('集群已在检测中时弹出确认框且不重复发起请求', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [{ ...LEAK_CLUSTER, _running: true }] });
    const w = await mountPanel();
    expect(w.findAll('.leak-item')[0].classes()).toContain('running');
    await w.find('#leak-run-btn').trigger('click');
    await flushPromises();

    expect(w.find('#leak-confirm-msg').text()).toBe('10.0.0.1 正在检测中，请稍候（可检测其他集群）');
    expect((w.find('#leak-confirm-overlay').element as HTMLElement).style.display).not.toBe('none');
    expect(mockGetResourceLeakCheck).not.toHaveBeenCalled();
  });

  it('检测成功显示「✓ … 检测完成」并刷新列表，加载结束后清空状态', async () => {
    mockGetLeakList.mockResolvedValueOnce({ code: 0, data: [LEAK_CLUSTER] });
    let resolveReload: ((value: CodeResult<LeakCluster[]>) => void) | undefined;
    mockGetLeakList.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveReload = resolve;
        }),
    );
    const w = await mountPanel();
    await w.find('#leak-days-select').setValue('3');
    await w.find('#leak-run-btn').trigger('click');
    await flushPromises();

    expect(mockGetResourceLeakCheck).toHaveBeenCalledWith('10.0.0.1', 3);
    const status = w.find('#leak-status');
    expect(status.text()).toBe('✓ 10.0.0.1 检测完成');
    expect(status.classes()).toContain('ok');
    expect(mockGetLeakList).toHaveBeenCalledTimes(2);
    expect(w.find('.leak-loading').exists()).toBe(true);

    resolveReload?.({ code: 0, data: [LEAK_CLUSTER] });
    await flushPromises();
    expect(w.find('#leak-status').text()).toBe('');
    expect(w.find('#leak-status').classes()).not.toContain('ok');
    expect(w.findAll('.leak-item')[0].classes()).not.toContain('running');
  });

  it('检测失败与请求异常均显示失败状态文案并结束运行态', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [LEAK_CLUSTER] });
    mockGetResourceLeakCheck
      .mockResolvedValueOnce({ code: -1, msg: '后端繁忙' })
      .mockRejectedValueOnce(new Error('网络断开'));
    const w = await mountPanel();

    await w.find('#leak-run-btn').trigger('click');
    await flushPromises();
    let status = w.find('#leak-status');
    expect(status.text()).toBe('⚠ 10.0.0.1 失败: 后端繁忙');
    expect(status.classes()).toContain('error');
    expect(mockGetLeakList).toHaveBeenCalledTimes(1);
    expect(w.findAll('.leak-item')[0].classes()).not.toContain('running');

    await w.find('#leak-run-btn').trigger('click');
    await flushPromises();
    status = w.find('#leak-status');
    expect(status.text()).toBe('⚠ 10.0.0.1 失败: 网络断开');
    expect(status.classes()).toContain('error');
  });

  it('后端返回「正在检测」时弹出确认框且不刷新列表', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [LEAK_CLUSTER] });
    mockGetResourceLeakCheck.mockResolvedValue({ code: 1, msg: '集群正在检测中，请稍候' });
    const w = await mountPanel();
    await w.find('#leak-run-btn').trigger('click');
    await flushPromises();

    expect(mockGetResourceLeakCheck).toHaveBeenCalledWith('10.0.0.1', 7);
    expect(w.find('#leak-confirm-msg').text()).toBe('10.0.0.1 正在检测中，请稍候（可检测其他集群）');
    expect(mockGetLeakList).toHaveBeenCalledTimes(1);
    expect(w.find('#leak-status').text()).toBe('');
    expect(w.findAll('.leak-item')[0].classes()).not.toContain('running');
  });

  it('列表为空时按监控清单集群发起检测，占位集群显示运行态并在结束后移除', async () => {
    mockGetMonitorList.mockResolvedValue({
      code: 0,
      data: [
        {
          cluster_ip: '10.0.0.9',
          monitor_nodes: JSON.stringify({ nodes: { '10.0.0.91': { nodeExporter: 'up' } } }),
        },
      ],
    });
    let resolveCheck: ((value: CodeResult<Record<string, unknown>>) => void) | undefined;
    mockGetResourceLeakCheck.mockReturnValue(
      new Promise((resolve) => {
        resolveCheck = resolve;
      }),
    );
    const w = await mountPanel();
    expect((w.find('#leak-cluster-select').element as HTMLSelectElement).value).toBe('10.0.0.9');
    await toggleOnlyLeak(w, false);
    await flushPromises();

    await w.find('#leak-run-btn').trigger('click');
    await flushPromises();
    const items = w.findAll('.leak-item');
    expect(items).toHaveLength(1);
    expect(items[0].attributes('data-ip')).toBe('10.0.0.9');
    expect(items[0].classes()).toContain('running');
    expect(w.find('.leak-running-icon').exists()).toBe(true);

    resolveCheck?.({ code: -1, msg: '检测失败' });
    await flushPromises();
    expect(w.findAll('.leak-item')).toHaveLength(0);
    expect(w.find('#leak-list-section').text()).toContain('暂无检测记录');
    expect(w.find('#leak-status').text()).toBe('⚠ 10.0.0.9 失败: 检测失败');
  });
});

describe('LeakPanel · 详情与实例弹窗', () => {
  it('点击「查看泄露进程」按缓存 key 打开实例弹窗并渲染行', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [LEAK_CLUSTER] });
    const w = await mountPanel();
    const node11 = w.find('[data-leak-node="10.0.0.11"]');
    await node11.find('.leak-leak-btn').trigger('click');
    await flushPromises();

    expect(w.find('#leak-instances-modal').exists()).toBe(true);
    expect(w.find('.n-modal-title').text()).toBe('10.0.0.11 · 泄露实例 (2)');
    const rows = w.findAll('#leak-instances-modal .lk-inst-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].find('.lk-process-name').text()).toBe('G2H');
    expect(rows[1].find('.lk-process-name').text()).toBe('G2H-2');
    expect(w.findAll('#leak-instances-modal .lk-known-badge')).toHaveLength(1);
  });

  it('实例 Issue 按钮直接把 payload 传给 _openLeakIssueModal，未加载时提示且不写窗口临时存储', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [LEAK_CLUSTER] });
    const openIssue = vi.fn<(payload: LeakIssuePayload) => void>();
    window._openLeakIssueModal = openIssue;
    const w = await mountPanel();
    await w.find('[data-leak-node="10.0.0.11"] .leak-leak-btn').trigger('click');
    await flushPromises();

    const issueButtons = w.findAll('.lk-issue-btn');
    expect(issueButtons).toHaveLength(2);
    await issueButtons[0].trigger('click');
    await flushPromises();

    expect(openIssue).toHaveBeenCalledTimes(1);
    const payload = openIssue.mock.calls[0][0];
    expect(payload).toEqual({
      clusterIp: '10.0.0.1',
      nodeIp: '10.0.0.11',
      days: 7,
      process: 'G2H',
      type: 'memory',
      rValue: 0.95,
      analysis: '增长明显',
      grafanaUrl: expect.stringContaining('var-process=G2H'),
      product: 'hci',
      fromTs: '1700000000000',
      toTs: '1700604800000',
    });
    expect((window as unknown as Record<string, unknown>)._leakIssuePayloads).toBeUndefined();

    delete window._openLeakIssueModal;
    await issueButtons[1].trigger('click');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('Issue 模块未加载');
    expect((window as unknown as Record<string, unknown>)._leakIssuePayloads).toBeUndefined();
    w.unmount();
  });

  it('实例弹窗「标注为已知」打开编辑弹窗，保存后关闭、刷新列表并更新实例缓存', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [LEAK_CLUSTER] });
    const w = await mountPanel();
    await w.find('[data-leak-node="10.0.0.11"] .leak-leak-btn').trigger('click');
    await flushPromises();
    expect(w.findAll('.lk-known-badge')).toHaveLength(1);

    const annotateButtons = w.findAll('.lk-annotate-btn');
    expect(annotateButtons).toHaveLength(2);
    expect(annotateButtons[0].text()).toBe('编辑标注');
    expect(annotateButtons[1].text()).toBe('标注为已知');
    await annotateButtons[1].trigger('click');
    await flushPromises();

    expect(w.find('#leak-known-edit-modal').exists()).toBe(true);
    expect((w.find('#leak-known-edit-pattern').element as HTMLInputElement).value).toBe('G2H-2');
    expect((w.find('#leak-known-edit-reason').element as HTMLInputElement).value).toBe('');
    expect((w.find('#leak-known-edit-tdid').element as HTMLInputElement).value).toBe('');

    await w.find('#leak-known-edit-reason').setValue('新原因');
    await w.find('#leak-known-edit-tdid').setValue('TD-2');
    const saveBtn = w.findAll('button').find((b) => b.text() === '保存');
    expect(saveBtn).toBeTruthy();
    await saveBtn!.trigger('click');
    await flushPromises();

    expect(mockAddKnown).toHaveBeenCalledWith('G2H-2', '新原因', 'TD-2');
    expect(w.find('#leak-known-edit-modal').exists()).toBe(false);
    expect(mockGetLeakList).toHaveBeenCalledTimes(2);
    const badges = w.findAll('#leak-instances-modal .lk-known-badge');
    expect(badges).toHaveLength(2);
    expect(badges[1].attributes('title')).toContain('原因: 新原因');
    expect(badges[1].attributes('title')).toContain('TD: TD-2');
  });
});

describe('LeakPanel · 工具弹窗入口', () => {
  it('「排除进程」按钮打开配置弹窗并渲染 e2e 锚点，关闭后刷新列表', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [LEAK_CLUSTER] });
    const w = await mountPanel();
    await w.find('#leak-exclude-btn').trigger('click');
    await flushPromises();

    expect(mockGetExcluded).toHaveBeenCalledTimes(1);
    expect(mockGetProcesses).toHaveBeenCalledTimes(1);
    expect(w.find('#leak-exclude-modal').exists()).toBe(true);
    expect(w.find('#leak-exclude-pattern').exists()).toBe(true);
    expect(w.find('#leak-exclude-suggest').exists()).toBe(true);
    expect(w.find('#leak-exclude-list').exists()).toBe(true);
    expect(w.find('#leak-exclude-list').text()).toContain('暂无排除进程');

    const child = w.findComponent(LeakExcludeModal);
    child.vm.$emit('update:show', false);
    await flushPromises();
    expect(w.find('#leak-exclude-modal').exists()).toBe(false);
    expect(mockGetLeakList).toHaveBeenCalledTimes(2);
  });

  it('「已知标注」按钮打开配置弹窗并渲染锚点，关闭后刷新列表', async () => {
    mockGetLeakList.mockResolvedValue({ code: 0, data: [LEAK_CLUSTER] });
    const w = await mountPanel();
    await w.find('#leak-known-btn').trigger('click');
    await flushPromises();

    expect(mockGetKnown).toHaveBeenCalledTimes(1);
    expect(w.find('#leak-known-modal').exists()).toBe(true);
    expect(w.find('#leak-known-pattern').exists()).toBe(true);
    expect(w.find('#leak-known-list').exists()).toBe(true);
    expect(w.find('#leak-known-suggest').exists()).toBe(true);
    expect(w.find('#leak-known-list').text()).toContain('暂无已知标注');

    const child = w.findComponent(LeakKnownModal);
    child.vm.$emit('update:show', false);
    await flushPromises();
    expect(w.find('#leak-known-modal').exists()).toBe(false);
    expect(mockGetLeakList).toHaveBeenCalledTimes(2);
  });
});

describe('LeakPanel · 过期响应防护', () => {
  it('筛选重载后丢弃旧的节点进程数响应并采用新响应', async () => {
    type CountRes = Awaited<ReturnType<typeof getNodeProcessCount>>;
    const pending: Array<(value: CountRes) => void> = [];
    mockGetNodeProcessCount.mockImplementation(() => new Promise((resolve) => {
      pending.push(resolve);
    }));
    mockGetLeakList.mockImplementation(() =>
      Promise.resolve({ code: 0, data: [structuredClone(LEAK_CLUSTER)] }),
    );
    const w = await mountPanel();
    expect(pending).toHaveLength(2);

    await w.find('#leak-type-memory').trigger('click');
    await flushPromises();
    expect(pending).toHaveLength(4);

    pending[0]({ code: 0, data: { process_count: 99 } });
    pending[1]({ code: 0, data: { process_count: 98 } });
    await flushPromises();
    expect(w.find('[data-leak-node="10.0.0.11"] [data-total-count]').text()).toBe('—');

    pending[2]({ code: 0, data: { process_count: 7 } });
    pending[3]({ code: 0, data: { process_count: 8 } });
    await flushPromises();
    expect(w.find('[data-leak-node="10.0.0.11"] [data-total-count]').text()).toBe('7');
    w.unmount();
  });

  it('列表重载后丢弃旧请求回写的监控集群下拉', async () => {
    type MonitorRes = Awaited<ReturnType<typeof getMonitorList>>;
    const pending: Array<(value: MonitorRes) => void> = [];
    mockGetLeakList.mockResolvedValue({ code: 0, data: [] });
    mockGetMonitorList.mockImplementation(() => new Promise((resolve) => {
      pending.push(resolve);
    }));
    const w = await mountPanel();
    expect(pending).toHaveLength(1);

    await w.find('#leak-type-memory').trigger('click');
    await flushPromises();
    expect(pending).toHaveLength(2);

    pending[1]({
      code: 0,
      data: [{ cluster_ip: '10.0.0.9', monitor_nodes: { nodes: { '10.0.0.91': { nodeExporter: 'up' } } } }],
    });
    await flushPromises();
    expect((w.find('#leak-cluster-select').element as HTMLSelectElement).value).toBe('10.0.0.9');

    pending[0]({
      code: 0,
      data: [{ cluster_ip: '10.0.0.7', monitor_nodes: { nodes: { '10.0.0.71': { nodeExporter: 'up' } } } }],
    });
    await flushPromises();
    expect((w.find('#leak-cluster-select').element as HTMLSelectElement).value).toBe('10.0.0.9');
    expect(w.find('#leak-cluster-select').text()).not.toContain('10.0.0.7');
    w.unmount();
  });
});
