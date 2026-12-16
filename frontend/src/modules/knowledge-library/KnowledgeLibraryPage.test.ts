import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';

const spies = vi.hoisted(() => ({
  experienceActivate: vi.fn(),
  experienceRefresh: vi.fn(),
  experienceOpenAiSession: vi.fn(),
  experienceOpenAiSelection: vi.fn(),
  productActivate: vi.fn(),
  productRefresh: vi.fn(),
  productReset: vi.fn(),
  productCloseDetail: vi.fn(),
}));

vi.mock('./ExperienceLibraryPanel.vue', () => ({
  default: defineComponent({
    name: 'ExperienceLibraryPanel',
    setup(_, { expose }) {
      expose({
        activate: spies.experienceActivate,
        refresh: spies.experienceRefresh,
        openAiSession: spies.experienceOpenAiSession,
        openAiSelection: spies.experienceOpenAiSelection,
        openFile: vi.fn(),
        openExperienceId: vi.fn(),
      });
      return () => h('div', { class: 'mock-experience' }, '运维经验库');
    },
  }),
}));

vi.mock('../product-library/ProductLibraryPanel.vue', () => ({
  default: defineComponent({
    name: 'ProductLibraryPanel',
    setup(_, { expose }) {
      expose({
        activate: spies.productActivate,
        refresh: spies.productRefresh,
        reset: spies.productReset,
        closeDetail: spies.productCloseDetail,
      });
      return () => h('div', { class: 'mock-product' }, '产品知识库');
    },
  }),
}));

import KnowledgeLibraryPage from './KnowledgeLibraryPage.vue';

type BridgeWindow = Window & {
  goBackToPreviousPage?: () => void;
  switchKbTab?: (name: string) => void;
  kbRefresh?: () => unknown;
  destroyProductLibraryPage?: () => void;
  elOpenAiSession?: (selection?: string) => void;
  elOpenAiSessionForSelection?: () => void;
};

const bridge = window as unknown as BridgeWindow;

beforeEach(() => {
  Object.values(spies).forEach((fn) => fn.mockReset());
  spies.experienceRefresh.mockResolvedValue(undefined);
  spies.productRefresh.mockResolvedValue(undefined);
  (bridge as BridgeWindow).goBackToPreviousPage = vi.fn();
  window.location.hash = '';
  document.body.innerHTML = '<div id="page-experience-library"></div>';
});

afterEach(() => {
  document.body.innerHTML = '';
  window.location.hash = '';
  delete bridge.goBackToPreviousPage;
  delete bridge.switchKbTab;
  delete bridge.kbRefresh;
  delete bridge.destroyProductLibraryPage;
  delete bridge.elOpenAiSession;
  delete bridge.elOpenAiSessionForSelection;
  vi.restoreAllMocks();
});

async function mountPage() {
  const w = mount(KnowledgeLibraryPage, { attachTo: document.body });
  await flushPromises();
  return w;
}

describe('KnowledgeLibraryPage · 头部与标签', () => {
  it('渲染标题、返回/刷新、两个标签页；默认显示运维经验库', async () => {
    const w = await mountPage();
    expect(w.get('h1').text()).toBe('知识库');
    expect(w.get('#kb-tab-experience').text()).toBe('运维经验库');
    expect(w.get('#kb-tab-product').text()).toBe('产品知识库');
    expect(w.get('#kb-tab-experience').attributes('aria-pressed')).toBe('true');
    expect(w.get('#kb-tab-product').attributes('aria-pressed')).toBe('false');
    expect(w.get('#kb-tab-experience').classes()).toContain('active');
    expect((w.get('#kb-panel-experience').element as HTMLElement).style.display).not.toBe('none');
    expect((w.get('#kb-panel-product').element as HTMLElement).style.display).toBe('none');
    expect(w.find('.mock-experience').exists()).toBe(true);
    expect(spies.experienceActivate).toHaveBeenCalledWith('');
    w.unmount();
  });

  it('点击标签切换面板并驱动组件方法', async () => {
    const w = await mountPage();
    await w.get('#kb-tab-product').trigger('click');
    await flushPromises();
    expect(spies.productActivate).toHaveBeenCalledTimes(1);
    // 再次点击已激活的产品标签：仍走 activate（组件内部会 refresh）
    await w.get('#kb-tab-product').trigger('click');
    await flushPromises();
    expect(spies.productActivate).toHaveBeenCalledTimes(2);
    expect(w.get('#kb-tab-product').attributes('aria-pressed')).toBe('true');
    expect(w.get('#kb-tab-product').classes()).toContain('active');
    expect(w.get('#kb-tab-experience').attributes('aria-pressed')).toBe('false');
    expect(w.get('#kb-tab-experience').classes()).not.toContain('active');
    expect((w.get('#kb-panel-product').element as HTMLElement).style.display).not.toBe('none');
    expect((w.get('#kb-panel-experience').element as HTMLElement).style.display).toBe('none');

    await w.get('#kb-tab-experience').trigger('click');
    await flushPromises();
    expect(spies.productCloseDetail).toHaveBeenCalledTimes(1);
    expect(spies.productActivate).toHaveBeenCalledTimes(2);
    expect(w.get('#kb-tab-experience').attributes('aria-pressed')).toBe('true');
    expect((w.get('#kb-panel-product').element as HTMLElement).style.display).toBe('none');
    w.unmount();
  });

  it('点击返回调用 goBackToPreviousPage；页头刷新按当前标签调用对应刷新', async () => {
    const w = await mountPage();
    const back = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === '返回') as HTMLButtonElement;
    expect(back).toBeTruthy();
    back.click();
    expect(bridge.goBackToPreviousPage).toHaveBeenCalledTimes(1);

    const refresh = w.find('[data-action="refresh"]');
    await refresh.trigger('click');
    await flushPromises();
    expect(spies.experienceRefresh).toHaveBeenCalledTimes(1);

    await w.get('#kb-tab-product').trigger('click');
    await refresh.trigger('click');
    await flushPromises();
    expect(spies.productRefresh).toHaveBeenCalledTimes(1);
    w.unmount();
  });
});

describe('KnowledgeLibraryPage · 激活事件与缓存', () => {
  it('页面在 #page-cache 中时挂载不加载，收到 knowledge-library-activate 才加载', async () => {
    document.body.innerHTML = '<div id="page-cache"><div id="page-experience-library"></div></div>';
    const w = await mountPage();
    expect(spies.experienceActivate).not.toHaveBeenCalled();

    window.dispatchEvent(new Event('knowledge-library-activate'));
    await flushPromises();
    expect(spies.experienceActivate).toHaveBeenCalledTimes(1);
    expect(spies.experienceActivate).toHaveBeenCalledWith('');
    w.unmount();
  });

  it('激活时从地址读取 expId 深链参数并传给经验库', async () => {
    document.body.innerHTML = '<div id="page-cache"><div id="page-experience-library"></div></div>';
    window.location.hash = '#/experience-library?expId=99A46443';
    const w = await mountPage();
    expect(spies.experienceActivate).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('knowledge-library-activate'));
    await flushPromises();
    expect(spies.experienceActivate).toHaveBeenCalledWith('99a46443');
    w.unmount();
  });

  it('直接进入页面（不在缓存）挂载即激活并带 expId', async () => {
    window.location.hash = '#experience-library?expId=deadbeef';
    const w = await mountPage();
    expect(spies.experienceActivate).toHaveBeenCalledWith('deadbeef');
    w.unmount();
  });

  it('再次激活会回到运维经验库标签；离开页面重置产品知识库', async () => {
    const w = await mountPage();
    await w.get('#kb-tab-product').trigger('click');
    await flushPromises();
    expect(w.get('#kb-tab-product').attributes('aria-pressed')).toBe('true');

    window.dispatchEvent(new Event('knowledge-library-activate'));
    await flushPromises();
    expect(w.get('#kb-tab-experience').attributes('aria-pressed')).toBe('true');
    expect((w.get('#kb-panel-experience').element as HTMLElement).style.display).not.toBe('none');
    expect(spies.experienceActivate).toHaveBeenCalledTimes(2);

    window.dispatchEvent(new Event('knowledge-library-deactivate'));
    expect(spies.productReset).toHaveBeenCalled();
    w.unmount();
  });
});

describe('KnowledgeLibraryPage · 全局桥', () => {
  it('挂载时注册 switchKbTab / kbRefresh / destroyProductLibraryPage / elOpenAiSession*，卸载后清理', async () => {
    const w = await mountPage();
    expect(typeof bridge.switchKbTab).toBe('function');
    expect(typeof bridge.kbRefresh).toBe('function');
    expect(typeof bridge.destroyProductLibraryPage).toBe('function');
    expect(typeof bridge.elOpenAiSession).toBe('function');
    expect(typeof bridge.elOpenAiSessionForSelection).toBe('function');

    bridge.switchKbTab?.('product');
    await flushPromises();
    expect(spies.productActivate).toHaveBeenCalledTimes(1);
    expect(w.get('#kb-tab-product').attributes('aria-pressed')).toBe('true');

    await bridge.kbRefresh?.();
    expect(spies.productRefresh).toHaveBeenCalledTimes(1);

    bridge.switchKbTab?.('experience');
    await flushPromises();
    expect(spies.productCloseDetail).toHaveBeenCalledTimes(1);

    await bridge.kbRefresh?.();
    expect(spies.experienceRefresh).toHaveBeenCalledTimes(1);

    bridge.destroyProductLibraryPage?.();
    expect(spies.productReset).toHaveBeenCalledTimes(1);

    bridge.elOpenAiSession?.('选中的段落');
    expect(spies.experienceOpenAiSession).toHaveBeenCalledWith('选中的段落');
    bridge.elOpenAiSessionForSelection?.();
    expect(spies.experienceOpenAiSelection).toHaveBeenCalledTimes(1);

    w.unmount();
    expect(bridge.switchKbTab).toBeUndefined();
    expect(bridge.kbRefresh).toBeUndefined();
    expect(bridge.destroyProductLibraryPage).toBeUndefined();
    expect(bridge.elOpenAiSession).toBeUndefined();
    expect(bridge.elOpenAiSessionForSelection).toBeUndefined();
  });

  it('未知标签名按运维经验库处理', async () => {
    const w = await mountPage();
    bridge.switchKbTab?.('product');
    await flushPromises();
    expect(w.get('#kb-tab-product').attributes('aria-pressed')).toBe('true');
    bridge.switchKbTab?.('whatever');
    await flushPromises();
    expect(w.get('#kb-tab-experience').attributes('aria-pressed')).toBe('true');
    expect(spies.productCloseDetail).toHaveBeenCalled();
    w.unmount();
  });

  it('卸载时重置产品知识库并清理全局桥', async () => {
    const w = await mountPage();
    expect(typeof bridge.switchKbTab).toBe('function');
    spies.productReset.mockClear();
    w.unmount();
    expect(spies.productReset).toHaveBeenCalledTimes(1);
    expect(bridge.switchKbTab).toBeUndefined();
    expect(bridge.kbRefresh).toBeUndefined();
    expect(bridge.destroyProductLibraryPage).toBeUndefined();
    expect(bridge.elOpenAiSession).toBeUndefined();
    expect(bridge.elOpenAiSessionForSelection).toBeUndefined();
  });
});
