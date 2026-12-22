/**
 * 系统设置页（SettingsPage）骨架与路由行为测试。
 * 覆盖原 settings_open_tab 口径：pageParams / hash 直达标签、标签切换同步路由、
 * 新窗口打开标签（openTab）、进入页面时加载各标签数据、monitor 标签切换才加载。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h } from 'vue';

const child = vi.hoisted(() => ({
  scheduleReload: vi.fn(),
  gitlabReload: vi.fn(),
  crhReload: vi.fn(),
  monitorReload: vi.fn(),
  aiReload: vi.fn(),
  aiOpenGitlab: null as null | (() => void),
}));

vi.mock('./ScheduleTab.vue', () => ({
  default: defineComponent({
    name: 'ScheduleTab',
    setup(_, { expose }) {
      expose({ reload: child.scheduleReload });
      return () => h('div', { class: 'mock-schedule-tab' });
    },
  }),
}));
vi.mock('./GitLabTab.vue', () => ({
  default: defineComponent({
    name: 'GitLabTab',
    setup(_, { expose }) {
      expose({ reload: child.gitlabReload });
      return () => h('div', { class: 'mock-gitlab-tab' });
    },
  }),
}));
vi.mock('./CrhTab.vue', () => ({
  default: defineComponent({
    name: 'CrhTab',
    setup(_, { expose }) {
      expose({ reload: child.crhReload });
      return () => h('div', { class: 'mock-crh-tab' });
    },
  }),
}));
vi.mock('./MonitorTab.vue', () => ({
  default: defineComponent({
    name: 'MonitorTab',
    setup(_, { expose }) {
      expose({ load: child.monitorReload });
      return () => h('div', { class: 'mock-monitor-tab' });
    },
  }),
}));
vi.mock('./AiConfigTab.vue', () => ({
  default: defineComponent({
    name: 'AiConfigTab',
    props: { openGitlabTab: { type: Function, required: true } },
    setup(props, { expose }) {
      expose({ reload: child.aiReload });
      child.aiOpenGitlab = () => (props.openGitlabTab as () => void)();
      return () => h('div', { class: 'mock-ai-tab' });
    },
  }),
}));

import SettingsPage from './SettingsPage.vue';

const getPageParamsMock = vi.fn(() => ({} as Record<string, string>));
const replaceTabMock = vi.fn();
const openMock = vi.fn();
let wrapper: VueWrapper | null = null;

async function mountPage(): Promise<VueWrapper> {
  wrapper = mount(SettingsPage);
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  vi.clearAllMocks();
  child.aiOpenGitlab = null;
  document.body.innerHTML = '<div id="page-settings"></div>';
  window.location.hash = '#settings';
  window.ConsoleRouter = { replaceTab: replaceTabMock, go: vi.fn() };
  window.getPageParams = getPageParamsMock;
  window.open = openMock as unknown as typeof window.open;
  getPageParamsMock.mockReturnValue({});
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
});

describe('系统设置页骨架', () => {
  it('标题与五个标签存在，默认停在 AI 配置', async () => {
    const w = await mountPage();
    expect(w.get('.header h1').text()).toBe('系统设置');
    expect(w.get('.header .sub').text()).toBe('定时任务与系统配置');
    const tabs = w.findAll('.tab-btn').map((b) => b.attributes('data-tab'));
    expect(tabs).toEqual(['schedule', 'gitlab', 'crh', 'monitor', 'ai']);
    expect(w.get('.tab-btn[data-tab="ai"]').classes()).toContain('active');
    expect(w.get('.tab-btn[data-tab="ai"]').attributes('aria-selected')).toBe('true');
    expect(w.get('#settings-tab-ai').classes()).toContain('active');
    expect(w.get('#settings-tab-schedule').classes()).not.toContain('active');
  });

  it('标签内容区保留旧 DOM 锚点', async () => {
    const w = await mountPage();
    expect(w.find('#settings-schedule-content').exists()).toBe(true);
    expect(w.find('#settings-gitlab-content').exists()).toBe(true);
    expect(w.find('#settings-crh-content').exists()).toBe(true);
    expect(w.find('#settings-tab-monitor').exists()).toBe(true);
    expect(w.find('#settings-ai-content').exists()).toBe(true);
  });
});

describe('标签切换与路由同步', () => {
  it('点击标签切换高亮并把路由 hash 同步为 #settings?tab=<tab>', async () => {
    const w = await mountPage();
    await w.get('.tab-btn[data-tab="gitlab"]').trigger('click');
    expect(w.get('.tab-btn[data-tab="gitlab"]').classes()).toContain('active');
    expect(w.get('#settings-tab-gitlab').classes()).toContain('active');
    expect(w.get('#settings-tab-ai').classes()).not.toContain('active');
    expect(replaceTabMock).toHaveBeenCalledWith('#settings?tab=gitlab');
  });

  it('切到监控接入标签时才加载监控配置', async () => {
    const w = await mountPage();
    expect(child.monitorReload).not.toHaveBeenCalled();
    await w.get('.tab-btn[data-tab="monitor"]').trigger('click');
    expect(child.monitorReload).toHaveBeenCalledTimes(1);
    expect(replaceTabMock).toHaveBeenCalledWith('#settings?tab=monitor');
  });
});

describe('从 URL 直达标签', () => {
  it('pageParams 里带 tab → 切到该标签', async () => {
    getPageParamsMock.mockReturnValue({ tab: 'gitlab' });
    window.location.hash = '#settings?tab=gitlab';
    const w = await mountPage();
    expect(w.get('.tab-btn[data-tab="gitlab"]').classes()).toContain('active');
  });

  it('pageParams 读不到时从 hash 兜底解析', async () => {
    window.location.hash = '#settings?tab=crh';
    const w = await mountPage();
    expect(w.get('.tab-btn[data-tab="crh"]').classes()).toContain('active');
  });

  it('没有 tab 参数时保持默认标签（ai）', async () => {
    window.location.hash = '#settings';
    const w = await mountPage();
    expect(w.get('.tab-btn[data-tab="ai"]').classes()).toContain('active');
  });

  it('进入页面时加载定时任务/GitLab/CRH/AI 四个标签的数据', async () => {
    await mountPage();
    expect(child.scheduleReload).toHaveBeenCalledTimes(1);
    expect(child.gitlabReload).toHaveBeenCalledTimes(1);
    expect(child.crhReload).toHaveBeenCalledTimes(1);
    expect(child.aiReload).toHaveBeenCalledTimes(1);
  });

  it('页面缓存场景下 onMounted 不加载，由 settings-activate 事件触发', async () => {
    document.body.innerHTML = '<div id="page-cache"><div id="page-settings"></div></div>';
    await mountPage();
    expect(child.scheduleReload).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('settings-activate'));
    await flushPromises();
    expect(child.scheduleReload).toHaveBeenCalledTimes(1);
    expect(child.aiReload).toHaveBeenCalledTimes(1);
  });
});

describe('新窗口打开标签', () => {
  it('openTab 用 window.open 打开编码后的 #settings?tab=<tab> 且带 noopener', async () => {
    const w = await mountPage();
    expect(child.aiOpenGitlab).not.toBeNull();
    child.aiOpenGitlab?.();
    expect(openMock).toHaveBeenCalledTimes(1);
    const [url, target, features] = openMock.mock.calls[0];
    expect(url).toBe(`${window.location.origin}${window.location.pathname}#settings?tab=gitlab`);
    expect(target).toBe('_blank');
    expect(features).toContain('noopener');
    expect(w.exists()).toBe(true);
  });
});
