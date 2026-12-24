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
    NSpin: defineComponent({
      setup: () => () => h('div', { class: 'n-spin-stub' }),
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
  '/api/platform-monitor/alerts': [
    {
      name: '主机 CPU 使用率过高',
      target: '192.0.2.60:9100',
      severity: 'critical',
      state: 'firing',
      summary: 'CPU 使用率 93%',
      active_at: '2026-11-20T08:05:00Z',
    },
    {
      name: '进程采集不可达',
      target: '192.0.2.61',
      severity: 'warning',
      state: 'pending',
      summary: '',
      active_at: '2026-11-20T08:10:00Z',
    },
  ],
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
  it('并发请求 8 个看板接口，指标/面板/状态/更新时间按原口径渲染', async () => {
    const w = await mountPage();

    expect(fetchMock).toHaveBeenCalledTimes(8);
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

    expect(w.find('#dashboard-status').text()).toBe('监控告警 2 条（告警中 1） · 已列出近 24 小时最近 2 条异常');
    expect(w.find('#dashboard-status').attributes('data-status')).toBe('warning');
    expect(w.find('#dashboard-update-time').text()).not.toBe('—');

    expect(w.find('#dashboard-ops-summary').text()).toContain('巡检记录');
    expect(w.find('#dashboard-ops-summary').text()).toContain('21');
    expect(w.find('#dashboard-ops-summary').text()).toContain('疑似缺陷环境');
    expect(w.find('#dashboard-ops-summary').text()).toContain('启用巡检 1/27');
    expect(w.find('#dashboard-ops-summary').text()).toContain('日志采集 2/27');
    expect(w.find('#dashboard-ops-summary').text()).toContain('有待确认结果 1 个环境');

    expect(w.find('#dashboard-testclaw-summary').text()).toContain('已完成');
    expect(w.find('#dashboard-testclaw-summary').text()).toContain('15');
    expect(w.find('#dashboard-testclaw-summary').find('.ring')).toBeTruthy();
    expect(w.find('#dashboard-testclaw-summary').findAll('.ring .val').length).toBe(4);
    expect(w.find('#dashboard-monitor-summary').text()).toContain('无离线告警');
    expect(w.find('#dashboard-monitor-summary').text()).toContain('24');
    expect(w.find('#dashboard-kpi-grid').text()).toContain('采集失败 1 · 告警中 1');
    expect(w.find('#dashboard-issue-summary').text()).toContain('17/21');
    expect(w.find('#dashboard-issue-summary').text()).toContain('192.0.2.35');
    expect(w.find('#dashboard-issue-summary').find('.ring')).toBeTruthy();

    // 全景观测：真实数据驱动的链路节点与编排步骤
    const panorama = w.find('#dashboard-panorama');
    expect(panorama.exists()).toBe(true);
    expect(panorama.text()).toContain('HCI&SCP 集群');
    expect(panorama.text()).toContain('27 台');
    expect(panorama.text()).toContain('运维编排');
    expect(panorama.text()).toContain('纳管 27 台 · 问题 4');
    for (const step of ['统一纳管', '自动巡检', '智能归因', '监控采集', '全量回归']) {
      expect(panorama.text()).toContain(step);
    }
    expect(panorama.findAll('.pnode-num').map((n) => n.text())).toEqual(['17', '2', '20', '2']);
    // 链路双向箭头：5 条链路各 1 个正向 + 1 个回流
    expect(panorama.findAll('.arrow')).toHaveLength(10);
    expect(panorama.findAll('.arrow-rev')).toHaveLength(5);

    expect(w.text()).toContain('采集异常测试记录');
    expect(w.text()).toContain('环境存储容量预警');
    expect(w.find('#dashboard-issue-summary a').attributes('href')).toBe('#/environments?envIp=192.0.2.35');
    // 告警行在前：严重告警（firing）→ 警告告警（pending）→ 异常行
    const rows = w.findAll('.dashboard-attention-list .anom-item');
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.attributes('data-kind'))).toEqual(['alert', 'alert', 'anomaly', 'anomaly']);
    expect(rows[0].text()).toContain('主机 CPU 使用率过高');
    expect(rows[0].find('.anom-state').text()).toBe('告警中');
    expect(rows[0].find('.anom-state').attributes('data-state')).toBe('firing');
    expect(rows[0].find('a.dashboard-env-link').attributes('href')).toBe('#/environments?envIp=192.0.2.60');
    expect(rows[0].find('a.anom-go').attributes('href')).toBe('#/monitor?tab=alerts');
    expect(rows[1].find('.anom-state').text()).toBe('待触发');
    expect(rows[1].find('a.anom-go').attributes('href')).toBe('#/monitor?tab=alerts');
    expect(rows[2].find('a.dashboard-env-link').attributes('href')).toBe('#/environments?envIp=192.0.2.35');
    expect(w.find('.dashboard-attention-list a.dashboard-env-link').attributes('href')).toBe('#/environments?envIp=192.0.2.60');
    expect(w.findAll('.anom-tag').map((t) => t.text())).toEqual(['严重', '警告', '严重', '警告']);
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

    expect(fetchMock).toHaveBeenCalledTimes(16);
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

  it('告警与异常都为空时显示空态与成功状态', async () => {
    currentData['/api/dashboard/anomalies?limit=6'] = { data: [] };
    currentData['/api/platform-monitor/alerts'] = [];
    const w = await mountPage();

    expect(w.find('#dashboard-status').text()).toBe('暂无监控告警 · 近 24 小时暂无异常记录');
    expect(w.find('#dashboard-status').attributes('data-status')).toBe('success');
    expect(w.find('#dashboard-activity-list').text()).toContain('暂无近期告警与异常');
    w.unmount();
  });

  it('仅告警为空时仍显示异常列表，状态提示暂无监控告警', async () => {
    currentData['/api/platform-monitor/alerts'] = [];
    const w = await mountPage();

    expect(w.find('#dashboard-status').text()).toBe('暂无监控告警 · 已列出近 24 小时最近 2 条异常');
    expect(w.findAll('.dashboard-attention-list .anom-item')).toHaveLength(2);
    expect(w.find('#dashboard-kpi-grid').text()).toContain('采集失败 1');
    expect(w.find('#dashboard-kpi-grid').text()).toContain('告警中 0');
    expect(w.find('#dashboard-panorama').text()).toContain('暂无监控告警');
    w.unmount();
  });

  it('告警与异常列表最多展示 20 条，头部计数仍按完整数据统计', async () => {
    currentData['/api/platform-monitor/alerts'] = Array.from({ length: 25 }, (_, i) => ({
      name: `主机 CPU 使用率过高 ${i + 1}`,
      target: `192.0.2.${100 + i}:9100`,
      severity: i < 20 ? 'critical' : 'warning',
      state: i < 20 ? 'firing' : 'pending',
      summary: '',
      active_at: '2026-11-20T08:05:00Z',
    }));
    const w = await mountPage();

    const rows = w.findAll('.dashboard-attention-list .anom-item');
    expect(rows).toHaveLength(20);
    expect(rows.filter((r) => r.attributes('data-kind') === 'alert')).toHaveLength(18);
    expect(rows.filter((r) => r.attributes('data-kind') === 'anomaly')).toHaveLength(2);
    expect(rows[0].text()).toContain('主机 CPU 使用率过高 1');
    expect(w.find('.row-anoms').text()).toContain('告警中 20 · 待触发 5');
    expect(w.find('#dashboard-status').text()).toBe('监控告警 25 条（告警中 20） · 已列出近 24 小时最近 2 条异常');
    expect(w.findAll('.pnode-num').map((n) => n.text())[3]).toBe('25');
    w.unmount();
  });

  it('异常条数达到上限时与告警合计不超过 20 条', async () => {
    currentData['/api/platform-monitor/alerts'] = Array.from({ length: 25 }, (_, i) => ({
      name: `主机内存使用率过高 ${i + 1}`,
      target: `192.0.3.${100 + i}:9100`,
      severity: 'critical',
      state: 'firing',
      summary: '',
      active_at: '2026-11-20T08:05:00Z',
    }));
    currentData['/api/dashboard/anomalies?limit=6'] = {
      data: Array.from({ length: 6 }, (_, i) => ({
        level: i % 2 ? 'critical' : 'warning',
        message: `异常记录 ${i + 1}`,
        env_ip: `192.0.4.${10 + i}`,
        time: '2026-11-20T08:00:00Z',
      })),
    };
    const w = await mountPage();

    const rows = w.findAll('.dashboard-attention-list .anom-item');
    expect(rows).toHaveLength(20);
    expect(rows.filter((r) => r.attributes('data-kind') === 'alert')).toHaveLength(14);
    expect(rows.filter((r) => r.attributes('data-kind') === 'anomaly')).toHaveLength(6);
    w.unmount();
  });

  it('监控告警接口失败时提示监控告警，异常列表仍展示且不出现告警计数', async () => {
    currentData['/api/platform-monitor/alerts'] = undefined;
    const w = await mountPage();

    const status = w.find('#dashboard-status').text();
    expect(status).toContain('刷新失败');
    expect(status).toContain('监控告警');
    expect(status).not.toContain('告警中 0');
    const nums = w.findAll('.pnode-num').map((n) => n.text());
    expect(nums[3]).toBe('—');
    expect(w.findAll('.dashboard-attention-list .anom-item')).toHaveLength(2);
    expect(w.find('#dashboard-kpi-grid').text()).not.toContain('告警中');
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

  it('全景观测暂停按钮冻结并恢复动态效果，按钮文案与状态同步切换', async () => {
    const w = await mountPage();
    const panorama = w.find('#dashboard-panorama');
    const btn = panorama.find('.pano-motion-toggle');
    const svg = panorama.find('svg.pano-svg').element as SVGSVGElement;
    const pause = vi.fn();
    const unpause = vi.fn();
    Object.assign(svg, { pauseAnimations: pause, unpauseAnimations: unpause });

    expect(btn.text()).toBe('暂停');
    expect(panorama.classes()).not.toContain('is-pano-paused');

    await btn.trigger('click');
    expect(panorama.classes()).toContain('is-pano-paused');
    expect(pause).toHaveBeenCalledTimes(1);
    expect(unpause).not.toHaveBeenCalled();
    expect(btn.text()).toBe('继续');

    await btn.trigger('click');
    expect(panorama.classes()).not.toContain('is-pano-paused');
    expect(unpause).toHaveBeenCalledTimes(1);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(btn.text()).toBe('暂停');
    w.unmount();
  });

  it('进入看板事件触发刷新，离开事件中止在途请求', async () => {
    const w = await mountPage();
    expect(fetchMock).toHaveBeenCalledTimes(8);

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
    expect(fetchMock).toHaveBeenCalledTimes(16);
    expect(signals.length).toBe(8);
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
    for (const label of ['监控覆盖', '环境状态', '运维配置', '测试套', '巡检记录', '近期异常', '巡检结果', '监控告警']) {
      expect(status).toContain(label);
    }
    expect(w.find('#dashboard-update-time').text()).toBe('—');
    w.unmount();
  });
});
