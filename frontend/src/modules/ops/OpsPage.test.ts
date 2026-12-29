import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent } from 'vue';
import OpsPage from './OpsPage.vue';

const mocks = vi.hoisted(() => ({
  overviewRefresh: vi.fn(),
  aiRefresh: vi.fn(),
  configRefresh: vi.fn(),
}));

vi.mock('./OpsOverviewTab.vue', () => ({
  default: defineComponent({
    name: 'OpsOverviewTabStub',
    props: ['active'],
    emits: ['view-envs', 'view-detail'],
    setup(_, { expose }) {
      expose({ refresh: mocks.overviewRefresh });
      return {};
    },
    template: '<div class="stub-overview" :data-active="String(active)" />',
  }),
}));
vi.mock('./OpsAiTab.vue', () => ({
  default: defineComponent({
    name: 'OpsAiTabStub',
    props: ['active'],
    emits: ['view-detail'],
    setup(_, { expose }) {
      expose({ refresh: mocks.aiRefresh });
      return {};
    },
    template: '<div class="stub-ai" :data-active="String(active)" />',
  }),
}));
vi.mock('./OpsConfigTab.vue', () => ({
  default: defineComponent({
    name: 'OpsConfigTabStub',
    props: ['active'],
    setup(_, { expose }) {
      expose({ refresh: mocks.configRefresh });
      return {};
    },
    template: '<div class="stub-config" :data-active="String(active)" />',
  }),
}));

function setProduct(code: string): void {
  window.PlatformProduct = { current: () => code } as unknown as Window['PlatformProduct'];
}

describe('OpsPage 环境运维页', () => {
  let wrapper: VueWrapper | null = null;

  beforeEach(() => {
    mocks.overviewRefresh.mockReset();
    mocks.aiRefresh.mockReset();
    mocks.configRefresh.mockReset();
    delete window.openCollectLogsListModal;
    delete window.openBatchOpsModal;
    delete window.switchPage;
    setProduct('hci');
  });

  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    Reflect.deleteProperty(window, 'PlatformProduct');
    delete window.openCollectLogsListModal;
    delete window.openBatchOpsModal;
    delete window.switchPage;
  });

  it('默认展示页头与三个页签，运维总览为当前页签', () => {
    wrapper = mount(OpsPage);
    expect(wrapper.find('h1').text()).toBe('环境运维');
    expect(wrapper.find('.sub').text()).toBe('环境巡检与问题管理');
    const tabs = wrapper.findAll('.ops-tabs .tab-btn');
    expect(tabs.map((t) => t.text())).toEqual(['运维总览', 'AI运维', '运维配置']);
    expect(tabs[0].classes()).toContain('active');
    expect(wrapper.find('.stub-overview').attributes('data-active')).toBe('true');
    expect(wrapper.find('.stub-ai').attributes('data-active')).toBe('false');
    expect(wrapper.find('.stub-config').attributes('data-active')).toBe('false');
    expect(wrapper.find('#ops-collect-records-btn').exists()).toBe(true);
  });

  it('切换页签时更新高亮、子页签 active 与 AI 页签的 th-fill 布局类', async () => {
    wrapper = mount(OpsPage);
    await wrapper.findAll('.ops-tabs .tab-btn')[1].trigger('click');
    expect(wrapper.findAll('.ops-tabs .tab-btn')[1].classes()).toContain('active');
    expect(wrapper.find('.stub-ai').attributes('data-active')).toBe('true');
    expect(wrapper.find('#ops-tab-content').classes()).toContain('th-fill');
    await wrapper.findAll('.ops-tabs .tab-btn')[2].trigger('click');
    expect(wrapper.find('.stub-config').attributes('data-active')).toBe('true');
    expect(wrapper.find('#ops-tab-content').classes()).not.toContain('th-fill');
  });

  it('ACG 产品隐藏采集记录入口，其它产品展示', () => {
    setProduct('acg');
    wrapper = mount(OpsPage);
    expect(wrapper.find('#ops-collect-records-btn').exists()).toBe(false);
  });

  it('刷新按钮只刷新当前页签，activate 事件刷新当前页签', async () => {
    wrapper = mount(OpsPage);
    const refreshBtn = wrapper.findAll('button').find((b) => b.text() === '刷新');
    expect(refreshBtn).toBeTruthy();
    await refreshBtn!.trigger('click');
    expect(mocks.overviewRefresh).toHaveBeenCalledTimes(1);
    expect(mocks.aiRefresh).toHaveBeenCalledTimes(0);
    await wrapper.findAll('.ops-tabs .tab-btn')[2].trigger('click');
    await refreshBtn!.trigger('click');
    expect(mocks.configRefresh).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('ops-activate'));
    expect(mocks.configRefresh).toHaveBeenCalledTimes(2);
  });

  it('采集记录与批量操作按钮调用旧全局桥接', async () => {
    const openLogs = vi.fn();
    const openBatch = vi.fn();
    window.openCollectLogsListModal = openLogs;
    window.openBatchOpsModal = openBatch;
    wrapper = mount(OpsPage);
    await wrapper.find('#ops-collect-records-btn').trigger('click');
    const batchBtn = wrapper.findAll('button').find((b) => b.text() === '批量操作');
    await batchBtn!.trigger('click');
    expect(openLogs).toHaveBeenCalledTimes(1);
    expect(openBatch).toHaveBeenCalledTimes(1);
  });

  it('总览页签点击查看全部时切到运维配置，查看详情调用 switchPage', async () => {
    const switchPage = vi.fn();
    window.switchPage = switchPage;
    wrapper = mount(OpsPage);
    wrapper.findComponent({ name: 'OpsOverviewTabStub' }).vm.$emit('view-envs', 'uninspected');
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll('.ops-tabs .tab-btn')[2].classes()).toContain('active');
    wrapper.findComponent({ name: 'OpsOverviewTabStub' }).vm.$emit('view-detail', 42);
    expect(switchPage).toHaveBeenCalledWith('testclaw-detail', { id: '42' });
  });
});
