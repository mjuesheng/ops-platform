import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      props: ['size', 'type', 'loading'],
      emits: ['click'],
      setup(_props, { slots, emit }) {
        return () =>
          h('button', { class: 'n-button-stub', onClick: () => emit('click') }, [
            slots.icon?.(),
            slots.default?.(),
          ]);
      },
    }),
    NSelect: defineComponent({
      props: ['value', 'options'],
      emits: ['update:value'],
      setup: (props) => () => h('div', { class: 'n-select-stub', 'data-value': JSON.stringify(props.value) }),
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
      props: ['type'],
      setup(props, { slots }) {
        return () => h('span', { class: 'n-tag-stub', 'data-type': props.type }, slots.default?.());
      },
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
    const tags = w.findAll('.n-tag-stub');
    expect(tags.length).toBe(2);
    expect(tags[0].attributes('data-type')).toBe('error');
    expect(tags[1].attributes('data-type')).toBe('warning');
    w.unmount();
  });

  it('告警为空时显示空态', async () => {
    fetchMock.mockImplementation((url: string) =>
      url === '/api/platform-monitor/alerts' ? response([]) : response({ error: 'unexpected' }, false),
    );
    const w = mount(MonitoringCenter, { props: { mode: 'alerts' } });
    await flushPromises();

    expect(w.text()).toContain('当前筛选下没有告警');
    w.unmount();
  });
});
