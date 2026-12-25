import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canUseVueSmartTable, mountSmartTable } from './mountSmartTable';

/**
 * 过渡辅助的测试。
 *
 * 这两个函数是 21 个 legacy 页面接入 Vue 表格的唯一入口，
 * 出错的表现是「整页白」或「表格空」，所以边界要锁死。
 */

class FakeTable {
  renders = 0;
  render() { this.renders++; }
  _triggerServerLoad() { return Promise.resolve(); }
}

/** 造一个最小 DOM：一个容器 */
function setupDom(containerId = 'pl-table') {
  document.body.innerHTML = `<div id="${containerId}"></div>`;
}

/** 注册一个假的 dfx-smart-table，挂载后立刻把实例挂到 el.table */
function registerFakeElement(inst: FakeTable | null = new FakeTable()) {
  const defined: Record<string, CustomElementConstructor> = {};
  vi.stubGlobal('customElements', {
    get: (name: string) => defined[name],
    define: (name: string, ctor: CustomElementConstructor) => { defined[name] = ctor; },
  });
  customElements.define(
    'dfx-smart-table',
    class extends HTMLElement {
      connectedCallback() {
        if (inst) (this as unknown as { table: FakeTable }).table = inst;
      }
    },
  );
  // jsdom 不自动触发 connectedCallback，这里模拟「Vue 挂载完成」
  queueMicrotask(() => {
    document.querySelectorAll('dfx-smart-table').forEach((el) => {
      if (inst) (el as unknown as { table: FakeTable }).table = inst;
    });
  });
}

describe('canUseVueSmartTable', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('元素已注册时返回 true', () => {
    registerFakeElement();
    expect(canUseVueSmartTable()).toBe(true);
  });

  it('元素未注册时返回 false（页面应回落旧路径）', () => {
    vi.stubGlobal('customElements', { get: () => undefined, define: () => {} });
    expect(canUseVueSmartTable()).toBe(false);
  });

  it('没有 customElements 时返回 false，不抛错', () => {
    vi.stubGlobal('customElements', undefined);
    expect(canUseVueSmartTable()).toBe(false);
  });
});

describe('mountSmartTable', () => {
  beforeEach(() => { setupDom(); });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('容器不存在时明确抛错，报出容器 id', async () => {
    registerFakeElement();
    await expect(mountSmartTable('no-such-id', { containerId: 'no-such-id', columns: [] }))
      .rejects.toThrow(/no-such-id/);
  });

  it('把容器替换成自定义元素，宿主内保留带原 id 的 legacy 子容器', async () => {
    registerFakeElement();
    const opts = { containerId: 'pl-table', columns: [{ key: 'a', label: 'A' }] };
    await mountSmartTable('pl-table', opts);
    const el = document.querySelector('dfx-smart-table');
    expect(el).toBeTruthy();
    // 宿主不能持有原 id：legacy render 会对 options.containerId 写 innerHTML，
    // 若宿主就是这个元素，会把 Vue 渲染的报错节点一起清掉。
    expect(el!.id).toBe('');
    // 原 id 落到宿主内的独立子容器上，页面 CSS / getElementById 仍能找到
    const container = el!.querySelector('div#pl-table');
    expect(container).toBeTruthy();
    expect(el!.querySelectorAll('div#pl-table').length).toBe(1);
    // 原来的顶层 div 应该被替换掉了（只存在于宿主内部）
    expect(document.querySelector('body > div#pl-table')).toBeNull();
    expect(opts.containerId).toBe('pl-table');
  });

  it('配置原样挂到元素的 options 上（函数型配置不能丢）', async () => {
    registerFakeElement();
    const getValue = (r: Record<string, unknown>) => r.a;
    const opts = { containerId: 'pl-table', columns: [{ key: 'a', label: 'A', getValue }] };
    await mountSmartTable('pl-table', opts);
    const el = document.querySelector('dfx-smart-table') as unknown as { options: Record<string, unknown> };
    expect(el.options.columns).toEqual([{ key: 'a', label: 'A', getValue }]);
  });

  it('返回的是真实实例，页面可继续调 render/_triggerServerLoad', async () => {
    const inst = new FakeTable();
    registerFakeElement(inst);
    const got = await mountSmartTable('pl-table', { containerId: 'pl-table', columns: [] });
    expect(got).toBe(inst);
    expect(typeof got.render).toBe('function');
    expect(typeof got._triggerServerLoad).toBe('function');
  });

  it('实例迟迟不就绪时超时抛错，不静默返回 null', async () => {
    registerFakeElement(null); // 永远挂不上实例
    await expect(
      mountSmartTable('pl-table', { containerId: 'pl-table', columns: [] }, 50),
    ).rejects.toThrow(/未就绪/);
  });
});
