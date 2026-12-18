import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

interface DialogWarningOptions {
  content?: string;
  positiveText?: string;
  negativeText?: string;
  onPositiveClick?: () => void;
}

const apiMocks = vi.hoisted(() => ({
  getMonitorStatus: vi.fn(),
  getMonitorStats: vi.fn(),
  getMonitorMetrics: vi.fn(),
  queryMonitorMetrics: vi.fn(),
  restartMonitor: vi.fn(),
  fetchEnvList: vi.fn(),
  dialogWarning: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      props: ['size', 'type', 'disabled'],
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () =>
          h(
            'button',
            {
              class: 'n-button-stub',
              disabled: props.disabled,
              onClick: () => emit('click'),
            },
            slots.default?.(),
          );
      },
    }),
    NEmpty: defineComponent({
      props: ['description'],
      setup(props) {
        return () =>
          h('div', { class: 'n-empty-stub' }, String(props.description ?? ''));
      },
    }),
    NSpin: defineComponent({
      setup: () => () => h('div', { class: 'n-spin-stub' }),
    }),
    useDialog: () => ({ warning: apiMocks.dialogWarning }),
  };
});

vi.mock('../../api/monitor', () => ({
  getMonitorStatus: apiMocks.getMonitorStatus,
  getMonitorStats: apiMocks.getMonitorStats,
  getMonitorMetrics: apiMocks.getMonitorMetrics,
  queryMonitorMetrics: apiMocks.queryMonitorMetrics,
  restartMonitor: apiMocks.restartMonitor,
}));

vi.mock('../../api/environments', () => ({
  fetchEnvList: apiMocks.fetchEnvList,
}));

import MonitorDetailPage from './MonitorDetailPage.vue';

const ENV = { cluster_ip: '10.0.0.1', version: 'v1.2.3', arch: 'x86_64' };
const ENV_SECOND = { cluster_ip: '10.0.0.2', version: 'v2.0.0', arch: 'arm64' };

const STATUS_OK = {
  code: 0,
  data: {
    monitor_enabled_at: '2025-01-01T00:00:00Z',
    monitor_processes: 'node/a,node/b',
    monitor_port: 9100,
    process_port: 9256,
    series_estimate: 1234,
    monitor_nodes: {
      '10.0.0.1': {
        nodeExporter: 'failed',
        status: 'failed',
        processExporter: 'failed',
        processError: '进程采集失败',
      },
      '10.0.0.2': {
        nodeExporter: 'ok',
        status: 'success',
        processExporter: 'ok',
      },
    },
  },
};

const STATS_OK = {
  code: 0,
  data: {
    processStats: {
      running: ['node/a'],
      missing: ['node/b'],
      perProcess: [
        { name: 'node/a', short: 'a', runningNodes: 1, totalNodes: 2 },
        { name: 'node/b', short: 'b', runningNodes: 0, totalNodes: 2 },
      ],
    },
    nodeLatency: {
      '10.0.0.1': { latency: 2, status: 'warn' },
    },
    events: [
      { time: '10:00', node: '10.0.0.1', type: 'restart', detail: '节点重启' },
      { time: '10:01', node: '10.0.0.2', type: 'network' },
    ],
  },
};

const METRICS_CONFIG = {
  code: 0,
  data: {
    enabled: [{ key: 'cpu' }, { key: 'mem' }],
    all: [
      { key: 'cpu', unit: '%' },
      { key: 'mem', unit: '' },
      { key: 'disk', unit: '%' },
    ],
  },
};

const PROCESS_RESULT: Array<{
  metric: Record<string, string>;
  value: [number, string];
}> = [
  {
    metric: { groupname: 'node/a', instance: '10.0.0.1:9256' },
    value: [1700000000, '0.250'],
  },
  {
    metric: { groupname: 'node/b', instance: '10.0.0.1:9256' },
    value: [1700000000, '1.500'],
  },
  {
    metric: { groupname: 'other/c', instance: '10.0.0.1:9256' },
    value: [1700000000, '0.100'],
  },
];

let pageParams: Record<string, string> | undefined;
let dialogOptions: DialogWarningOptions | undefined;
let queryValues: Record<string, string>;
const toastCalls: Array<[string, string | undefined]> = [];
const goCalls: Array<[string, (Record<string, string> | null | undefined)?]> = [];

function setPageParams(params: Record<string, string> | undefined): void {
  pageParams = params;
  window.getPageParams = (pageName?: string) =>
    pageName === 'monitor-detail' ? pageParams : undefined;
}

function queryImplementation(
  _clusterIp: string,
  expr: string,
): Promise<{
  code: number;
  data: {
    resultType: string;
    result: Array<{ metric: Record<string, string>; value: [number, string] }>;
  };
}> {
  if (expr.includes('namedprocess_namegroup_cpu_seconds_total')) {
    return Promise.resolve({
      code: 0,
      data: { resultType: 'vector', result: PROCESS_RESULT },
    });
  }
  const matched = Object.entries(queryValues).find(([needle]) =>
    expr.includes(needle),
  );
  if (matched) {
    return Promise.resolve({
      code: 0,
      data: {
        resultType: 'vector',
        result: [{ metric: {}, value: [1700000000, matched[1]] }],
      },
    });
  }
  return Promise.resolve({
    code: 0,
    data: { resultType: 'vector', result: [] },
  });
}

async function mountActivated(): Promise<ReturnType<typeof mount>> {
  const w = mount(MonitorDetailPage);
  window.dispatchEvent(new Event('monitor-detail-activate'));
  await flushPromises();
  await flushPromises();
  return w;
}

beforeEach(() => {
  vi.clearAllMocks();
  queryValues = {
    node_cpu_seconds_total: '95.2',
    node_memory_MemAvailable_bytes: '1.5',
    node_filesystem_avail_bytes: '75.3',
  };
  dialogOptions = undefined;
  toastCalls.length = 0;
  goCalls.length = 0;
  setPageParams({ clusterIp: '10.0.0.1' });
  window.ConsoleRouter = {
    go: (page, params) => {
      goCalls.push([page, params]);
    },
    replaceTab: () => {},
  };
  window.showToast = (message, type) => {
    toastCalls.push([message, type]);
  };

  apiMocks.getMonitorStatus.mockResolvedValue(STATUS_OK);
  apiMocks.getMonitorStats.mockResolvedValue(STATS_OK);
  apiMocks.fetchEnvList.mockResolvedValue([ENV]);
  apiMocks.getMonitorMetrics.mockResolvedValue(METRICS_CONFIG);
  apiMocks.queryMonitorMetrics.mockImplementation(queryImplementation);
  apiMocks.restartMonitor.mockResolvedValue({
    code: 0,
    data: { successCount: 1, failCount: 0 },
  });
  apiMocks.dialogWarning.mockImplementation((options: DialogWarningOptions) => {
    dialogOptions = options;
    options.onPositiveClick?.();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
  document
    .querySelectorAll('#page-monitor-detail, #page-cache')
    .forEach((element) => element.remove());
  Reflect.deleteProperty(window, 'getPageParams');
  Reflect.deleteProperty(window, 'ConsoleRouter');
  Reflect.deleteProperty(window, 'showToast');
  window.PlatformMonitor = undefined;
});

describe('MonitorDetailPage · 监控详情', () => {
  it('缺少 clusterIp 时显示「缺少环境IP」空态，不请求接口也不启动轮询', async () => {
    vi.useFakeTimers();
    setPageParams({});
    const w = mount(MonitorDetailPage);
    window.dispatchEvent(new Event('monitor-detail-activate'));
    await flushPromises();

    expect(w.find('.n-empty-stub').text()).toBe('缺少环境IP');
    expect(apiMocks.getMonitorStatus).not.toHaveBeenCalled();
    expect(apiMocks.fetchEnvList).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    w.unmount();
  });

  it('加载过程中显示「加载中...」并最终渲染空态', async () => {
    let resolveStatus: ((value: unknown) => void) | undefined;
    apiMocks.getMonitorStatus.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve;
        }),
    );
    const w = mount(MonitorDetailPage);
    window.dispatchEvent(new Event('monitor-detail-activate'));
    await flushPromises();

    expect(w.find('#monitor-detail-body').text()).toContain('加载中...');
    resolveStatus?.({ code: 1, msg: '加载结束' });
    await flushPromises();
    await flushPromises();
    expect(w.find('.n-empty-stub').text()).toBe('加载结束');
    w.unmount();
  });

  it('正常加载详情：渲染环境头、节点标签、exporter 卡、指标卡与操作按钮', async () => {
    const w = await mountActivated();

    expect(w.find('h1').text()).toBe('监控详情');
    expect(w.find('p.sub').text()).toBe('主机与进程监控指标');
    expect(w.find('.detail-ip').text()).toBe('10.0.0.1');
    const meta = w.find('.detail-meta').text();
    expect(meta).toContain('版本: v1.2.3');
    expect(meta).toContain('架构: x86_64');
    expect(meta).toContain('节点: 2');
    expect(meta).toContain('监控时长:');
    expect(meta).toContain('数据状态: 异常');

    const tabs = w.findAll('.node-tab');
    expect(tabs).toHaveLength(2);
    expect(tabs[0].classes()).toContain('active');
    expect(tabs[0].attributes('title')).toBe('进程错误: 进程采集失败');
    expect(tabs[0].text()).toContain('10.0.0.1');
    expect(tabs[0].text()).toContain('✗');
    expect(tabs[0].text()).toContain('P:✗');
    expect(tabs[0].text()).toContain('2s');
    expect(tabs[1].classes()).not.toContain('active');
    expect(tabs[1].attributes('title')).toBe('10.0.0.2');
    expect(tabs[1].text()).toContain('10.0.0.2');
    expect(tabs[1].text()).toContain('P:✓');

    expect(w.find('.exporter-node').text().trim()).toBe('10.0.0.1:9100');
    expect(w.find('.exporter-status').text().trim()).toBe('失败');
    expect(w.find('.process-exporter').text()).toContain('进程 exporter: 失败');
    expect(w.find('.process-exporter-error').text()).toContain('进程采集失败');
    expect(w.find('.series-estimate').text()).toMatch(/预估 series: 1[,.]234/);

    expect(w.find('#monitor-metrics-cards').exists()).toBe(true);
    expect(w.findAll('.metric-label').map((el) => el.text())).toEqual([
      'CPU 使用率',
      '内存使用率',
    ]);
    expect(w.find('#mc-cpu-value').text()).toBe('95.2%');
    expect(w.find('#mc-cpu-value').attributes('style') ?? '').toContain('var(--r)');
    expect(w.find('#mc-cpu-info').text()).toBe('最近 5 分钟平均 CPU');
    expect(w.find('#mc-mem-value').text()).toBe('1.5');
    expect(w.find('#mc-mem-value').attributes('style') ?? '').toContain('var(--p)');
    expect(w.find('#mc-mem-info').text()).toBe('当前内存使用率');

    expect(w.text()).toContain('在 Grafana 中查看详细图表');
    expect(w.text()).toContain('重启监控');
    w.unmount();
  });

  it('切换节点标签会重新加载详情并更新当前节点 exporter 状态', async () => {
    const w = await mountActivated();
    expect(apiMocks.getMonitorStatus).toHaveBeenCalledTimes(1);

    await w.findAll('.node-tab')[1].trigger('click');
    await flushPromises();
    await flushPromises();

    expect(apiMocks.getMonitorStatus).toHaveBeenCalledTimes(2);
    expect(apiMocks.getMonitorStatus).toHaveBeenLastCalledWith('10.0.0.1');
    expect(apiMocks.fetchEnvList).toHaveBeenCalledTimes(2);
    const activeTab = w.find('.node-tab.active');
    expect(activeTab.text()).toContain('10.0.0.2');
    expect(w.find('.exporter-node').text().trim()).toBe('10.0.0.2:9100');
    expect(w.find('.exporter-status').text().trim()).toBe('正常');
    expect(w.find('.process-exporter').text()).toContain('进程 exporter: 正常');
    const queriedExpressions = apiMocks.queryMonitorMetrics.mock.calls.map(
      (call) => String(call[1]),
    );
    expect(
      queriedExpressions.some((expr) =>
        expr.includes('instance="10.0.0.2:9100"'),
      ),
    ).toBe(true);
    w.unmount();
  });

  it('异常事件块最多展示前 5 条并区分进程重启与网络中断', async () => {
    apiMocks.getMonitorStats.mockResolvedValue({
      code: 0,
      data: {
        ...STATS_OK.data,
        events: [
          { time: 't1', node: 'n1', type: 'restart', detail: 'd1' },
          { time: 't2', node: 'n2', type: 'network', detail: '' },
          { time: 't3', node: 'n3', type: 'restart' },
          { time: 't4', node: 'n4', type: 'network' },
          { time: 't5', node: 'n5', type: 'restart' },
          { time: 't6', node: 'n6', type: 'network' },
        ],
      },
    });
    const w = await mountActivated();

    expect(w.find('.events-title').text()).toBe('⚠ 近期异常');
    const lines = w.findAll('.event-line');
    expect(lines).toHaveLength(5);
    expect(lines[0].text()).toBe('t1 - n1 进程重启 (d1)');
    expect(lines[1].text()).toContain('t2 - n2 网络中断');
    expect(lines[4].text()).toContain('t5 - n5 进程重启');
    expect(w.find('.detail-meta').text()).toContain('数据状态: 异常');
    w.unmount();
  });

  it('监控进程统计行与进程标签按运行情况着色', async () => {
    const w = await mountActivated();

    expect(w.findAll('.section-title')[0].text()).toBe(
      '监控进程: 2 个配置, 集群 2 个节点共 1 个进程运行中',
    );
    const tags = w.findAll('.process-tag');
    expect(tags).toHaveLength(2);
    expect(tags[0].text()).toBe('a(1/2)');
    expect(tags[0].attributes('title')).toBe('node/a');
    expect(tags[0].attributes('style') ?? '').toContain('var(--y)');
    expect(tags[1].text()).toBe('b(0/2)');
    expect(tags[1].attributes('title')).toBe('node/b');
    expect(tags[1].attributes('style') ?? '').toContain('var(--r)');
    w.unmount();
  });

  it('进程运行状态网格按选中进程过滤并渲染 CPU 速率与颜色', async () => {
    const w = await mountActivated();

    expect(w.find('#monitor-processes-grid').exists()).toBe(true);
    const cards = w.findAll('.process-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].find('.process-name').text()).toBe('node/a');
    expect(cards[0].find('.process-cpu').text()).toBe('0.250');
    expect(cards[0].find('.process-cpu').attributes('style') ?? '').toContain(
      'var(--g)',
    );
    expect(cards[0].find('.process-caption').text()).toBe('进程 CPU 速率');
    expect(cards[0].text()).toContain('cores/s');
    expect(cards[1].find('.process-name').text()).toBe('node/b');
    expect(cards[1].find('.process-cpu').text()).toBe('1.500');
    expect(cards[1].find('.process-cpu').attributes('style') ?? '').toContain(
      'var(--y)',
    );
    expect(w.text()).not.toContain('other/c');
    w.unmount();
  });

  it('getMonitorMetrics 失败时回退默认 cpu/mem/disk 指标与默认单位', async () => {
    apiMocks.getMonitorMetrics.mockRejectedValue(new Error('metrics down'));
    const w = await mountActivated();

    expect(w.findAll('.metric-label').map((el) => el.text())).toEqual([
      'CPU 使用率',
      '内存使用率',
      '磁盘使用率',
    ]);
    expect(w.find('#mc-cpu-value').text()).toBe('95.2%');
    expect(w.find('#mc-cpu-value').attributes('style') ?? '').toContain('var(--r)');
    expect(w.find('#mc-mem-value').text()).toBe('1.5%');
    expect(w.find('#mc-mem-value').attributes('style') ?? '').toContain('var(--g)');
    expect(w.find('#mc-disk-value').text()).toBe('75.3%');
    expect(w.find('#mc-disk-value').attributes('style') ?? '').toContain('var(--y)');
    const queriedExpressions = apiMocks.queryMonitorMetrics.mock.calls.map(
      (call) => String(call[1]),
    );
    expect(
      queriedExpressions.some((expr) =>
        expr.includes('node_filesystem_avail_bytes'),
      ),
    ).toBe(true);
    w.unmount();
  });

  it('status code 非 0 时展示错误信息且不加载环境与指标', async () => {
    apiMocks.getMonitorStatus.mockResolvedValue({ code: 1, msg: '监控未启用' });
    const w = await mountActivated();

    expect(w.find('.n-empty-stub').text()).toBe('监控未启用');
    expect(apiMocks.fetchEnvList).not.toHaveBeenCalled();
    expect(apiMocks.getMonitorMetrics).not.toHaveBeenCalled();
    expect(apiMocks.queryMonitorMetrics).not.toHaveBeenCalled();
    w.unmount();
  });

  it('环境列表找不到 clusterIp 时展示「环境不存在」空态', async () => {
    apiMocks.fetchEnvList.mockResolvedValue([]);
    const w = await mountActivated();

    expect(w.find('.n-empty-stub').text()).toBe('环境不存在');
    expect(apiMocks.getMonitorMetrics).toHaveBeenCalledWith('10.0.0.1');
    expect(apiMocks.queryMonitorMetrics).not.toHaveBeenCalled();
    w.unmount();
  });

  it('详情请求抛错时展示「加载失败: 错误信息」', async () => {
    apiMocks.getMonitorStatus.mockRejectedValue(new Error('网络异常'));
    const w = await mountActivated();

    expect(w.find('.n-empty-stub').text()).toBe('加载失败: 网络异常');
    expect(apiMocks.fetchEnvList).not.toHaveBeenCalled();
    w.unmount();
  });

  it('stats 请求失败时仍展示详情并使用默认正常状态与回退进程统计', async () => {
    apiMocks.getMonitorStats.mockRejectedValue(new Error('stats down'));
    const w = await mountActivated();

    expect(w.find('.detail-ip').text()).toBe('10.0.0.1');
    expect(w.find('.detail-meta').text()).toContain('数据状态: 正常');
    expect(w.find('.events').exists()).toBe(false);
    expect(w.findAll('.section-title')[0].text()).toBe(
      '监控进程: 2 个配置, 集群 2 个节点共 2 个进程运行中',
    );
    const tags = w.findAll('.process-tag');
    expect(tags.map((tag) => tag.text())).toEqual(['a', 'b']);
    w.unmount();
  });

  it('30s 定时轮询会刷新指标，卸载时清理定时器并移除事件监听', async () => {
    vi.useFakeTimers();
    const setSpy = vi.spyOn(window, 'setInterval');
    const clearSpy = vi.spyOn(window, 'clearInterval');
    const w = await mountActivated();

    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy.mock.calls[0]?.[1]).toBe(30000);
    expect(w.find('#mc-cpu-value').text()).toBe('95.2%');

    queryValues = { ...queryValues, node_cpu_seconds_total: '40.1' };
    vi.advanceTimersByTime(30000);
    await flushPromises();
    await flushPromises();

    expect(w.find('#mc-cpu-value').text()).toBe('40.1%');
    expect(w.find('#mc-cpu-value').attributes('style') ?? '').toContain('var(--g)');

    const callsBeforeUnmount = apiMocks.getMonitorStatus.mock.calls.length;
    w.unmount();
    expect(clearSpy).toHaveBeenCalled();

    window.dispatchEvent(new Event('monitor-detail-activate'));
    await flushPromises();
    expect(apiMocks.getMonitorStatus).toHaveBeenCalledTimes(callsBeforeUnmount);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('点击返回按钮跳转监控列表，点击 Grafana 按钮按节点与进程拼接 URL 打开新窗口', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const w = await mountActivated();

    await w
      .findAll('button.n-button-stub')
      .find((button) => button.text() === '返回监控列表')!
      .trigger('click');
    expect(goCalls).toEqual([['monitor', {}]]);

    await w
      .findAll('button.n-button-stub')
      .find((button) => button.text() === '在 Grafana 中查看详细图表')!
      .trigger('click');
    expect(openSpy).toHaveBeenCalledWith(
      'http://localhost:3000/d/monitor-node-process?var-job=10.0.0.1&var-job=10.0.0.2&refresh=30s&var-process=node%2Fa&var-process=node%2Fb',
      '_blank',
    );
    w.unmount();
  });

  it('重启监控经 naive-ui 确认后调用接口，code=2 时以 warning toast 提示并刷新详情', async () => {
    apiMocks.restartMonitor.mockResolvedValue({
      code: 2,
      msg: '部分成功',
      data: { successCount: 1, failCount: 2 },
    });
    const w = await mountActivated();

    await w
      .findAll('button.n-button-stub')
      .find((button) => button.text() === '重启监控')!
      .trigger('click');
    await flushPromises();
    await flushPromises();

    expect(dialogOptions?.content).toBe('将重启所有节点的 exporter 进程，继续？');
    expect(apiMocks.restartMonitor).toHaveBeenCalledWith('10.0.0.1');
    expect(toastCalls).toEqual([['重启完成：1 成功，2 失败', 'warn']]);
    expect(apiMocks.getMonitorStatus).toHaveBeenCalledTimes(2);
    w.unmount();
  });

  it('重启接口返回失败或抛异常时分别提示 error toast', async () => {
    apiMocks.restartMonitor.mockResolvedValue({ code: 500, msg: '重启失败原因' });
    const w = await mountActivated();

    const restartButton = (): ReturnType<typeof w.find> =>
      w
        .findAll('button.n-button-stub')
        .find((button) => button.text() === '重启监控')!;
    await restartButton().trigger('click');
    await flushPromises();
    await flushPromises();
    expect(toastCalls).toContainEqual(['重启失败: 重启失败原因', 'error']);

    apiMocks.restartMonitor.mockRejectedValue(new Error('boom'));
    await restartButton().trigger('click');
    await flushPromises();
    await flushPromises();
    expect(toastCalls).toContainEqual(['重启异常: boom', 'error']);
    w.unmount();
  });

  it('deactivate 清空状态，再次 activate 时按新的 clusterIp 重新加载', async () => {
    apiMocks.fetchEnvList.mockResolvedValue([ENV, ENV_SECOND]);
    const w = await mountActivated();
    expect(w.find('.detail-ip').text()).toBe('10.0.0.1');

    window.dispatchEvent(new Event('monitor-detail-deactivate'));
    await flushPromises();
    expect(w.find('.detail-ip').exists()).toBe(false);

    setPageParams({ clusterIp: '10.0.0.2' });
    window.dispatchEvent(new Event('monitor-detail-activate'));
    await flushPromises();
    await flushPromises();
    expect(apiMocks.getMonitorStatus).toHaveBeenLastCalledWith('10.0.0.2');
    expect(w.find('.detail-ip').text()).toBe('10.0.0.2');
    expect(w.find('.detail-meta').text()).toContain('版本: v2.0.0');
    w.unmount();
  });

  it('宿主 #page-monitor-detail 存在且不在缓存中时挂载即自动激活', async () => {
    const host = document.createElement('div');
    host.id = 'page-monitor-detail';
    document.body.appendChild(host);

    const w = mount(MonitorDetailPage);
    await flushPromises();
    await flushPromises();

    expect(apiMocks.getMonitorStatus).toHaveBeenCalledWith('10.0.0.1');
    expect(w.find('.detail-ip').text()).toBe('10.0.0.1');
    w.unmount();
    host.remove();
  });

  it('宿主位于 #page-cache 内时挂载不自动激活，收到 activate 事件后才加载', async () => {
    const cache = document.createElement('div');
    cache.id = 'page-cache';
    const host = document.createElement('div');
    host.id = 'page-monitor-detail';
    cache.appendChild(host);
    document.body.appendChild(cache);

    const w = mount(MonitorDetailPage);
    await flushPromises();
    expect(apiMocks.getMonitorStatus).not.toHaveBeenCalled();

    window.dispatchEvent(new Event('monitor-detail-activate'));
    await flushPromises();
    await flushPromises();
    expect(apiMocks.getMonitorStatus).toHaveBeenCalledWith('10.0.0.1');
    w.unmount();
    cache.remove();
  });
});
