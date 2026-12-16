import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, enableAutoUnmount } from '@vue/test-utils';
import { createRouter, createWebHashHistory } from 'vue-router';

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
    NCard: defineComponent({
      setup(_, { slots }) {
        return () => h('div', { class: 'n-card-stub' }, slots.default?.());
      },
    }),
    NStatistic: defineComponent({
      props: ['label'],
      setup(props, { slots }) {
        return () =>
          h('div', { class: 'n-statistic-stub', 'data-label': props.label }, [
            h('div', { class: 'n-statistic-label' }, props.label),
            h('div', { class: 'n-statistic-value' }, slots.default?.()),
          ]);
      },
    }),
    NAlert: defineComponent({
      props: ['type', 'showIcon'],
      setup(props, { slots, attrs }) {
        return () =>
          h('div', { ...attrs, class: ['n-alert-stub', attrs.class], 'data-type': props.type }, slots.default?.());
      },
    }),
    NEmpty: defineComponent({
      props: ['description'],
      setup(props) {
        return () => h('div', { class: 'n-empty-stub' }, props.description);
      },
    }),
    NSpin: defineComponent({
      setup: () => () => h('div', { class: 'n-spin-stub' }),
    }),
    NTag: defineComponent({
      props: ['type', 'size'],
      setup(props, { slots }) {
        return () => h('span', { class: 'n-tag-stub', 'data-type': props.type }, slots.default?.());
      },
    }),
  };
});

import DashboardPage from './DashboardPage.vue';

const INITIAL: Record<string, unknown> = {
  '/api/dashboard/monitor-summary': { total: 21, monitored: 17, collectErrors: ['192.0.2.35'] },
  '/api/dashboard/health-summary': { total: 27, offlineAlerts: 3, storageAlerts: 2 },
  '/api/dashboard/ops-summary': { total: 27, anyEnabled: 22, issueCount: 4, inspectEnabled: 1, collectEnabled: 2 },
  '/api/dashboard/summary': { suite: { total: 20, completed: 15, failed: 3, running: 1, pending: 1, interrupted: 0 } },
  '/api/testclaw/stats': {
    stability: { total: 12, completed: 8, unconfirmed: 2 },
    reliability: { total: 9, completed: 6, unconfirmed: 1 },
  },
  '/api/dashboard/anomalies?limit=6': {
    data: [
      { level: 'critical', message: '采集异常测试记录', env_ip: '192.0.2.35', time: '2026-11-20T08:00:00Z' },
      { level: 'warning', message: '环境存储容量预警', env_ip: '192.0.2.42', time: '2026-11-20T09:00:00Z' },
    ],
  },
  '/api/testclaw/env-stats': { data: [{ suspected_bug: 1, pending: 0 }, { suspected_bug: 0, pending: 2 }] },
};

let currentData: Record<string, unknown>;
let fetchMock: ReturnType<typeof vi.fn>;
let router: ReturnType<typeof createRouter>;

const EmptyRoute = { render: () => null };

function createTestRouter() {
  return createRouter({
    history: createWebHashHistory(),
    routes: ['dashboard', 'monitor', 'environments', 'ops', 'test-suite'].map((name) => ({
      path: `/${name}`,
      name,
      component: EmptyRoute,
    })),
  });
}

function keyFor(url: string): string {
  const u = String(url);
  return Object.keys(currentData).find((key) => u === key || u.startsWith(key.split('?')[0])) || u;
}

beforeEach(() => {
  currentData = JSON.parse(JSON.stringify(INITIAL));
  window.API_BASE = '';
  router = createTestRouter();
  fetchMock = vi.fn((url: string) => {
    const key = keyFor(url);
    if (currentData[key] === undefined) {
      return Promise.resolve({ ok: false, status: 404, json: async () => ({ error: 'not found' }) });
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => currentData[key] });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

enableAutoUnmount(afterEach);

async function mountPage() {
  await router.push('/dashboard');
  await router.isReady();
  const w = mount(DashboardPage, { global: { plugins: [router] } });
  await flushPromises();
  await flushPromises();
  return w;
}

describe('DashboardPage · 加载与指标', () => {
  it('并发请求 7 个看板接口，指标/面板/状态/更新时间按原口径渲染', async () => {
    const w = await mountPage();

    expect(fetchMock).toHaveBeenCalledTimes(7);
    for (const path of Object.keys(INITIAL)) {
      expect(fetchMock.mock.calls.some((c) => String(c[0]) === path)).toBe(true);
    }
    const kpis = w.find('#dashboard-kpi-grid');
    expect(kpis.text()).toContain('75%');
    expect(kpis.text()).toContain('24/27');
    expect(kpis.text()).toContain('17');
    expect(kpis.text()).toContain('测试套');
    expect(kpis.findAll('a.metric-link').map((a) => a.attributes('href'))).toEqual([
      '#/test-suite', '#/ops', '#/environments', '#/monitor',
    ]);

    expect(w.find('#dashboard-status').text()).toBe('已列出近 24 小时最近 2 条异常');
    expect(w.find('#dashboard-status').attributes('data-type')).toBe('warning');
    expect(w.find('#dashboard-update-time').text()).not.toBe('—');

    expect(w.find('#dashboard-ops-summary').text()).toContain('巡检记录');
    expect(w.find('#dashboard-ops-summary').text()).toContain('21');
    expect(w.find('#dashboard-ops-summary').text()).toContain('疑似缺陷环境');
    expect(w.find('#dashboard-ops-summary').text()).toContain('启用巡检 1/27');
    expect(w.find('#dashboard-ops-summary').text()).toContain('日志采集 2/27');
    expect(w.find('#dashboard-ops-summary').text()).toContain('有待确认结果 1 个环境');

    expect(w.find('#dashboard-testclaw-summary').text()).toContain('已完成');
    expect(w.find('#dashboard-testclaw-summary').text()).toContain('15');
    expect(w.find('#dashboard-testclaw-summary').find('.dashboard-distribution')).toBeTruthy();
    expect(w.find('#dashboard-monitor-summary').text()).toContain('无离线告警');
    expect(w.find('#dashboard-monitor-summary').text()).toContain('24');
    expect(w.find('#dashboard-issue-summary').text()).toContain('17/21');
    expect(w.find('#dashboard-issue-summary').text()).toContain('192.0.2.35');

    expect(w.text()).toContain('采集异常测试记录');
    expect(w.text()).toContain('环境存储容量预警');
    expect(w.find('#dashboard-issue-summary a').attributes('href')).toBe('#/environments?envIp=192.0.2.35');
    expect(w.find('.dashboard-attention-list a.dashboard-env-link').attributes('href')).toBe('#/environments?envIp=192.0.2.35');
    expect(w.findAll('.n-tag-stub').map((t) => t.text())).toEqual(['严重', '警告']);
    w.unmount();
  });

  it('刷新按钮重新拉取数据并更新指标', async () => {
    const w = await mountPage();
    expect(w.find('#dashboard-kpi-grid').text()).toContain('75%');

    currentData['/api/dashboard/summary'] = {
      suite: { total: 20, completed: 10, failed: 8, running: 1, pending: 1 },
    };
    const refresh = w.findAll('button').find((b) => b.text().includes('刷新'))!;
    await refresh.trigger('click');
    await flushPromises();
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledTimes(14);
    expect(w.find('#dashboard-kpi-grid').text()).toContain('50%');
    w.unmount();
  });

  it('某个接口失败时状态显示失败模块，之前成功的指标保留', async () => {
    const w = await mountPage();
    currentData['/api/dashboard/summary'] = undefined;
    const refresh = w.findAll('button').find((b) => b.text().includes('刷新'))!;
    await refresh.trigger('click');
    await flushPromises();
    await flushPromises();

    expect(w.find('#dashboard-status').text()).toContain('测试套');
    // 失败时旧值保留
    expect(w.find('#dashboard-kpi-grid').text()).toContain('75%');
    w.unmount();
  });

  it('异常为空时显示空态与成功状态', async () => {
    currentData['/api/dashboard/anomalies?limit=6'] = { data: [] };
    const w = await mountPage();

    expect(w.find('#dashboard-status').text()).toBe('近 24 小时暂无异常记录');
    expect(w.find('#dashboard-status').attributes('data-type')).toBe('success');
    expect(w.find('#dashboard-activity-list').text()).toContain('暂无近期异常');
    w.unmount();
  });
});

describe('DashboardPage · 交互与生命周期', () => {
  it('查看告警按钮通过 vue-router 跳到 monitor 的 alerts 标签', async () => {
    const w = await mountPage();
    const push = vi.spyOn(router, 'push');
    const btn = w.findAll('button').find((b) => b.text().includes('查看告警'))!;
    await btn.trigger('click');
    expect(push).toHaveBeenCalledWith({ name: 'monitor', query: { tab: 'alerts' } });
    w.unmount();
  });

  it('进入看板事件触发刷新，离开事件中止在途请求', async () => {
    const w = await mountPage();
    expect(fetchMock).toHaveBeenCalledTimes(7);

    let release: (value: unknown) => void = () => {};
    const signals: AbortSignal[] = [];
    fetchMock.mockImplementation((_url: string, init?: { signal?: AbortSignal }) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise((resolve) => {
        release = resolve;
      });
    });

    window.dispatchEvent(new Event('dashboard-activate'));
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledTimes(14);
    expect(signals.length).toBe(7);
    expect(signals.every((s) => !s.aborted)).toBe(true);

    window.dispatchEvent(new Event('dashboard-deactivate'));
    expect(signals.every((s) => s.aborted)).toBe(true);
    release({ ok: true, json: async () => ({}) });
    w.unmount();
  });

  it('刷新失败（全部接口失败）时状态包含所有模块名且不更新时间', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve({ ok: false, status: 503, json: async () => ({ error: 'down' }) }),
    );
    const w = await mountPage();
    const status = w.find('#dashboard-status').text();
    expect(status).toContain('刷新失败');
    for (const label of ['监控覆盖', '环境状态', '运维配置', '测试套', '巡检记录', '近期异常', '巡检结果']) {
      expect(status).toContain(label);
    }
    expect(w.find('#dashboard-update-time').text()).toBe('—');
    w.unmount();
  });
});
