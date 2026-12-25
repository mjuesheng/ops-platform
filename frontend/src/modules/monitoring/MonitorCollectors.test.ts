import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import type { MonitorEnv } from '../../api/monitor';

interface StubColumn {
  key?: string;
  title?: string;
  render?: (row: Record<string, unknown>) => unknown;
}

interface ConfirmOptions {
  content?: string;
  positiveText?: string;
  negativeText?: string;
  onPositiveClick?: () => void | Promise<void>;
}

const messageMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const dialogMock = vi.hoisted(() => ({
  warning: vi.fn<(options: ConfirmOptions) => void>(),
  info: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));

const api = vi.hoisted(() => ({
  getMonitorList: vi.fn(),
  getMonitorCapacity: vi.fn(),
  getLeakList: vi.fn(),
  restartMonitor: vi.fn(),
  disableMonitor: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      props: ['size', 'type', 'loading', 'disabled', 'secondary', 'ghost', 'block', 'attrType'],
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () =>
          h(
            'button',
            {
              type: 'button',
              disabled: Boolean(props.disabled),
              onClick: () => emit('click'),
            },
            [slots.icon?.(), slots.default?.()],
          );
      },
    }),
    NCheckbox: defineComponent({
      props: ['checked'],
      emits: ['update:checked'],
      setup(props, { slots }) {
        return () =>
          h('label', { class: 'n-checkbox-stub' }, [
            h('input', {
              type: 'checkbox',
              checked: Boolean(props.checked),
              onChange: (event: Event) => {
                void event;
              },
            }),
            slots.default?.(),
          ]);
      },
    }),
    NDataTable: defineComponent({
      props: ['columns', 'data', 'rowKey', 'pagination', 'bordered', 'singleLine', 'scrollX', 'size'],
      setup(props) {
        return () => {
          const columns = (props.columns ?? []) as StubColumn[];
          const rows = (props.data ?? []) as Array<Record<string, unknown>>;
          return h('table', { class: 'n-data-table-stub' }, [
            h(
              'thead',
              {},
              columns.map((column) => h('th', { key: column.key ?? column.title ?? '' }, column.title ?? '')),
            ),
            h(
              'tbody',
              {},
              rows.map((row, rowIndex) =>
                h(
                  'tr',
                  { key: rowIndex },
                  columns.map((column) => {
                    const cell =
                      typeof column.render === 'function'
                        ? column.render(row)
                        : String(row[column.key ?? ''] ?? '-');
                    return h(
                      'td',
                      { key: `${rowIndex}-${column.key ?? ''}` },
                      typeof cell === 'string' ? cell : (cell as ReturnType<typeof h>),
                    );
                  }),
                ),
              ),
            ),
          ]);
        };
      },
    }),
    NEmpty: defineComponent({
      props: ['description'],
      setup(props, { slots }) {
        return () =>
          h('div', { class: 'n-empty-stub' }, [
            String(props.description ?? ''),
            slots.extra?.(),
          ]);
      },
    }),
    NPopover: defineComponent({
      props: ['trigger', 'placement'],
      setup(_props, { slots }) {
        return () => h('div', { class: 'n-popover-stub' }, [slots.trigger?.(), slots.default?.()]);
      },
    }),
    NSpin: defineComponent({
      props: ['size'],
      setup: () => () => h('div', { class: 'n-spin-stub' }),
    }),
    useMessage: () => messageMock,
    useDialog: () => dialogMock,
  };
});

vi.mock('../../api/monitor', () => api);

import MonitorCollectors from './MonitorCollectors.vue';

const routerGo = vi.fn();
const originalConsoleRouter = (window as unknown as { ConsoleRouter?: unknown }).ConsoleRouter;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function env(overrides: MonitorEnv = {}): MonitorEnv {
  return {
    cluster_ip: '10.0.0.1',
    collect_ips: '10.0.0.1',
    version: '6.12.0',
    arch: 'x86_64',
    nodeCount: 3,
    monitor_enabled: 1,
    last_metric_time: new Date().toISOString(),
    monitor_nodes: { nodes: { '10.0.0.1': { nodeExporter: 'ok', processExporter: 'ok' } } },
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  window.ConsoleRouter = { go: routerGo, replaceTab: vi.fn() };
  api.getMonitorList.mockResolvedValue({ code: 0, data: [] });
  api.getMonitorCapacity.mockResolvedValue({ code: 0, data: null });
  api.getLeakList.mockResolvedValue({ code: 0, data: [] });
});

afterEach(() => {
  localStorage.clear();
  const target = window as unknown as Record<string, unknown>;
  if (originalConsoleRouter === undefined) delete target.ConsoleRouter;
  else target.ConsoleRouter = originalConsoleRouter;
  vi.restoreAllMocks();
});

describe('MonitorCollectors · 采集器运维', () => {
  it('挂载后显示加载提示，加载完成后渲染容量概况与已启用套数', async () => {
    const listDeferred = deferred<unknown>();
    api.getMonitorList.mockImplementation(() => listDeferred.promise);
    api.getMonitorCapacity.mockResolvedValue({
      code: 0,
      data: { used: 2, max: 8, remaining: 6, percent: 25, prometheus_status: 'ok' },
    });
    const w = mount(MonitorCollectors, { props: { reloadToken: 0 } });
    await nextTick();

    expect(w.text()).toContain('加载采集状态…');
    expect(w.find('.n-spin-stub').exists()).toBe(true);

    listDeferred.resolve({
      code: 0,
      data: [env(), env({ cluster_ip: '10.0.0.2', collect_ips: '10.0.0.2' })],
    });
    await flushPromises();
    expect(w.find('.monitor-cap-value').text()).toBe('2/8');
    expect(w.find('.monitor-cap-percent').text()).toBe('25%');
    expect(w.text()).toContain('已启用 2 套');
    expect(w.text()).toContain('🟢 Prometheus');
    expect(w.find('.n-spin-stub').exists()).toBe(false);
    w.unmount();
  });

  it('容量接口失败时显示「监控容量暂不可用」', async () => {
    api.getMonitorList.mockResolvedValue({ code: 0, data: [env()] });
    api.getMonitorCapacity.mockRejectedValue(new Error('容量接口失败'));
    const w = mount(MonitorCollectors, { props: { reloadToken: 0 } });
    await flushPromises();

    expect(w.text()).toContain('监控容量暂不可用');
    expect(w.find('.monitor-cap-value').exists()).toBe(false);
    expect(w.find('.n-data-table-stub').exists()).toBe(true);
    w.unmount();
  });

  it('采集状态加载失败时显示错误提示', async () => {
    api.getMonitorList.mockResolvedValue({ code: 1, msg: '采集状态加载失败' });
    const w = mount(MonitorCollectors, { props: { reloadToken: 0 } });
    await flushPromises();
    expect(w.find('[role="alert"]').text()).toBe('采集状态加载失败');
    expect(w.find('.n-data-table-stub').exists()).toBe(false);
    w.unmount();

    api.getMonitorList.mockRejectedValue(new Error('采集状态加载失败'));
    const w2 = mount(MonitorCollectors, { props: { reloadToken: 0 } });
    await flushPromises();
    expect(w2.find('[role="alert"]').text()).toBe('采集状态加载失败');
    w2.unmount();
  });

  it('按环境状态显示 Node Exporter 失败、采集超时与未启用标签', async () => {
    const now = new Date().toISOString();
    const envs: MonitorEnv[] = [
      {
        cluster_ip: '10.0.0.1',
        monitor_enabled: 1,
        last_metric_time: now,
        monitor_nodes: { nodes: { '10.0.0.1': { nodeExporter: 'failed', processExporter: 'ok' } } },
      },
      {
        cluster_ip: '10.0.0.2',
        monitor_enabled: 1,
        last_metric_time: '2020-01-01T00:00:00Z',
        monitor_nodes: { nodes: { '10.0.0.2': { nodeExporter: 'ok', processExporter: 'ok' } } },
      },
      {
        cluster_ip: '10.0.0.3',
        monitor_enabled: 0,
        last_metric_time: '2020-01-01T00:00:00Z',
        monitor_nodes: { nodes: { '10.0.0.3': { nodeExporter: 'ok', processExporter: 'ok' } } },
      },
    ];
    api.getMonitorList.mockResolvedValue({ code: 0, data: envs });
    const w = mount(MonitorCollectors, { props: { reloadToken: 0 } });
    await flushPromises();

    expect(w.findAll('.monitor-anomaly-tag').map((tag) => tag.text())).toEqual([
      '⚠️ Node Exporter失败 1',
      '⏱️ 采集超时 1',
      '⏸️ 未启用 1',
    ]);
    w.unmount();
  });

  it('无启用的采集器时显示空态', async () => {
    const w = mount(MonitorCollectors, { props: { reloadToken: 0 } });
    await flushPromises();

    expect(w.find('.n-empty-stub').text()).toBe('暂无已启用的采集器');
    expect(w.find('.n-data-table-stub').exists()).toBe(false);
    w.unmount();
  });

  it('表格渲染采集器行与操作按钮：采集详情/配置进程跳转、重启确认、停用确认并重新加载', async () => {
    api.getMonitorList.mockResolvedValue({ code: 0, data: [env()] });
    api.restartMonitor.mockResolvedValue({ code: 0, data: { successCount: 2, failCount: 0 } });
    api.disableMonitor.mockResolvedValue({ code: 0 });
    const w = mount(MonitorCollectors, { props: { reloadToken: 0 } });
    await flushPromises();

    expect(w.findAll('thead th').map((th) => th.text())).toEqual([
      '环境IP',
      '版本',
      '架构',
      '节点监控',
      '监控状态',
      'SSH',
      '泄露',
      '最后采集',
      '操作',
    ]);
    const row = w.find('tbody tr');
    expect(row.text()).toContain('10.0.0.1');
    expect(row.text()).toContain('6.12.0');
    expect(row.text()).toContain('x86_64');
    expect(row.text()).toContain('node 1/1 | proc 1/1 正常');

    const actionButtons = row.findAll('.monitor-collector-row-actions button');
    expect(actionButtons.map((b) => b.text())).toEqual(['采集详情', '重启', '配置进程', '停用']);

    await actionButtons[0].trigger('click');
    expect(routerGo).toHaveBeenCalledWith('monitor-detail', { clusterIp: '10.0.0.1' });

    await actionButtons[2].trigger('click');
    expect(routerGo).toHaveBeenCalledWith('monitor-processes', {
      clusterIp: '10.0.0.1',
      isEnable: 'false',
    });

    await actionButtons[1].trigger('click');
    expect(dialogMock.warning).toHaveBeenCalledTimes(1);
    const restartOptions = dialogMock.warning.mock.calls[0]?.[0];
    expect(restartOptions?.content).toBe('将重启所有节点的 exporter 进程，继续？');
    expect(restartOptions?.positiveText).toBe('确定');
    expect(restartOptions?.negativeText).toBe('取消');
    await restartOptions?.onPositiveClick?.();
    await flushPromises();
    expect(api.restartMonitor).toHaveBeenCalledWith('10.0.0.1');
    expect(messageMock.success).toHaveBeenCalledWith('重启完成：2 成功，0 失败');

    await actionButtons[3].trigger('click');
    expect(dialogMock.warning).toHaveBeenCalledTimes(2);
    const disableOptions = dialogMock.warning.mock.calls[1]?.[0];
    expect(disableOptions?.content).toBe('确定要停用该环境的监控吗？');
    await disableOptions?.onPositiveClick?.();
    await flushPromises();
    expect(api.disableMonitor).toHaveBeenCalledWith('10.0.0.1');
    expect(messageMock.success).toHaveBeenCalledWith('监控已停用');
    expect(api.getMonitorList).toHaveBeenCalledTimes(2);
    w.unmount();
  });

  it('重启与停用失败时 toast 错误提示，停用失败不重新加载', async () => {
    api.getMonitorList.mockResolvedValue({ code: 0, data: [env()] });
    api.restartMonitor.mockResolvedValue({ code: 1, msg: '无权限' });
    api.disableMonitor.mockResolvedValue({ code: 1, msg: '' });
    const w = mount(MonitorCollectors, { props: { reloadToken: 0 } });
    await flushPromises();

    const actionButtons = w.findAll('.monitor-collector-row-actions button');
    await actionButtons[1].trigger('click');
    const restartOptions = dialogMock.warning.mock.calls[0]?.[0];
    await restartOptions?.onPositiveClick?.();
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('重启失败: 无权限');

    await actionButtons[3].trigger('click');
    const disableOptions = dialogMock.warning.mock.calls[1]?.[0];
    await disableOptions?.onPositiveClick?.();
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('停用失败');
    expect(api.getMonitorList).toHaveBeenCalledTimes(1);
    w.unmount();
  });

  it('泄露列展示 leak-list 统计的数量，接口失败时仍渲染列表并显示占位', async () => {
    api.getMonitorList.mockResolvedValue({
      code: 0,
      data: [env({ cluster_ip: '10.0.0.1' }), env({ cluster_ip: '10.0.0.2', collect_ips: '10.0.0.2' })],
    });
    api.getLeakList.mockResolvedValue({
      code: 0,
      data: [
        { cluster_ip: '10.0.0.1', leak_count: 3 },
        { cluster_ip: '10.0.0.2', leak_count: 0 },
      ],
    });
    const w = mount(MonitorCollectors, { props: { reloadToken: 0 } });
    await flushPromises();

    expect(api.getLeakList).toHaveBeenCalledWith({ clusterIp: '', type: 'all' });
    const leakIndex = w.findAll('thead th').findIndex((th) => th.text() === '泄露');
    expect(leakIndex).toBeGreaterThanOrEqual(0);
    const rows = w.findAll('tbody tr');
    expect(rows[0].findAll('td')[leakIndex].text()).toBe('3');
    expect(rows[1].findAll('td')[leakIndex].text()).toBe('—');
    w.unmount();

    api.getLeakList.mockRejectedValueOnce(new Error('leak fail'));
    const w2 = mount(MonitorCollectors, { props: { reloadToken: 0 } });
    await flushPromises();
    expect(w2.find('.n-data-table-stub').exists()).toBe(true);
    expect(w2.find('[role="alert"]').exists()).toBe(false);
    const rows2 = w2.findAll('tbody tr');
    expect(rows2[0].findAll('td')[leakIndex].text()).toBe('—');
    w2.unmount();
  });

  it('reloadToken 变化时重新拉取采集器与容量', async () => {
    const w = mount(MonitorCollectors, { props: { reloadToken: 0 } });
    await flushPromises();
    expect(api.getMonitorList).toHaveBeenCalledTimes(1);
    expect(api.getMonitorCapacity).toHaveBeenCalledTimes(1);

    await w.setProps({ reloadToken: 1 });
    await flushPromises();
    expect(api.getMonitorList).toHaveBeenCalledTimes(2);
    expect(api.getMonitorCapacity).toHaveBeenCalledTimes(2);
    expect(api.getLeakList).toHaveBeenCalledTimes(2);
    w.unmount();
  });
});
