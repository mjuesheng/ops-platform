import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, Teleport } from 'vue';
import SmartTable from './SmartTable.vue';

/**
 * 适配层测试（托管真实 class）。
 *
 * 关键契约（都被线上问题验证过）：
 *   1. 配置就绪 → 构造实例 + 必须调 render()
 *   2. **配置未就绪 → 静默等待，不能误报"容器不存在"**
 *      （页面是异步取数后才写 options，首次挂载时必然还没有配置）
 *   3. 真配了但容器不存在 → 报错，且报错里的 id 要和实际用的那个一致
 *   4. render() 抛错 → 捕获并显示，不逃出 onMounted
 *
 * 全部用假 class 验证"配置翻译 + 时序"，真实 class 的端到端在 e2e_real_chain.test.ts。
 */

interface Captured {
  options: Record<string, unknown>;
  constructs: number;
  renders: number;
  renderThrows: boolean;
}

let captured: Captured;

function installFakeSmartTable(opts: { renderThrows?: boolean } = {}) {
  captured = { options: {}, constructs: 0, renders: 0, renderThrows: !!opts.renderThrows };
  class FakeSmartTable {
    constructor(options: Record<string, unknown>) {
      captured.options = options;
      captured.constructs++;
      // 与真 class 一致：构造函数**不**渲染
    }
    setData() {}
    setDataServer() {}
    setSourceData() {}
    render() {
      captured.renders++;
      if (captured.renderThrows) throw new Error('boom from render');
    }
    _triggerServerLoad() { return Promise.resolve(); }
  }
  (window as unknown as { SmartTable: unknown }).SmartTable = FakeSmartTable;
}

function makeHost(options?: Record<string, unknown>): HTMLElement {
  const el = document.createElement('dfx-smart-table');
  if (options !== undefined) (el as unknown as { options: Record<string, unknown> }).options = options;
  return el;
}

const COLUMNS = [
  { key: 'cluster_ip', label: '集群IP', width: '140px' },
  {
    key: 'status',
    label: '状态',
    filterable: true,
    filterType: 'select',
    getValue: (row: Record<string, unknown>) => row.status || '',
    getOptions: () => ['running', 'stopped'],
  },
];

/** 在页面里放一个真容器，模拟真实布局 */
function makeContainer(id: string): HTMLElement {
  const d = document.createElement('div');
  d.id = id;
  document.body.appendChild(d);
  return d;
}

async function mountWith(options?: Record<string, unknown>) {
  const host = makeHost(options);
  const w = mount(SmartTable, { props: { host }, attachTo: document.body });
  await flushPromises();
  return { w, host };
}

afterEach(() => {
  document.body.innerHTML = '';
  delete (window as unknown as { SmartTable?: unknown }).SmartTable;
});

describe('SmartTable 适配层 · 配置就绪时正常渲染', () => {
  beforeEach(() => installFakeSmartTable());

  it('构造实例并调一次 render（构造函数不渲染）', async () => {
    makeContainer('c1');
    await mountWith({ containerId: 'c1', columns: COLUMNS });
    expect(captured.constructs).toBe(1);
    expect(captured.renders).toBe(1);
  });

  it('dfxRefresh() 重建后再 render 一次', async () => {
    makeContainer('c2');
    const { host } = await mountWith({ containerId: 'c2', columns: COLUMNS });
    (host as unknown as { dfxRefresh: () => void }).dfxRefresh();
    await flushPromises();
    expect(captured.constructs).toBe(2);
    expect(captured.renders).toBe(2);
  });
});

describe('SmartTable 适配层 · 配置未就绪不能误报', () => {
  beforeEach(() => installFakeSmartTable());

  it('页面还没写 options 时：不构造、不报错、静默等待', async () => {
    const { w } = await mountWith(undefined);
    expect(captured.constructs).toBe(0);
    expect(w.find('[role="alert"]').exists(), '此时不该给用户看错误').toBe(false);
  });

  it('options 存在但没有 columns 时也不报错', async () => {
    const { w } = await mountWith({ containerId: 'c3' });
    expect(captured.constructs).toBe(0);
    expect(w.find('[role="alert"]').exists()).toBe(false);
  });

  it('columns 是空数组时也不报错（还没数据）', async () => {
    const { w } = await mountWith({ containerId: 'c4', columns: [] });
    expect(captured.constructs).toBe(0);
    expect(w.find('[role="alert"]').exists()).toBe(false);
  });

  it('等一会儿后页面写上配置，dfxRefresh() 就能正常渲染', async () => {
    const { host, w } = await mountWith(undefined);
    expect(captured.constructs).toBe(0);

    // 模拟页面异步取数完成
    makeContainer('c5');
    (host as unknown as { options: Record<string, unknown> }).options = {
      containerId: 'c5', columns: COLUMNS, data: [{ status: 'running' }],
    };
    (host as unknown as { dfxRefresh: () => void }).dfxRefresh();
    await flushPromises();

    expect(captured.constructs).toBe(1);
    expect(captured.renders).toBe(1);
    expect(w.find('[role="alert"]').exists()).toBe(false);
  });
});

describe('SmartTable 适配层 · 真异常要报出来', () => {
  beforeEach(() => installFakeSmartTable());

  it('配了 columns 但容器不存在 → 报错，且 id 与实参一致', async () => {
    const { w } = await mountWith({ containerId: 'missing-xyz', columns: COLUMNS });
    const alert = w.find('[role="alert"]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('missing-xyz');
    expect(alert.text()).toContain('不存在');
    // 关键：报错里的 id 必须就是实例真正用的那个，不能是重新生成的随机值
    expect(String(captured.options.containerId)).toBe('missing-xyz');
  });

  it('render() 抛错时给出可见提示，不让异常逃出 mount', async () => {
    installFakeSmartTable({ renderThrows: true });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    makeContainer('c6');
    const { w } = await mountWith({ containerId: 'c6', columns: COLUMNS });
    expect(w.exists()).toBe(true);
    expect(w.find('[role="alert"]').text()).toContain('渲染失败');
    errSpy.mockRestore();
  });

  it('容器不存在时 host.table 保持 null，不暴露半成品实例', async () => {
    const { host } = await mountWith({ containerId: 'missing-xyz', columns: COLUMNS });
    expect((host as unknown as { table?: unknown }).table).toBeNull();
  });

  it('render() 抛错时 host.table 保持 null', async () => {
    installFakeSmartTable({ renderThrows: true });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    makeContainer('c6b');
    const { host } = await mountWith({ containerId: 'c6b', columns: COLUMNS });
    expect((host as unknown as { table?: unknown }).table).toBeNull();
    errSpy.mockRestore();
  });

  it('window.SmartTable 不存在时给出可见提示', async () => {
    delete (window as unknown as { SmartTable?: unknown }).SmartTable;
    const { w } = await mountWith({ containerId: 'c7', columns: COLUMNS });
    expect(w.find('[role="alert"]').text()).toContain('SmartTable 未加载');
  });
});

describe('SmartTable 适配层 · 配置翻译', () => {
  beforeEach(() => installFakeSmartTable());

  it('函数型列配置原样透传', async () => {
    makeContainer('c8');
    await mountWith({ containerId: 'c8', columns: COLUMNS });
    const cols = captured.options.columns as typeof COLUMNS;
    expect(cols[1].getValue!({ status: 'running' })).toBe('running');
    expect(cols[1].getOptions!()).toEqual(['running', 'stopped']);
  });

  it('全部配置项透传，包括 filterBarHtml / 服务端分页', async () => {
    makeContainer('c9');
    const renderCell = () => '<td>x</td>';
    const onPageChange = () => Promise.resolve();
    await mountWith({
      containerId: 'c9',
      columns: COLUMNS,
      data: [{ a: 1 }],
      pageSize: 100,
      pageSizeOptions: [50, 100],
      serverSide: true,
      storageKey: 'dfx.x',
      persistState: true,
      showIndex: false,
      rowKey: 'id',
      fillContainer: true,
      filterBarHtml: '<div>QUICK</div>',
      renderCell,
      onPageChange,
    });
    expect(captured.options.pageSize).toBe(100);
    expect(captured.options.pageSizeOptions).toEqual([50, 100]);
    expect(captured.options.serverSide).toBe(true);
    expect(captured.options.storageKey).toBe('dfx.x');
    expect(captured.options.showIndex).toBe(false);
    expect(captured.options.rowKey).toBe('id');
    expect(captured.options.fillContainer).toBe(true);
    expect(captured.options.filterBarHtml).toBe('<div>QUICK</div>');
    expect(captured.options.renderCell).toBe(renderCell);
    expect(captured.options.onPageChange).toBe(onPageChange);
  });

  it('没指定 containerId 时生成唯一 id，多个实例互不相同，并落到宿主元素 id 上', async () => {
    const a = await mountWith({ columns: COLUMNS, data: [] });
    const idA = captured.options.containerId;
    const b = await mountWith({ columns: COLUMNS, data: [] });
    const idB = captured.options.containerId;
    expect(String(idA)).toMatch(/^dfx-smart-table-/);
    expect(idA).not.toBe(idB);
    expect(a.host.id).toBe(idA);
    expect(b.host.id).toBe(idB);
    a.w.unmount();
    b.w.unmount();
  });

  it('宿主已有 id 时保留并作为兜底 containerId', async () => {
    const host = makeHost({ columns: COLUMNS, data: [] });
    host.id = 'existing-host-id';
    document.body.appendChild(host);
    const w = mount(SmartTable, { props: { host }, attachTo: document.body });
    await flushPromises();
    expect(captured.options.containerId).toBe('existing-host-id');
    expect(host.id).toBe('existing-host-id');
    w.unmount();
  });
});

describe('SmartTable 适配层 · 实例挂回宿主', () => {
  beforeEach(() => installFakeSmartTable());

  it('host.table 是真实实例，页面可继续调 render/_triggerServerLoad', async () => {
    makeContainer('c10');
    const { host } = await mountWith({ containerId: 'c10', columns: COLUMNS });
    const t = (host as unknown as { table?: Record<string, unknown> }).table;
    expect(t).toBeTruthy();
    expect(typeof t!.render).toBe('function');
    expect(typeof t!._triggerServerLoad).toBe('function');
  });

  it('配置未就绪时 host.table 为 null（页面据此知道还没好）', async () => {
    const { host } = await mountWith(undefined);
    expect((host as unknown as { table?: unknown }).table).toBeNull();
  });

  it('卸载后清掉宿主引用', async () => {
    makeContainer('c11');
    const { w, host } = await mountWith({ containerId: 'c11', columns: COLUMNS });
    w.unmount();
    expect((host as unknown as { table?: unknown }).table).toBeNull();
  });

  it('卸载后清掉宿主注入的 dfxRefresh 回调', async () => {
    makeContainer('c12');
    const { w, host } = await mountWith({ containerId: 'c12', columns: COLUMNS });
    expect(typeof (host as unknown as { dfxRefresh?: unknown }).dfxRefresh).toBe('function');
    w.unmount();
    expect((host as unknown as { dfxRefresh?: unknown }).dfxRefresh).toBeUndefined();
  });
});

describe('SmartTable 适配层 · mountSmartTable 宿主内的报错不被 legacy innerHTML 覆盖', () => {
  it('宿主内保留独立 legacy 子容器时，后续重建失败的提示仍显示在宿主里', async () => {
    const containerId = 'mt-table';
    let fail = false;
    class LegacyLikeSmartTable {
      options: Record<string, unknown>;
      constructor(options: Record<string, unknown>) { this.options = options; }
      setData() {}
      setDataServer() {}
      setSourceData() {}
      render() {
        if (fail) throw new Error('boom from render');
        // 模拟 legacy class：直接对 options.containerId 指向的元素写 innerHTML
        const container = document.getElementById(String(this.options.containerId));
        if (container) container.innerHTML = '<table><tbody><tr><td>ok</td></tr></tbody></table>';
      }
      _triggerServerLoad() { return Promise.resolve(); }
    }
    (window as unknown as { SmartTable: unknown }).SmartTable = LegacyLikeSmartTable;

    // 模拟 mountSmartTable 产出的结构：宿主无 id，内部子容器持有原容器 id
    const host = document.createElement('dfx-smart-table');
    const legacyContainer = document.createElement('div');
    legacyContainer.id = containerId;
    host.appendChild(legacyContainer);
    (host as unknown as { options: Record<string, unknown> }).options = {
      containerId, columns: COLUMNS, data: [{ status: 'running' }],
    };
    document.body.appendChild(host);

    // 真实链路里 SmartTable 通过 Teleport 渲染进宿主（见 LegacyWidgets.vue）
    const w = mount(
      defineComponent({
        render: () => h(Teleport, { to: host }, [h(SmartTable, { host })]),
      }),
      { attachTo: document.body },
    );
    await flushPromises();

    // 首次渲染成功：legacy 表格写进子容器，Vue 外壳仍在宿主里
    expect(legacyContainer.querySelector('table')).toBeTruthy();
    expect(host.querySelector('.dfx-smart-table')).toBeTruthy();

    // 后续重建失败：错误提示必须仍显示在宿主里（不能被 legacy innerHTML 清掉）
    fail = true;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    (host as unknown as { dfxRefresh: () => void }).dfxRefresh();
    await flushPromises();
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('渲染失败');
    errSpy.mockRestore();
    w.unmount();
  });
});
