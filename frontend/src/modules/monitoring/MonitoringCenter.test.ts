import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      props: ['size', 'type', 'loading', 'disabled'],
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () =>
          h(
            'button',
            {
              class: 'n-button-stub',
              disabled: Boolean(props.disabled),
              onClick: () => emit('click'),
            },
            [slots.icon?.(), slots.default?.()],
          );
      },
    }),
    NSelect: defineComponent({
      props: ['value', 'options'],
      emits: ['update:value'],
      setup: (props, { emit }) => () =>
        h(
          'div',
          { class: 'n-select-stub', 'data-value': JSON.stringify(props.value) },
          ((props.options || []) as { label: string; value: string }[]).map((option) =>
            h(
              'button',
              {
                class: 'n-select-option-stub',
                'data-option': option.value,
                onClick: () => emit('update:value', option.value),
              },
              option.label,
            ),
          ),
        ),
    }),
    NDatePicker: defineComponent({
      props: ['value'],
      emits: ['update:value'],
      setup: () => () => h('div', { class: 'n-date-picker-stub' }),
    }),
    NEmpty: defineComponent({
      props: ['description'],
      setup(props, { slots }) {
        return () => h('div', { class: 'n-empty-stub' }, [
          props.description,
          slots.extra?.(),
        ]);
      },
    }),
    NSpin: defineComponent({
      setup: () => () => h('div', { class: 'n-spin-stub' }),
    }),
    NDataTable: defineComponent({
      props: ['columns', 'data'],
      setup: (props) => () =>
        h('table', { class: 'n-data-table-stub' }, [
          h(
            'thead',
            {},
            (props.columns || []).map((column: { title?: string }) =>
              h('th', {}, column.title),
            ),
          ),
          h(
            'tbody',
            {},
            (props.data || []).map((row: Record<string, unknown>) =>
              h(
                'tr',
                {},
                (props.columns || []).map(
                  (column: {
                    key?: string;
                    render?: (
                      row: Record<string, unknown>,
                    ) => string | undefined | ReturnType<typeof h>;
                  }) =>
                    h(
                      'td',
                      {},
                      typeof column.render === 'function'
                        ? column.render(row)
                        : String(row[column.key || ''] ?? ''),
                    ),
                ),
              ),
            ),
          ),
        ]),
    }),
    NTag: defineComponent({
      props: ['type', 'size', 'bordered'],
      setup(props, { slots }) {
        return () => h('span', { class: 'n-tag-stub', 'data-type': props.type }, slots.default?.());
      },
    }),
    NSwitch: defineComponent({
      props: ['value', 'disabled'],
      emits: ['update:value'],
      setup: () => () => h('button', { class: 'n-switch-stub' }),
    }),
    NInputNumber: defineComponent({
      props: ['value', 'min', 'max', 'size', 'step', 'showButton', 'disabled'],
      emits: ['update:value'],
      setup: () => () => h('input', { class: 'n-input-number-stub' }),
    }),
  };
});

vi.mock('../../components/RangeChart.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['series', 'unit', 'threshold', 'height'],
      setup: () => () => h('div', { class: 'mock-range-chart' }),
    }),
  };
});

import MonitoringCenter from './MonitoringCenter.vue';

const OVERVIEW = {
  items: [
    { id: 1, env_key: 'env1', cluster_ip: '10.0.0.1', monitored: true, bound: true },
    { id: 2, env_key: 'env2', cluster_ip: '10.0.0.2', monitored: false, bound: false },
  ],
  console_url: 'http://console.example/',
  upstream_available: true,
  can_write: true,
};

const BOARD = {
  jump_url: 'http://jump.example/',
  data_available: true,
  panels: [{ key: 'cpu', title: 'CPU使用率', unit: '%', series: [], threshold: null }],
};

const ALERTS = [
  { name: 'A告警', target: 'host1', severity: 'critical', state: 'firing', active_at: null, summary: '说明A' },
  { name: 'B告警', target: 'host2', severity: 'warning', state: 'pending', active_at: '2026-01-01T00:00:00Z', summary: '说明B' },
];

const ALERT_RULES = {
  rules: [
    {
      key: 'node_down', title: '主机采集不可达', category: '主机', description: '节点主机采集器不可达',
      enabled: true, threshold: null, threshold_min: null, threshold_max: null, threshold_unit: '',
      severity: 'critical', duration: '1m', default_threshold: null, default_severity: 'critical', default_duration: '1m',
    },
    {
      key: 'node_cpu_high', title: '主机 CPU 使用率过高', category: '主机', description: '主机 CPU 使用率持续超过阈值',
      enabled: false, threshold: 85, threshold_min: 1, threshold_max: 100, threshold_unit: '%',
      severity: 'warning', duration: '5m', default_threshold: 85, default_severity: 'warning', default_duration: '5m',
    },
  ],
  updated_by: 'admin',
  updated_at: '2026-01-01T00:00:00Z',
  rules_file: '/usr/local/prometheus/rules/ops-platform.yml',
  can_edit: true,
};

let fetchMock: ReturnType<typeof vi.fn>;

function setProduct(product: string) {
  (window as unknown as { PlatformProduct: unknown }).PlatformProduct = {
    current: () => product,
    select: vi.fn(),
    url: (s: string) => s,
    authenticate: vi.fn(),
    catalog: vi.fn(),
  };
}

function response(body: unknown, ok = true) {
  return Promise.resolve({ ok, json: async () => body });
}

beforeEach(() => {
  setProduct('hci');
  fetchMock = vi.fn((url: string) => {
    if (url === '/api/platform-monitor') return response(OVERVIEW);
    if (url.startsWith('/api/platform-monitor/host-dashboard/1')) return response(BOARD);
    if (url === '/api/platform-monitor/alerts') return response(ALERTS);
    if (url === '/api/platform-monitor/alert-rules') return response(ALERT_RULES);
    return response({ error: 'not found' }, false);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('MonitoringCenter · 监控看板', () => {
  it('加载清单后默认选第一个已接入环境并拉看板，渲染面板与跳转链接', async () => {
    const w = mount(MonitoringCenter, { props: { mode: 'dashboard' } });
    await flushPromises();

    expect(fetchMock.mock.calls[0][0]).toBe('/api/platform-monitor');
    expect(String(fetchMock.mock.calls[1][0])).toMatch(/^\/api\/platform-monitor\/host-dashboard\/1\?start=\d+&end=\d+$/);
    expect(w.text()).toContain('CPU使用率');
    expect(w.find('a.monitor-jump-link').attributes('href')).toBe('http://jump.example/');
    w.unmount();
  });

  it('没有环境时显示空态，不再请求看板', async () => {
    fetchMock.mockImplementation((url: string) =>
      url === '/api/platform-monitor'
        ? response({ ...OVERVIEW, items: [] })
        : response({ error: 'unexpected' }, false),
    );
    const w = mount(MonitoringCenter, { props: { mode: 'dashboard' } });
    await flushPromises();

    expect(w.text()).toContain('当前产品还没有环境');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    w.unmount();
  });

  it('清单请求失败时显示错误和重试按钮，点击可重试', async () => {
    let first = true;
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/platform-monitor' && first) {
        first = false;
        return Promise.reject(new Error('boom'));
      }
      if (url === '/api/platform-monitor') return response(OVERVIEW);
      if (url.startsWith('/api/platform-monitor/host-dashboard/1')) return response(BOARD);
      return response({ error: 'not found' }, false);
    });
    const w = mount(MonitoringCenter, { props: { mode: 'dashboard' } });
    await flushPromises();

    expect(w.find('.monitor-error').text()).toContain('boom');
    const retry = w.findAll('button').find((b) => b.text().includes('重试'));
    expect(retry).toBeTruthy();
    await retry!.trigger('click');
    await flushPromises();
    expect(fetchMock.mock.calls.filter((c) => c[0] === '/api/platform-monitor').length).toBe(2);
    w.unmount();
  });

  it('环境未接入监控时显示提示，可触发“接入监控”事件', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/platform-monitor') {
        return response({
          ...OVERVIEW,
          items: [{ id: 1, env_key: 'env1', cluster_ip: '10.0.0.1', monitored: false, bound: false }],
        });
      }
      return response({ error: 'unexpected' }, false);
    });
    const w = mount(MonitoringCenter, { props: { mode: 'dashboard' } });
    await flushPromises();

    expect(w.text()).toContain('env1 还没有接入监控采集');
    const events: CustomEvent[] = [];
    const listener = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener('dfx-monitor-open', listener);
    const btn = w.findAll('button').find((b) => b.text().includes('接入监控'));
    expect(btn).toBeTruthy();
    await btn!.trigger('click');
    window.removeEventListener('dfx-monitor-open', listener);
    expect(events).toHaveLength(1);
    expect(events[0].detail).toEqual({ clusterIp: '10.0.0.1' });
    w.unmount();
  });

  it('监控平台不可用/数据不可用时显示提示', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/platform-monitor') {
        return response({ ...OVERVIEW, upstream_available: false, connection_error: '连不上' });
      }
      if (url.startsWith('/api/platform-monitor/host-dashboard/1')) {
        return response({ ...BOARD, data_available: false, panels: [] });
      }
      return response({ error: 'unexpected' }, false);
    });
    const w = mount(MonitoringCenter, { props: { mode: 'dashboard' } });
    await flushPromises();

    expect(w.text()).toContain('监控平台暂不可用');
    expect(w.text()).toContain('连不上');
    expect(w.text()).toContain('没有任何主机指标');
    w.unmount();
  });

  it('未选择产品时提示选择产品，不发起请求', async () => {
    setProduct('');
    const w = mount(MonitoringCenter, { props: { mode: 'dashboard' } });
    await flushPromises();

    expect(w.text()).toContain('请先在顶部「产品库」选择产品。');
    expect(fetchMock).not.toHaveBeenCalled();
    w.unmount();
  });
});

describe('MonitoringCenter · 告警中心', () => {
  it('加载告警列表并渲染告警状态', async () => {
    const w = mount(MonitoringCenter, { props: { mode: 'alerts' } });
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith('/api/platform-monitor/alerts', {
      credentials: 'same-origin',
      signal: expect.anything(),
    });
    expect(w.text()).toContain('A告警');
    expect(w.text()).toContain('告警中');
    expect(w.text()).toContain('待触发');
    expect(w.text()).toContain('说明A');
    expect(w.text()).toContain('当前告警');
    expect(w.text()).toContain('共 2 条');
    expect(w.text()).toContain('已启用告警规则');
    expect(w.text()).toContain('1 /');
    expect(w.text()).toContain('告警规则配置');
    expect(w.text()).toContain('主机 CPU 使用率过高');
    const severityTags = w.findAll('.alert-severity-tag');
    expect(severityTags.map((tag) => tag.attributes('data-type'))).toEqual(['error', 'warning']);
    const stateTags = w.findAll('.alert-state-tag');
    expect(stateTags.map((tag) => tag.attributes('data-type'))).toEqual(['error', 'warning']);
    w.unmount();
  });

  it('告警为空时显示空态', async () => {
    fetchMock.mockImplementation((url: string) =>
      url === '/api/platform-monitor/alerts'
        ? response([])
        : url === '/api/platform-monitor/alert-rules'
          ? response(ALERT_RULES)
          : response({ error: 'unexpected' }, false),
    );
    const w = mount(MonitoringCenter, { props: { mode: 'alerts' } });
    await flushPromises();

    expect(w.text()).toContain('当前筛选下没有告警');
    expect(w.text()).toContain('共 0 条');
    w.unmount();
  });

  it('告警加载失败时显示错误并可重试', async () => {
    let first = true;
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/platform-monitor/alert-rules') return response(ALERT_RULES);
      if (url === '/api/platform-monitor/alerts' && first) {
        first = false;
        return response({ error: '告警查询失败' }, false);
      }
      if (url === '/api/platform-monitor/alerts') return response(ALERTS);
      return response({ error: 'not found' }, false);
    });
    const w = mount(MonitoringCenter, { props: { mode: 'alerts' } });
    await flushPromises();

    expect(w.find('.monitor-error').text()).toContain('告警查询失败');
    const retry = w.findAll('button').find((b) => b.text().includes('重试'));
    expect(retry).toBeTruthy();
    await retry!.trigger('click');
    await flushPromises();
    expect(w.text()).toContain('A告警');
    w.unmount();
  });

  it('实时告警可确认，成功后标记已确认并提示', async () => {
    const toast = vi.fn();
    window.showToast = toast;
    const ackCalls: { url: string; init?: RequestInit }[] = [];
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/platform-monitor/alerts') {
        return response([
          { key: 'alert-key-1', name: 'A告警', target: 'host1', severity: 'critical', state: 'firing', active_at: null, summary: '说明A', acked: false },
          { key: 'alert-key-2', name: 'B告警', target: 'host2', severity: 'warning', state: 'pending', active_at: null, summary: '说明B', acked: true, acked_by: 'qa' },
        ]);
      }
      if (url === '/api/platform-monitor/alerts/ack') {
        ackCalls.push({ url, init });
        return response({ key: 'alert-key-1', acked: true, acked_by: 'qa', acked_at: '2026-12-21T22:00:00Z' });
      }
      if (url === '/api/platform-monitor/alert-rules') return response(ALERT_RULES);
      return response({ error: 'not found' }, false);
    });
    const w = mount(MonitoringCenter, { props: { mode: 'alerts' } });
    await flushPromises();

    expect(w.findAll('.alert-ack-tag')).toHaveLength(1);
    const buttons = w.findAll('.alert-ack-btn');
    expect(buttons).toHaveLength(1);
    await buttons[0].trigger('click');
    await flushPromises();

    expect(ackCalls).toHaveLength(1);
    expect(ackCalls[0].init?.method).toBe('POST');
    expect(ackCalls[0].init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(ackCalls[0].init?.body).toBe('{"key":"alert-key-1"}');
    expect(w.findAll('.alert-ack-tag')).toHaveLength(2);
    expect(w.findAll('.alert-ack-btn')).toHaveLength(0);
    expect(toast).toHaveBeenCalledWith('告警已确认', 'success');
    w.unmount();
  });

  it('确认失败时提示错误且不标记已确认', async () => {
    const toast = vi.fn();
    window.showToast = toast;
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/platform-monitor/alerts') {
        return response([
          { key: 'alert-key-1', name: 'A告警', target: 'host1', severity: 'critical', state: 'firing', active_at: null, summary: '说明A', acked: false },
        ]);
      }
      if (url === '/api/platform-monitor/alerts/ack') {
        return response({ error: '告警已恢复，无法确认' }, false);
      }
      if (url === '/api/platform-monitor/alert-rules') return response(ALERT_RULES);
      return response({ error: 'not found' }, false);
    });
    const w = mount(MonitoringCenter, { props: { mode: 'alerts' } });
    await flushPromises();

    await w.find('.alert-ack-btn').trigger('click');
    await flushPromises();
    expect(toast).toHaveBeenCalledWith('告警已恢复，无法确认', 'error');
    expect(w.findAll('.alert-ack-tag')).toHaveLength(0);
    expect(w.findAll('.alert-ack-btn')).toHaveLength(1);
    w.unmount();
  });

  it('可在实时告警、历史告警、告警配置三个维度间切换', async () => {
    const historyCalls: string[] = [];
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/platform-monitor/alerts') return response([]);
      if (url.startsWith('/api/platform-monitor/alerts/history')) {
        historyCalls.push(url);
        return response([
          { key: 'h1', name: '历史A', target: 'host1', severity: 'critical', state: 'firing', active_at: '2026-12-21T00:00:00Z', resolved_at: '', duration_seconds: 120, acked: false },
          { key: 'h2', name: '历史B', target: 'host2', severity: 'warning', state: 'resolved', active_at: '2026-12-20T00:00:00Z', resolved_at: '2026-12-20T02:00:00Z', duration_seconds: 7200, acked: true, acked_by: 'qa' },
        ]);
      }
      if (url === '/api/platform-monitor/alert-rules') return response(ALERT_RULES);
      return response({ error: 'not found' }, false);
    });
    const w = mount(MonitoringCenter, { props: { mode: 'alerts' } });
    await flushPromises();

    const tabs = w.findAll('.alert-dim-tab');
    expect(tabs.map((tab) => tab.text())).toEqual(['实时告警', '历史告警', '告警配置']);
    expect(tabs.map((tab) => tab.attributes('aria-selected'))).toEqual(['true', 'false', 'false']);
    expect(w.find('[data-alert-dimension="live"]').attributes('style') ?? '').not.toContain('display: none');

    await tabs[1].trigger('click');
    await flushPromises();
    expect(historyCalls).toHaveLength(1);
    expect(historyCalls[0]).toMatch(/^\/api\/platform-monitor\/alerts\/history\?start=\d+&end=\d+$/);
    const historyPanel = w.find('[data-alert-dimension="history"]');
    expect(historyPanel.attributes('style') ?? '').not.toContain('display: none');
    expect(w.find('[data-alert-dimension="live"]').attributes('style') ?? '').toContain('display: none');
    expect(historyPanel.text()).toContain('历史告警');
    expect(historyPanel.text()).toContain('共 2 条');
    expect(historyPanel.text()).toContain('历史A');
    expect(historyPanel.text()).toContain('历史B');
    expect(historyPanel.text()).toContain('已恢复');
    expect(historyPanel.text()).toContain('2 分钟');
    expect(historyPanel.text()).toContain('2 小时');
    expect(historyPanel.text()).toContain('已确认');
    expect(historyPanel.text()).toContain('未确认');
    expect(w.findAll('.alert-history-state-tag').map((tag) => tag.attributes('data-type'))).toEqual([
      'error',
      'success',
    ]);
    expect(w.find('.monitor-history-controls .n-select-stub').attributes('data-value')).toBe('"7d"');

    const rangeSelect = w.find('.monitor-history-controls .n-select-stub');
    await rangeSelect.find('[data-option="24h"]').trigger('click');
    await flushPromises();
    expect(historyCalls).toHaveLength(2);

    await tabs[2].trigger('click');
    await flushPromises();
    expect(w.find('[data-alert-dimension="config"]').attributes('style') ?? '').not.toContain('display: none');
    expect(w.find('[data-alert-dimension="config"]').text()).toContain('告警规则配置');
    w.unmount();
  });

  it('历史告警为空时显示空态', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/platform-monitor/alerts') return response([]);
      if (url.startsWith('/api/platform-monitor/alerts/history')) return response([]);
      if (url === '/api/platform-monitor/alert-rules') return response(ALERT_RULES);
      return response({ error: 'not found' }, false);
    });
    const w = mount(MonitoringCenter, { props: { mode: 'alerts' } });
    await flushPromises();

    await w.findAll('.alert-dim-tab')[1].trigger('click');
    await flushPromises();
    expect(w.find('[data-alert-dimension="history"]').text()).toContain('所选时间范围内没有历史告警');
    w.unmount();
  });
});
