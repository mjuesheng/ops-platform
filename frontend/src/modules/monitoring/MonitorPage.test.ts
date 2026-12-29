import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';

const customEnvOpen = vi.hoisted(() => vi.fn());

vi.mock('naive-ui', async () => {
  const { defineComponent: define, h: create } = await import('vue');
  return {
    NButton: define({
      props: ['size', 'type', 'secondary'],
      emits: ['click'],
      setup(_props, { slots, emit }) {
        return () =>
          create('button', { class: 'n-button-stub', type: 'button', onClick: () => emit('click') }, [
            slots.icon?.(),
            slots.default?.(),
          ]);
      },
    }),
  };
});

vi.mock('./MonitoringCenter.vue', async () => {
  const { defineComponent: define, h: create } = await import('vue');
  return {
    default: define({
      name: 'MonitoringCenter',
      props: ['mode'],
      setup: (props) => () =>
        create('div', { class: 'stub-monitor-center', 'data-mode': props.mode }),
    }),
  };
});

vi.mock('./InventoryPanel.vue', async () => {
  const { defineComponent: define, h: create } = await import('vue');
  return {
    default: define({ setup: () => () => create('section', { class: 'stub-inventory' }) }),
  };
});

vi.mock('./MonitorCollectors.vue', async () => {
  const { defineComponent: define, h: create } = await import('vue');
  return {
    default: define({
      props: ['reloadToken'],
      setup: (props) => () =>
        create('div', { class: 'stub-collectors', 'data-token': String(props.reloadToken) }),
    }),
  };
});

vi.mock('./ProcessTemplateModal.vue', async () => {
  const { defineComponent: define, h: create } = await import('vue');
  return {
    default: define({
      props: ['show'],
      emits: ['update:show'],
      setup: (props) => () =>
        create('div', { class: 'stub-template-modal', 'data-show': String(props.show) }),
    }),
  };
});

vi.mock('./CustomEnvDialog.vue', async () => {
  const { defineComponent: define, h: create } = await import('vue');
  return {
    default: define({
      setup(_props, { expose, emit }) {
        expose({ open: customEnvOpen });
        return () => create('div', { class: 'stub-custom-env', 'data-saved': '0', onClick: () => emit('saved') });
      },
    }),
  };
});

vi.mock('./LeakPanel.vue', async () => {
  const { defineComponent: define, h: create } = await import('vue');
  return { default: define({ setup: () => () => create('div', { class: 'stub-leak-panel' }) }) };
});
vi.mock('./MysqlProcPanel.vue', async () => {
  const { defineComponent: define, h: create } = await import('vue');
  return { default: define({ setup: () => () => create('div', { class: 'stub-mysql-panel' }) }) };
});
vi.mock('./StoragePanel.vue', async () => {
  const { defineComponent: define, h: create } = await import('vue');
  return { default: define({ setup: () => () => create('div', { class: 'stub-storage-panel' }) }) };
});
vi.mock('./NetworkPanel.vue', async () => {
  const { defineComponent: define, h: create } = await import('vue');
  return { default: define({ setup: () => () => create('div', { class: 'stub-network-panel' }) }) };
});

import MonitorPage from './MonitorPage.vue';

const getPageParams = vi.fn<() => Record<string, string> | undefined>(() => ({}));

function setGlobals(): void {
  const target = window as unknown as Record<string, unknown>;
  target.getPageParams = getPageParams;
}

function mountPageInCache(): ReturnType<typeof mount> {
  const cache = document.createElement('div');
  cache.id = 'page-cache';
  const page = document.createElement('div');
  page.id = 'page-monitor';
  cache.appendChild(page);
  document.body.appendChild(cache);
  return mount(MonitorPage, { attachTo: page });
}

function mountPageActive(): ReturnType<typeof mount> {
  const page = document.createElement('div');
  page.id = 'page-monitor';
  document.body.appendChild(page);
  return mount(MonitorPage, { attachTo: page });
}

beforeEach(() => {
  getPageParams.mockReset();
  getPageParams.mockReturnValue({});
  customEnvOpen.mockReset();
  setGlobals();
  document.body.innerHTML = '';
});

afterEach(() => {
  document.body.innerHTML = '';
  const target = window as unknown as Record<string, unknown>;
  delete target.getPageParams;
});

describe('MonitorPage 监控中心根页面', () => {
  it('渲染页头标题与四个顶层栏目标签（e2e 锚点 .tab-btn / data-monitor-tab）', () => {
    const wrapper = mountPageActive();
    expect(wrapper.find('h1').text()).toBe('监控中心');
    const buttons = wrapper.findAll('.monitor-tabs .tab-btn');
    expect(buttons).toHaveLength(4);
    expect(buttons.map((b) => b.text())).toEqual(['监控看板', '告警中心', '接入管理', '诊断工具']);
    expect(buttons.map((b) => b.attributes('data-monitor-tab'))).toEqual([
      'dashboard',
      'alerts',
      'access',
      'diagnostics',
    ]);
    wrapper.unmount();
  });

  it('页面仍位于 #page-cache 时不激活，也不渲染内容', () => {
    const wrapper = mountPageInCache();
    expect(wrapper.find('#monitor-tab-content').text()).toBe('');
    expect(wrapper.find('.stub-monitor-center').exists()).toBe(false);
    wrapper.unmount();
  });

  it('直接挂载在页面上时自动激活并默认显示监控看板', async () => {
    const wrapper = mountPageActive();
    await nextTick();
    expect(wrapper.find('.stub-monitor-center').attributes('data-mode')).toBe('dashboard');
    const activeButton = wrapper.find('.tab-btn.active');
    expect(activeButton.attributes('data-monitor-tab')).toBe('dashboard');
    expect(activeButton.attributes('aria-pressed')).toBe('true');
    wrapper.unmount();
  });

  it('monitor-activate 事件按 getPageParams tab 参数切换（alerts）', async () => {
    const wrapper = mountPageInCache();
    getPageParams.mockReturnValue({ tab: 'alerts' });
    window.dispatchEvent(new Event('monitor-activate'));
    await nextTick();
    expect(wrapper.find('.stub-monitor-center').attributes('data-mode')).toBe('alerts');
    expect(wrapper.find('.tab-btn.active').attributes('data-monitor-tab')).toBe('alerts');

    window.dispatchEvent(new Event('monitor-deactivate'));
    await nextTick();
    expect(wrapper.find('.stub-monitor-center').exists()).toBe(false);
    wrapper.unmount();
  });

  it('tab 为诊断子视图时直接进入诊断工具并选中对应子标签', async () => {
    getPageParams.mockReturnValue({ tab: 'leak' });
    const wrapper = mountPageActive();
    await nextTick();
    expect(wrapper.find('.tab-btn.active').attributes('data-monitor-tab')).toBe('diagnostics');
    const subButtons = wrapper.findAll('.monitor-subnav .tab-btn');
    expect(subButtons.map((b) => b.text())).toEqual(['泄露检测', 'MySQL 进程', '存储容量', '网卡诊断']);
    expect(subButtons[0].classes()).toContain('active');
    expect(wrapper.find('.stub-leak-panel').exists()).toBe(true);

    await subButtons[1].trigger('click');
    expect(wrapper.find('.stub-mysql-panel').exists()).toBe(true);
    await subButtons[2].trigger('click');
    expect(wrapper.find('.stub-storage-panel').exists()).toBe(true);
    await subButtons[3].trigger('click');
    expect(wrapper.find('.stub-network-panel').exists()).toBe(true);
    wrapper.unmount();
  });

  it('tab=env 进入接入管理并展开采集器运维，采集器组件加载', async () => {
    getPageParams.mockReturnValue({ tab: 'env' });
    const wrapper = mountPageActive();
    await flushPromises();
    expect(wrapper.find('.tab-btn.active').attributes('data-monitor-tab')).toBe('access');
    const details = wrapper.find('#monitor-collector-details');
    expect(details.exists()).toBe(true);
    expect(details.attributes('open')).toBeDefined();
    expect(wrapper.find('#monitor-collector-content .stub-collectors').exists()).toBe(true);
    wrapper.unmount();
  });

  it('接入管理按钮：接入监控派发 dfx-monitor-open 事件，刷新/模板/自定义环境联动子组件', async () => {
    const wrapper = mountPageActive();
    await nextTick();
    await wrapper.find('.tab-btn[data-monitor-tab="access"]').trigger('click');
    await flushPromises();

    const buttons = wrapper.findAll('.monitor-access-actions button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].text()).toBe('接入监控');
    const monitorOpen = vi.fn();
    window.addEventListener('dfx-monitor-open', monitorOpen);
    await buttons[0].trigger('click');
    expect(monitorOpen).toHaveBeenCalledTimes(1);
    window.removeEventListener('dfx-monitor-open', monitorOpen);
    expect(wrapper.find('.stub-inventory').exists()).toBe(true);

    const actions = wrapper.findAll('.monitor-collector-actions button');
    expect(actions.map((b) => b.text())).toEqual(['刷新采集状态', '进程模板', '添加自定义环境']);

    // 首次刷新加载采集器，再次刷新递增 reloadToken 触发重新加载
    await actions[0].trigger('click');
    await flushPromises();
    expect(wrapper.find('.stub-collectors').attributes('data-token')).toBe('0');
    await actions[0].trigger('click');
    expect(wrapper.find('.stub-collectors').attributes('data-token')).toBe('1');

    await actions[1].trigger('click');
    expect(wrapper.find('.stub-template-modal').attributes('data-show')).toBe('true');

    await actions[2].trigger('click');
    expect(customEnvOpen).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('采集器运维 details toggle 打开时加载采集器', async () => {
    const wrapper = mountPageActive();
    await nextTick();
    await wrapper.find('.tab-btn[data-monitor-tab="access"]').trigger('click');
    await flushPromises();
    // tab 切换后 collectorsOpen=false，故采集器尚未加载
    expect(wrapper.find('#monitor-collector-content .stub-collectors').exists()).toBe(false);

    const details = wrapper.find('#monitor-collector-details').element as HTMLDetailsElement;
    details.open = true;
    await wrapper.find('#monitor-collector-details').trigger('toggle');
    await nextTick();
    expect(wrapper.find('#monitor-collector-content .stub-collectors').exists()).toBe(true);
    wrapper.unmount();
  });

  it('卸载时移除 monitor-activate/monitor-deactivate 监听', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    getPageParams.mockReturnValue({ tab: 'alerts' });
    const wrapper = mountPageActive();
    await nextTick();
    wrapper.unmount();
    expect(removeSpy).toHaveBeenCalledWith('monitor-activate', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('monitor-deactivate', expect.any(Function));
    removeSpy.mockRestore();
  });
});
