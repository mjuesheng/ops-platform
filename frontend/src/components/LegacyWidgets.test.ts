import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';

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
vi.mock('../modules/personnel/PersonnelPage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    __esModule: true,
    default: defineComponent({
      props: ['onOpenSuites'],
      setup: (props) => () =>
        h('button', { class: 'mock-personnel', onClick: () => props.onOpenSuites?.('张三') }, '人员'),
    }),
  };
});
vi.mock('../modules/dashboard/DashboardPage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { __esModule: true, default: defineComponent({ setup: () => () => h('div', { class: 'mock-dashboard' }, '看板') }) };
});
vi.mock('../modules/special-check/SpecialCheckPage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { __esModule: true, default: defineComponent({ setup: () => () => h('div', { class: 'mock-special-check' }, '专项检查') }) };
});
vi.mock('../modules/model-library/ModelLibraryPage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { __esModule: true, default: defineComponent({ setup: () => () => h('div', { class: 'mock-model-library' }, '模型库') }) };
});
vi.mock('../modules/knowledge-library/KnowledgeLibraryPage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { __esModule: true, default: defineComponent({ setup: () => () => h('div', { class: 'mock-knowledge-library' }, '知识库') }) };
});
vi.mock('../modules/test-plan/TestPlanPage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { __esModule: true, default: defineComponent({ setup: () => () => h('div', { class: 'mock-test-plan-page' }, 'DFX计划') }) };
});

import LegacyWidgets from './LegacyWidgets.vue';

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
  it('23 个 dfx-* 宿主元素全部注册', () => {
    for (const tag of [
      'dfx-button', 'dfx-state', 'dfx-pagination', 'dfx-smart-table',
      'dfx-personnel-page', 'dfx-dashboard-page', 'dfx-special-check-page',
      'dfx-model-library-page', 'dfx-knowledge-library-page', 'dfx-test-plan-page',
      'dfx-environments-page', 'dfx-monitor-page', 'dfx-monitor-detail-page',
      'dfx-monitor-processes-page', 'dfx-test-suite-page', 'dfx-pipeline-detail-page',
      'dfx-pipeline-inspection-page', 'dfx-log-detail-page', 'dfx-inspection-detail-page',
      'dfx-ops-page', 'dfx-testclaw-detail-page', 'dfx-ai-assistant-page', 'dfx-settings-page',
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

    const w = mount(LegacyWidgets);
    await nextTick();
    await nextTick();

    expect(button.textContent).toContain('保存');
    expect(button.querySelector('button')?.getAttribute('data-type')).toBe('error');
    expect(button.querySelector('svg')).toBeTruthy();
    expect(empty.textContent).toContain('暂无数据');
    expect(loading.querySelector('.n-spin-stub')?.textContent).toContain('加载中');
    w.unmount();
  });

  it('分页/人员/页面/表格各自分发到对应组件', async () => {
    const pagination = makeHost('dfx-pagination', { total: '10' });
    const personnel = makeHost('dfx-personnel-page');
    const dashboard = makeHost('dfx-dashboard-page');
    const specialCheck = makeHost('dfx-special-check-page');
    const modelLibrary = makeHost('dfx-model-library-page');
    const knowledgeLibrary = makeHost('dfx-knowledge-library-page');
    const testPlanPage = makeHost('dfx-test-plan-page');
    const smt = makeHost('dfx-smart-table');

    const w = mount(LegacyWidgets);
    await nextTick();
    await nextTick();
    await flushPromises();

    expect(pagination.querySelector('.mock-pagination')).toBeTruthy();
    expect(personnel.querySelector('.mock-personnel')).toBeTruthy();
    expect(dashboard.querySelector('.mock-dashboard')).toBeTruthy();
    expect(specialCheck.querySelector('.mock-special-check')).toBeTruthy();
    expect(modelLibrary.querySelector('.mock-model-library')).toBeTruthy();
    expect(knowledgeLibrary.querySelector('.mock-knowledge-library')).toBeTruthy();
    expect(testPlanPage.querySelector('.mock-test-plan-page')).toBeTruthy();
    expect(smt.querySelector('.mock-smart-table')).toBeTruthy();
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
    const w = mount(LegacyWidgets);
    await nextTick();
    await nextTick();
    await flushPromises();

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
    const w = mount(LegacyWidgets);
    await nextTick();
    await nextTick();
    await flushPromises();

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
    const w = mount(LegacyWidgets);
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
