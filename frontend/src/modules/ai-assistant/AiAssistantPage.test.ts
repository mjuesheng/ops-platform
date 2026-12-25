/**
 * AI 助手页面：双标签切换、工具栏与左栏结构锚点、批量操作、空状态与全局桥接。
 * 组合式逻辑细节由 useRuntimeChat.test.ts / aiAssistantModel.test.ts 覆盖，
 * 这里验证页面编排与旧 app.html 的 DOM 锚点仍存在且交互可用。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';

const api = vi.hoisted(() => ({
  getAiConfig: vi.fn(),
  getClientIp: vi.fn(),
  clearAiSession: vi.fn(),
  postAiChatStream: vi.fn(),
  listAiSessions: vi.fn(),
  getCodexStatus: vi.fn(),
  getAiRuntimeRows: vi.fn(),
  listAiWorkspaces: vi.fn(),
  createAiSession: vi.fn(),
  getSessionMessages: vi.fn(),
  getSessionPermissions: vi.fn(),
  postSessionPrompt: vi.fn(),
  deleteAiSession: vi.fn(),
  batchDeleteAiSessions: vi.fn(),
  saveWorkspaceRetention: vi.fn(),
  getCleanupStatus: vi.fn(),
  getResidualSessions: vi.fn(),
  cleanResidualSessions: vi.fn(),
}));

vi.mock('../../api/aiAssistant', () => api);

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      name: 'NButton',
      props: { type: { type: String, default: '' }, size: { type: String, default: '' } },
      setup(_, { slots }) {
        return () => h('button', null, slots.default?.());
      },
    }),
  };
});

vi.mock('./SessionCleanupModal.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'SessionCleanupModal',
      props: { show: Boolean, workspaces: Array },
      setup() {
        return () => h('div', { class: 'mock-cleanup-modal' });
      },
    }),
  };
});

vi.mock('./PermissionRecordsModal.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'PermissionRecordsModal',
      props: { show: Boolean, cid: [String, null], workspaceAgentId: [String, Number] },
      setup(props) {
        return () => h('div', {
          class: 'mock-permissions-modal',
          'data-ws': props.workspaceAgentId == null ? '' : String(props.workspaceAgentId),
        });
      },
    }),
  };
});

import AiAssistantPage from './AiAssistantPage.vue';

const alertMock = vi.fn();
const confirmMock = vi.fn(() => true);
const toastMock = vi.fn();
const replaceTabMock = vi.fn();
const getPageParamsMock = vi.fn(() => ({} as Record<string, string>));

let wrapper: VueWrapper | null = null;

function mockBaseApis(): void {
  api.getAiConfig.mockResolvedValue({
    config: { openclaw: { default_agent: 'platform_builtin' }, agents: {}, quick_actions: [] },
  });
  api.getClientIp.mockResolvedValue({ ip: '198.51.100.7' });
  api.clearAiSession.mockResolvedValue({});
  api.getAiRuntimeRows.mockResolvedValue({ runtimes: [] });
  api.listAiWorkspaces.mockResolvedValue({ workspaces: [{ workspace_agent_id: 6, name: 'dfx_env_ops' }] });
  api.listAiSessions.mockResolvedValue({ sessions: [] });
  api.getCodexStatus.mockResolvedValue({ alive: true });
  api.getSessionMessages.mockResolvedValue([]);
  api.createAiSession.mockResolvedValue({ id: 'cid-new' });
}

async function mountPage(): Promise<VueWrapper> {
  wrapper = mount(AiAssistantPage);
  await flushPromises();
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  document.body.innerHTML = '<div id="page-ai-assistant"></div>';
  window.location.hash = '#ai-assistant';
  window.alert = alertMock;
  window.confirm = confirmMock;
  window.showToast = toastMock;
  window.ConsoleRouter = { replaceTab: replaceTabMock, go: vi.fn() };
  window.getPageParams = getPageParamsMock;
  window.marked = { parse: (text: string) => `<p>${text}</p>`, setOptions: () => undefined };
  delete window.aichatSelectSession;
  delete window.aichatCurrentCid;
  window._aichatPending = null;
  vi.stubGlobal('EventSource', undefined);
  mockBaseApis();
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  localStorage.clear();
  delete window.marked;
});

describe('AI 助手页面骨架', () => {
  it('默认停在运行时会话标签：助手标签页与助手工位隐藏', async () => {
    const w = await mountPage();
    const runtimeTab = w.get('[data-ai-tab="runtime"]');
    expect(runtimeTab.classes()).toContain('is-active');
    expect(runtimeTab.attributes('aria-selected')).toBe('true');
    expect(w.get('[data-ai-tab="assistant"]').attributes('aria-selected')).toBe('false');
    expect(w.get('.ai-pane[data-ai-pane="assistant"]').attributes('hidden')).toBeDefined();
    expect(w.get('.ai-pane[data-ai-pane="runtime"]').attributes('hidden')).toBeUndefined();
    expect(w.get('.ai-toolbar-group[data-ai-pane="assistant"]').attributes('hidden')).toBeDefined();
    expect(w.get('.ai-toolbar-group[data-ai-pane="runtime"]').attributes('hidden')).toBeUndefined();
  });

  it('切到助手标签：标签高亮互换、页面与工具栏互换，并可改写 hash 的 tab 参数', async () => {
    window.location.hash = '#ai-assistant?tab=runtime';
    const w = await mountPage();
    await w.get('[data-ai-tab="assistant"]').trigger('click');
    expect(w.get('[data-ai-tab="assistant"]').classes()).toContain('is-active');
    expect(w.get('[data-ai-tab="runtime"]').classes()).not.toContain('is-active');
    expect(w.get('.ai-pane[data-ai-pane="assistant"]').attributes('hidden')).toBeUndefined();
    expect(w.get('.ai-pane[data-ai-pane="runtime"]').attributes('hidden')).toBeDefined();
    expect(w.get('.ai-toolbar-group[data-ai-pane="assistant"]').attributes('hidden')).toBeUndefined();
    expect(w.get('.ai-toolbar-group[data-ai-pane="runtime"]').attributes('hidden')).toBeDefined();
    expect(replaceTabMock).toHaveBeenCalledWith('#ai-assistant?tab=assistant');
  });

  it('助手标签保留原生 select#ai-agent-select，选项含「平台内置助手（本地）」', async () => {
    const w = await mountPage();
    const select = w.get('#ai-agent-select');
    expect(select.element.tagName).toBe('SELECT');
    const labels = select.findAll('option').map((o) => o.text());
    expect(labels).toContain('平台内置助手（本地）');
  });

  it('左栏与消息区保留旧 DOM 锚点', async () => {
    const w = await mountPage();
    expect(w.get('#aichat-batch-toggle').text()).toBe('批量操作');
    expect(w.get('#aichat-batch-bar').attributes('hidden')).toBeDefined();
    expect(w.get('#aichat-batch-count').text()).toBe('已选 0 项');
    expect(w.get('#aichat-batch-all').attributes('type')).toBe('checkbox');
    const exec = w.get('.rt-batch-exec');
    expect(exec.text()).toBe('删除所选');
    expect(exec.attributes('disabled')).toBeDefined();
    const resizer = w.get('#rt-resizer');
    expect(resizer.attributes('role')).toBe('separator');
    expect(resizer.attributes('aria-orientation')).toBe('vertical');
    expect(resizer.attributes('tabindex')).toBe('0');
    expect(resizer.attributes('title')).toBe('拖动调整左栏宽度，双击恢复默认');
    const search = w.get('#aichat-session-search');
    expect(search.attributes('type')).toBe('search');
    expect(search.attributes('placeholder')).toBe('搜索会话标题 / ID / 目录');
    expect(w.find('.rt-session-search .rt-search-icon').exists()).toBe(true);
    expect(w.find('.rt-session-search .rt-search-clear').exists()).toBe(true);
    expect(w.find('#aichat-session-list').exists()).toBe(true);
    expect(w.find('#aichat-messages').exists()).toBe(true);
    expect(w.get('#aichat-input').attributes('placeholder')).toBe('输入消息，Enter 发送');
    expect(w.get('#ai-chat-input').attributes('placeholder')).toBe('输入您的问题...');
    expect(w.get('#aichat-codex-banner').attributes('hidden')).toBeDefined();
  });

  it('搜索框位于按钮下方，批量条在左栏头部之后', async () => {
    const w = await mountPage();
    const head = w.get('.rt-sidebar-head');
    const headHtml = head.html();
    expect(headHtml.indexOf('rt-sidebar-actions')).toBeLessThan(headHtml.indexOf('rt-session-search'));
    expect(head.find('.rt-session-search').exists()).toBe(true);
    const sidebarHtml = w.get('.rt-sidebar').html();
    expect(sidebarHtml.indexOf('rt-session-search')).toBeLessThan(sidebarHtml.indexOf('aichat-batch-bar'));
  });

  it('空会话列表显示空态文案', async () => {
    const w = await mountPage();
    expect(w.get('#aichat-session-list').text()).toContain('当前工作空间暂无会话');
    expect(w.get('#aichat-session-list').text()).toContain('点击上方「新建会话」开始');
  });
});

describe('AI 助手页面批量操作', () => {
  it('进入批量态：按钮切换文案并高亮，批量条显示，行出现勾选框', async () => {
    api.listAiSessions.mockResolvedValue({
      sessions: [
        { id: 'p1', title: '巡检会话', state: 'stopped' },
        { id: 'c1', parentID: 'p1', title: '子会话', state: 'stopped' },
      ],
    });
    const w = await mountPage();
    // 默认收起：子会话行不渲染
    expect(w.findAll('.rt-session-item')).toHaveLength(1);
    await w.get('.rt-session-fold').trigger('click');
    expect(w.findAll('.rt-session-item')).toHaveLength(2);
    await w.get('#aichat-batch-toggle').trigger('click');
    const toggle = w.get('#aichat-batch-toggle');
    expect(toggle.text()).toBe('退出批量');
    expect(toggle.classes()).toContain('is-on');
    expect(w.get('#aichat-batch-bar').attributes('hidden')).toBeUndefined();
    expect(w.findAll('.rt-session-pick')).toHaveLength(2);
    expect(w.find('.rt-session-del').exists()).toBe(false);
  });

  it('全选当前列表后计数更新、删除按钮可用', async () => {
    api.listAiSessions.mockResolvedValue({
      sessions: [
        { id: 'p1', title: '巡检会话', state: 'stopped' },
        { id: 'c1', parentID: 'p1', title: '子会话', state: 'stopped' },
      ],
    });
    const w = await mountPage();
    await w.get('#aichat-batch-toggle').trigger('click');
    const all = w.get('#aichat-batch-all');
    (all.element as HTMLInputElement).checked = true;
    await all.trigger('change');
    expect(w.get('#aichat-batch-count').text()).toBe('已选 2 项');
    expect(w.get('.rt-batch-exec').attributes('disabled')).toBeUndefined();
  });

  it('退出批量后清空勾选并恢复删除按钮', async () => {
    api.listAiSessions.mockResolvedValue({
      sessions: [{ id: 'p1', title: '巡检会话', state: 'stopped' }],
    });
    const w = await mountPage();
    await w.get('#aichat-batch-toggle').trigger('click');
    const all = w.get('#aichat-batch-all');
    (all.element as HTMLInputElement).checked = true;
    await all.trigger('change');
    expect(w.get('#aichat-batch-count').text()).toBe('已选 1 项');
    await w.get('#aichat-batch-toggle').trigger('click');
    expect(w.find('.rt-session-pick').exists()).toBe(false);
    expect(w.find('.rt-session-del').exists()).toBe(true);
  });
});

describe('AI 助手页面搜索与跳转', () => {
  it('搜索无匹配给出提示，按 Esc 清空恢复', async () => {
    api.listAiSessions.mockResolvedValue({
      sessions: [{ id: 'p1', title: '巡检会话', state: 'stopped' }],
    });
    const w = await mountPage();
    const search = w.get('#aichat-session-search');
    await search.setValue('zzz');
    expect(w.get('#aichat-session-list').text()).toContain('没有匹配「zzz」的会话');
    await search.trigger('keydown', { key: 'Escape' });
    expect(w.get('#aichat-session-list').text()).toContain('巡检会话');
  });

  it('没有选中会话时打开审批记录会提示先选择', async () => {
    const w = await mountPage();
    const btn = w.findAll('button').find((b) => b.text() === '审批记录');
    expect(btn).toBeTruthy();
    await btn!.trigger('click');
    expect(alertMock).toHaveBeenCalledWith('请先选择一个会话');
  });

  it('挂载后暴露全局桥 aichatSelectSession，卸载后清理', async () => {
    const w = await mountPage();
    expect(typeof window.aichatSelectSession).toBe('function');
    expect(window.aichatCurrentCid).toBeNull();
    w.unmount();
    wrapper = null;
    expect(window.aichatSelectSession).toBeUndefined();
  });

  it('hash 上残留的跳转参数会在消费后从地址栏清掉', async () => {
    window.location.hash = '#ai-assistant?tab=runtime&src=el&prompt=%E6%94%B9%E4%B8%80%E4%B8%8B';
    getPageParamsMock.mockReturnValue({ src: 'el', prompt: '改一下', tab: 'runtime' });
    api.listAiSessions.mockResolvedValue({
      sessions: [{ id: 'cid-el-1', title: '运维经验修改', state: 'stopped' }],
    });
    await mountPage();
    await flushPromises();
    expect(replaceTabMock).toHaveBeenCalledWith('#ai-assistant?tab=runtime');
  });

  it('审批记录弹窗带上当前工作区 id，避免查预置工作区', async () => {
    const w = await mountPage();
    expect(w.find('.mock-permissions-modal').attributes('data-ws')).toBe('6');
  });
});

describe('AI 助手页面输入法组合态', () => {
  it('运行时会话输入：输入法组合中按 Enter 不发送，组合结束后 Enter 正常发送', async () => {
    const w = await mountPage();
    const input = w.get('#aichat-input');
    await input.setValue('你好');
    const composing = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
    input.element.dispatchEvent(composing);
    await flushPromises();
    expect(composing.defaultPrevented).toBe(false);
    expect(alertMock).not.toHaveBeenCalled();
    expect((input.element as HTMLTextAreaElement).value).toBe('你好');

    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(alertMock).toHaveBeenCalledWith('请先选择或新建一个会话');
  });

  it('助手输入：输入法组合中按 Enter 不发送，组合结束后 Enter 正常发送', async () => {
    api.postAiChatStream.mockRejectedValue(new Error('stream stopped'));
    const w = await mountPage();
    await w.get('[data-ai-tab="assistant"]').trigger('click');
    const input = w.get('#ai-chat-input');
    await input.setValue('你好');
    const composing = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
    input.element.dispatchEvent(composing);
    await flushPromises();
    expect(composing.defaultPrevented).toBe(false);
    expect(api.postAiChatStream).not.toHaveBeenCalled();

    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(api.postAiChatStream).toHaveBeenCalledTimes(1);
  });
});
