import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import TestPlanPage from './TestPlanPage.vue';

const refreshSpy = vi.hoisted(() => vi.fn(async (): Promise<void> => {}));

vi.mock('./TestPlanGridSheet.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      setup(_, { expose }) {
        expose({ refresh: refreshSpy });
        return () => h('div', { class: 'mock-grid-sheet' }, 'grid');
      },
    }),
  };
});

afterEach(() => {
  refreshSpy.mockClear();
  document.body.innerHTML = '';
});

describe('TestPlanPage · DFX计划页面', () => {
  it('仅保留整体表格：标题为 DFX计划，不包含已下线的旧页签', async () => {
    const wrapper = mount(TestPlanPage, { attachTo: document.body });
    await flushPromises();
    expect(wrapper.find('h1').text()).toBe('DFX计划');
    expect(wrapper.find('.mock-grid-sheet').exists()).toBe(true);
    expect(wrapper.text()).not.toContain('版本DFX测试计划');
    expect(wrapper.text()).not.toContain('个人月度计划');
    expect(wrapper.text()).not.toContain('周计划');
    expect(wrapper.find('.tp-tab').exists()).toBe(false);
    expect(wrapper.findAll('header')).toHaveLength(1);
    wrapper.unmount();
  });

  it('点击刷新调用表格的 refresh 方法；刷新中按钮显示加载态并防止重复触发', async () => {
    let resolveRefresh!: () => void;
    refreshSpy.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveRefresh = resolve; }),
    );
    const wrapper = mount(TestPlanPage, { attachTo: document.body });
    await flushPromises();
    const button = wrapper.find('[data-action="refresh"]');
    expect(button.exists()).toBe(true);
    expect(button.attributes('title')).toBe('刷新表格数据');

    await button.trigger('click');
    await flushPromises();
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-action="refresh"]').attributes('disabled')).toBeDefined();

    // 加载中重复点击不重复调用
    await wrapper.find('[data-action="refresh"]').trigger('click');
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    resolveRefresh();
    await flushPromises();
    expect(wrapper.find('[data-action="refresh"]').attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });
});
