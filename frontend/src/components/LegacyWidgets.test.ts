import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent, h, nextTick } from 'vue';

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      props: ['size', 'type', 'loading'],
      setup(props, { slots }) {
        return () => h('button', { 'data-type': props.type, 'data-size': props.size }, [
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
        return () => h('div', { class: 'n-statistic-stub', 'data-label': props.label }, slots.default?.());
      },
    }),
    NEmpty: defineComponent({
      props: ['description'],
      setup(props) {
        return () => h('div', { class: 'n-empty-stub' }, props.description);
      },
    }),
    NSpin: defineComponent({
      setup(_, { slots }) {
        return () => h('div', { class: 'n-spin-stub' }, slots.description?.());
      },
    }),
  };
});

vi.mock('./ListPagination.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({ props: ['host'], setup: () => () => h('div', { class: 'mock-pagination' }, '分页') }) };
});
vi.mock('./SmartTable.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({ props: ['host'], setup: () => () => h('div', { class: 'mock-smart-table' }, '表格') }) };
});
vi.mock('../modules/monitoring/InventoryPanel.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({ setup: () => () => h('div', { class: 'mock-inventory' }, '清单') }) };
});
vi.mock('../modules/monitoring/MonitoringCenter.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['mode'],
      setup: (props) => () => h('div', { class: 'mock-monitor', 'data-mode': props.mode }, '监控'),
    }),
  };
});
vi.mock('../modules/ops/OpsTimeRange.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['start', 'end', 'preset'],
      emits: ['change'],
      setup: (props, { emit }) => () =>
        h('button', {
          class: 'mock-time-range',
          'data-start': props.start,
          'data-end': props.end,
          'data-preset': props.preset,
          onClick: () => emit('change', { start: 's', end: 'e', preset: 'p' }),
        }, '时间'),
    }),
  };
});
vi.mock('../modules/personnel/PersonnelPage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['onOpenSuites'],
      setup: (props) => () =>
        h('button', { class: 'mock-personnel', onClick: () => props.onOpenSuites?.('张三') }, '人员'),
    }),
  };
});
vi.mock('../modules/dashboard/DashboardPage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({ setup: () => () => h('div', { class: 'mock-dashboard' }, '看板') }) };
});
vi.mock('../modules/special-check/SpecialCheckPage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({ setup: () => () => h('div', { class: 'mock-special-check' }, '专项检查') }) };
});
vi.mock('../modules/model-library/ModelLibraryPage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({ setup: () => () => h('div', { class: 'mock-model-library' }, '模型库') }) };
});
vi.mock('../modules/knowledge-library/KnowledgeLibraryPage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({ setup: () => () => h('div', { class: 'mock-knowledge-library' }, '知识库') }) };
});
vi.mock('../modules/test-plan/TestPlanPage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({ setup: () => () => h('div', { class: 'mock-test-plan-page' }, 'DFX计划') }) };
});

import LegacyWidgets from './LegacyWidgets.vue';

const RouterLinkStub = defineComponent({
  props: ['to'],
  setup(props, { slots }) {
    return () => h('a', { class: 'router-link-stub', 'data-to': JSON.stringify(props.to) }, slots.default?.());
  },
});

const hosts: HTMLElement[] = [];

function makeHost(tag: string, dataset: Record<string, string> = {}) {
  const el = document.createElement(tag);
  Object.assign(el.dataset, dataset);
  document.body.appendChild(el);
  hosts.push(el);
  return el;
}

afterEach(async () => {
  for (const el of hosts) el.remove();
  hosts.length = 0;
  await nextTick();
});

describe('LegacyWidgets · 自定义元素注册', () => {
  it('14 个 dfx-* 宿主元素全部注册', () => {
    for (const tag of [
      'dfx-button', 'dfx-metric', 'dfx-state', 'dfx-pagination',
      'dfx-monitor-center', 'dfx-monitor-inventory',
      'dfx-ops-time-range', 'dfx-smart-table', 'dfx-personnel-page', 'dfx-dashboard-page',
      'dfx-special-check-page', 'dfx-model-library-page', 'dfx-knowledge-library-page',
      'dfx-test-plan-page',
    ]) {
      expect(customElements.get(tag), tag).toBeTruthy();
    }
  });
});

describe('LegacyWidgets · 元素分发', () => {
  it('dfx-button 渲染标签/类型/图标，dfx-state 渲染空态和加载态', async () => {
    const button = makeHost('dfx-button', { label: '保存', kind: 'error', icon: 'refresh' });
    const empty = makeHost('dfx-state', { label: '暂无数据', kind: 'empty' });
    const loading = makeHost('dfx-state', { label: '加载中', kind: 'loading' });

    const w = mount(LegacyWidgets, { global: { stubs: { RouterLink: RouterLinkStub } } });
    await nextTick();
    await nextTick();

    expect(button.textContent).toContain('保存');
    expect(button.querySelector('button')?.getAttribute('data-type')).toBe('error');
    expect(button.querySelector('svg')).toBeTruthy();
    expect(empty.textContent).toContain('暂无数据');
    expect(loading.querySelector('.n-spin-stub')?.textContent).toContain('加载中');
    w.unmount();
  });

  it('dfx-metric 渲染为可点击指标链接卡片', async () => {
    const metric = makeHost('dfx-metric', {
      click: 'personnel', title: '人员总数', value: '9', subtitle: '说明', color: '#fff',
    });
    const w = mount(LegacyWidgets, { global: { stubs: { RouterLink: RouterLinkStub } } });
    await nextTick();
    await nextTick();

    expect(metric.textContent).toContain('9');
    expect(metric.textContent).toContain('说明');
    expect(metric.querySelector('.n-statistic-stub')?.getAttribute('data-label')).toBe('人员总数');
    expect(metric.querySelector('a.router-link-stub')?.getAttribute('data-to')).toContain('personnel');
    w.unmount();
  });

  it('分页/监控中心/清单/人员/表格/时间控件各自分发到对应组件', async () => {
    const pagination = makeHost('dfx-pagination', { total: '10' });
    const monitor = makeHost('dfx-monitor-center', { mode: 'alerts' });
    const inventory = makeHost('dfx-monitor-inventory');
    const personnel = makeHost('dfx-personnel-page');
    const dashboard = makeHost('dfx-dashboard-page');
    const specialCheck = makeHost('dfx-special-check-page');
    const modelLibrary = makeHost('dfx-model-library-page');
    const knowledgeLibrary = makeHost('dfx-knowledge-library-page');
    const testPlanPage = makeHost('dfx-test-plan-page');
    const smt = makeHost('dfx-smart-table');
    const timeRange = makeHost('dfx-ops-time-range', { start: 'a', end: 'b', preset: 'last24h' });

    const w = mount(LegacyWidgets, { global: { stubs: { RouterLink: RouterLinkStub } } });
    await nextTick();
    await nextTick();

    expect(pagination.querySelector('.mock-pagination')).toBeTruthy();
    expect(monitor.querySelector('.mock-monitor')?.getAttribute('data-mode')).toBe('alerts');
    expect(inventory.querySelector('.mock-inventory')).toBeTruthy();
    expect(personnel.querySelector('.mock-personnel')).toBeTruthy();
    expect(dashboard.querySelector('.mock-dashboard')).toBeTruthy();
    expect(specialCheck.querySelector('.mock-special-check')).toBeTruthy();
    expect(modelLibrary.querySelector('.mock-model-library')).toBeTruthy();
    expect(knowledgeLibrary.querySelector('.mock-knowledge-library')).toBeTruthy();
    expect(testPlanPage.querySelector('.mock-test-plan-page')).toBeTruthy();
    expect(smt.querySelector('.mock-smart-table')).toBeTruthy();
    expect(timeRange.querySelector('.mock-time-range')?.getAttribute('data-preset')).toBe('last24h');
    w.unmount();
  });

  it('时间控件变化会向宿主派发 ops-ai-time-change 事件', async () => {
    const timeRange = makeHost('dfx-ops-time-range', { preset: 'last24h' });
    const w = mount(LegacyWidgets, { global: { stubs: { RouterLink: RouterLinkStub } } });
    await nextTick();
    await nextTick();

    const spy = vi.fn();
    timeRange.addEventListener('ops-ai-time-change', spy);
    (timeRange.querySelector('.mock-time-range') as HTMLElement).click();
    expect(spy).toHaveBeenCalledTimes(1);
    expect((spy.mock.calls[0][0] as CustomEvent).detail).toEqual({ start: 's', end: 'e', preset: 'p' });
    w.unmount();
  });

  it('宿主 data-start/end/preset 变化后，时间控件 props 同步更新', async () => {
    const timeRange = makeHost('dfx-ops-time-range', {
      start: '2026-12-24T00:00', end: '2026-12-25T00:00', preset: 'custom',
    });
    const w = mount(LegacyWidgets, { global: { stubs: { RouterLink: RouterLinkStub } } });
    await nextTick();
    await nextTick();

    const el = timeRange.querySelector('.mock-time-range') as HTMLElement;
    expect(el.getAttribute('data-start')).toBe('2026-12-24T00:00');
    expect(el.getAttribute('data-end')).toBe('2026-12-25T00:00');
    expect(el.getAttribute('data-preset')).toBe('custom');

    timeRange.dataset.start = '2026-12-20T00:00';
    timeRange.dataset.end = '2026-12-21T00:00';
    timeRange.dataset.preset = 'last24h';
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
    await nextTick();

    expect(el.getAttribute('data-start')).toBe('2026-12-20T00:00');
    expect(el.getAttribute('data-end')).toBe('2026-12-21T00:00');
    expect(el.getAttribute('data-preset')).toBe('last24h');
    w.unmount();
  });

  it('人员页「查看测试套」切到流水线页并打开测试套视图', async () => {
    const personnel = makeHost('dfx-personnel-page');
    const go = vi.fn();
    window.ConsoleRouter = { go } as unknown as Window['ConsoleRouter'];
    const switchTab = vi.fn().mockResolvedValue(undefined);
    window.testSuiteSwitchTab = switchTab;
    const loadSuiteData = vi.fn();
    window.loadTestSuiteSuiteData = loadSuiteData;
    window.testSuiteSuiteAllData = [{ id: 1 }];
    const ownerFilter = document.createElement('input');
    ownerFilter.id = 'ts-suite-owner-filter';
    document.body.appendChild(ownerFilter);
    const w = mount(LegacyWidgets, { global: { stubs: { RouterLink: RouterLinkStub } } });
    await nextTick();
    await nextTick();

    (personnel.querySelector('.mock-personnel') as HTMLElement).click();
    expect(go).toHaveBeenCalledWith('test-suite');
    await new Promise((r) => setTimeout(r, 150));
    expect(switchTab).toHaveBeenCalledWith('suite');
    expect(ownerFilter.value).toBe('张三');
    expect(loadSuiteData).toHaveBeenCalled();
    w.unmount();
    ownerFilter.remove();
    delete (window as unknown as { ConsoleRouter?: unknown }).ConsoleRouter;
    delete window.testSuiteSwitchTab;
    delete window.loadTestSuiteSuiteData;
    delete window.testSuiteSuiteAllData;
  });

  it('未注入 ConsoleRouter 时回退 window.switchPage，且无数据时不改筛选框', async () => {
    const personnel = makeHost('dfx-personnel-page');
    delete (window as unknown as { ConsoleRouter?: unknown }).ConsoleRouter;
    const switchPage = vi.fn();
    window.switchPage = switchPage;
    const switchTab = vi.fn().mockResolvedValue(undefined);
    window.testSuiteSwitchTab = switchTab;
    window.testSuiteSuiteAllData = [];
    const ownerFilter = document.createElement('input');
    ownerFilter.id = 'ts-suite-owner-filter';
    document.body.appendChild(ownerFilter);
    const w = mount(LegacyWidgets, { global: { stubs: { RouterLink: RouterLinkStub } } });
    await nextTick();
    await nextTick();

    (personnel.querySelector('.mock-personnel') as HTMLElement).click();
    expect(switchPage).toHaveBeenCalledWith('test-suite');
    await new Promise((r) => setTimeout(r, 150));
    expect(switchTab).toHaveBeenCalledWith('suite');
    expect(ownerFilter.value).toBe('');
    w.unmount();
    ownerFilter.remove();
    delete window.switchPage;
    delete window.testSuiteSwitchTab;
    delete window.testSuiteSuiteAllData;
  });

  it('宿主从 DOM 移除后，Teleport 内容被清理', async () => {
    const state = makeHost('dfx-state', { label: '空' });
    const w = mount(LegacyWidgets, { global: { stubs: { RouterLink: RouterLinkStub } } });
    await nextTick();
    await nextTick();
    expect(state.textContent).toContain('空');
    state.remove();
    await nextTick();
    await nextTick();
    expect(state.textContent).toBe('');
    w.unmount();
  });
});
