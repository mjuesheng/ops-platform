import { afterEach, describe, expect, it } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
// @ts-expect-error legacy CommonJS，无类型声明
import { SmartTable } from '../../../Web_UI/common/smart-table.js';
import SmartTableVue from './SmartTable.vue';

/**
 * 真实链路验证 —— 不打桩，用真的 `smart-table.js`。
 *
 * 两部分：
 *
 * A. 旧 class 的事实（21 个页面仍在直接用它，这些事实是适配层设计的依据）：
 *    - 构造函数不渲染，必须显式 render()
 *    - renderCell 拿到的是带 <td> 的 HTML 字符串
 *
 * B. 适配层接上真实 class 后，DOM 里真的有表格（防止"静默空表"）
 */

const COLS = [{ key: 'ip', label: 'IP', width: '120px' }];
const ROWS = [{ ip: '10.0.0.1' }, { ip: '10.0.0.2' }];

// SmartTable.render 里有一个 100ms 的 setTimeout（绑定列设置弹窗关闭监听）。
// 测试结束前等它跑完，否则 vitest 环境销毁后会触发 document is not defined。
afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 150));
});

function hostEl(id: string) {
  const el = document.createElement('div');
  el.id = id;
  document.body.appendChild(el);
  return el;
}

describe('旧 class 的事实：构造函数不渲染', () => {
  it('只 new 不 render：容器是空的', () => {
    const el = hostEl('rt-norender');
    new (SmartTable as new (o: unknown) => unknown)({
      containerId: 'rt-norender', columns: COLS, data: ROWS, showIndex: false,
    });
    expect(el.innerHTML.trim()).toBe('');
    el.remove();
  });

  it('new 之后调 render：容器里出现 table 和数据行', () => {
    const el = hostEl('rt-withrender');
    const t = new (SmartTable as new (o: unknown) => { render(): void })(
      { containerId: 'rt-withrender', columns: COLS, data: ROWS, showIndex: false },
    );
    t.render();
    expect(el.querySelector('table')).toBeTruthy();
    expect(el.querySelectorAll('tbody tr').length).toBe(2);
    el.remove();
  });

  it('旧 renderCell 拿到的是带 td 的 HTML 字符串', () => {
    const el = hostEl('rt-rendercell');
    const t = new (SmartTable as new (o: unknown) => { render(): void })({
      containerId: 'rt-rendercell',
      columns: COLS,
      data: ROWS,
      showIndex: false,
      renderCell: (row: Record<string, unknown>) => `<td class="mine">${row.ip}</td>`,
    });
    t.render();
    expect(el.querySelector('td.mine')?.textContent).toBe('10.0.0.1');
    el.remove();
  });

  it('实例字段可被页面直接读写（适配层必须保留这点）', () => {
    const el = hostEl('rt-fields');
    const t = new (SmartTable as new (o: unknown) => Record<string, unknown>)(
      { containerId: 'rt-fields', columns: COLS, data: ROWS, showIndex: false },
    );
    // 这些字段被 environments.js / ops.js / test-suite.js 直接读写
    t.columnFilters = { ip: ['10.0.0.1'] };
    expect(t.columnFilters).toEqual({ ip: ['10.0.0.1'] });
    expect(t.serverSide).toBe(false);
    expect(typeof t._serverTotal).toBe('number');
    el.remove();
  });
});

describe('适配层 + 真实 class：DOM 里真的有表格', () => {
  it('接上 host.options 后渲染出 table 和行', async () => {
    (window as unknown as { SmartTable: unknown }).SmartTable = SmartTable;

    const containerId = 'bridge-real';
    const el = hostEl(containerId);
    const host = document.createElement('dfx-smart-table');
    (host as unknown as { options: Record<string, unknown> }).options = {
      containerId,
      columns: COLS,
      data: ROWS,
      showIndex: false,
    };

    const w = mount(SmartTableVue, { props: { host }, attachTo: document.body });
    await flushPromises();

    // 关键：不是空表
    expect(el.querySelector('table')).toBeTruthy();
    expect(el.querySelectorAll('tbody tr').length).toBe(2);
    expect(el.textContent).toContain('10.0.0.1');

    w.unmount();
    el.remove();
    delete (window as unknown as { SmartTable?: unknown }).SmartTable;
  });

  it('host.table 是真实 class 实例（字段可访问）', async () => {
    (window as unknown as { SmartTable: unknown }).SmartTable = SmartTable;
    const containerId = 'bridge-fields';
    const el = hostEl(containerId);
    const host = document.createElement('dfx-smart-table');
    (host as unknown as { options: Record<string, unknown> }).options = {
      containerId, columns: COLS, data: ROWS,
    };

    const w = mount(SmartTableVue, { props: { host }, attachTo: document.body });
    await flushPromises();

    const t = (host as unknown as { table: Record<string, unknown> }).table;
    expect(t instanceof (SmartTable as unknown as new () => unknown)).toBe(true);
    // 页面直写的字段都在
    expect('columnFilters' in t).toBe(true);
    expect('serverSide' in t).toBe(true);
    expect('_serverTotal' in t).toBe(true);

    w.unmount();
    el.remove();
    delete (window as unknown as { SmartTable?: unknown }).SmartTable;
  });

  it('容器不存在时不抛错，但给出可见提示（不静默空白）', async () => {
    (window as unknown as { SmartTable: unknown }).SmartTable = SmartTable;
    const host = document.createElement('dfx-smart-table');
    (host as unknown as { options: Record<string, unknown> }).options = {
      containerId: 'definitely-missing-container',
      columns: COLS,
      data: ROWS,
    };

    const w = mount(SmartTableVue, { props: { host }, attachTo: document.body });
    await flushPromises();

    expect(w.find('[role="alert"]').text()).toContain('不存在');

    w.unmount();
    delete (window as unknown as { SmartTable?: unknown }).SmartTable;
  });
});
