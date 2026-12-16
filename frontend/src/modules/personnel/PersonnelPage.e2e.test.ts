import { describe, expect, it, vi, beforeAll } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
// @ts-expect-error legacy CommonJS，无类型声明
import { SmartTable } from '../../../../Web_UI/common/smart-table.js';
import PersonnelPage from './PersonnelPage.vue';
import SmartTableVue from '../../components/SmartTable.vue';

/**
 * 人员管理页的**端到端渲染验证**（真实 SmartTable + 真实 DOM + 真实元素注册）。
 *
 * 为什么必须有这一层：
 * 之前的单测只验了聚合逻辑和汇总卡，从没验证"表格到底渲染出来没有"。
 * 交付时页面是坏的：传给 SmartTable 的 containerId 在 DOM 里不存在，
 * 真 class 的 render() 静默 return，页面上只有一句提示、没有表格。
 *
 * 做法：在测试里**真的注册 dfx-smart-table 自定义元素**（等价于页面里
 * LegacyWidgets 做的事），挂上 Vue 组件，让整条链路跑通。
 */

const SUITES = [
  { name: '套A', tester: '张三', status: '执行中', progress: 3 },
  { name: '套B', tester: '李四', status: '已完成', progress: 5 },
  { name: '套C', tester: '王五', status: '执行中', progress: 2 },
];

const fetcher = (rows: unknown[]) => vi.fn(async (endpoint: string) => {
  if (endpoint.startsWith('/api/pipelines')) return { data: rows };
  return { data: [] };
});

/** 已挂载的 Vue 应用，卸载时统一处理 */
const mountedApps: Array<{ unmount: () => void; el: HTMLElement }> = [];

beforeAll(async () => {
  (window as unknown as { SmartTable: unknown }).SmartTable = SmartTable;

  // 真的注册自定义元素：连到宿主后，把 SmartTableVue 挂进去（等价于 LegacyWidgets）
  if (!customElements.get('dfx-smart-table')) {
    const { createApp, h } = await import('vue');
    customElements.define(
      'dfx-smart-table',
      class extends HTMLElement {
        connectedCallback() {
          // 等页面把 options 写上来（PersonnelPage 在 load 后写）
          setTimeout(() => {
            const app = createApp({
              render: () => h(SmartTableVue, { host: this }),
            });
            app.mount(this);
            mountedApps.push({ unmount: () => app.unmount(), el: this });
          }, 0);
        }
      },
    );
  }
});

async function mountPage(rows: unknown[] = SUITES) {
  const w = mount(PersonnelPage, {
    props: { fetcher: fetcher(rows) },
    attachTo: document.body,
  });
  // 等：取数 → nextTick → 写 options → connectedCallback → setTimeout → 挂 Vue → 组件 rebuild → render
  for (let i = 0; i < 6; i++) {
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
  }
  return w;
}

function cleanup(w: ReturnType<typeof mount>) {
  w.unmount();
  for (const a of mountedApps.splice(0)) {
    try { a.unmount(); } catch { /* 已卸载 */ }
    a.el.remove();
  }
}

describe('人员管理页 · 传给表格的配置', () => {
  it('containerId 指向 DOM 里真实存在的容器', async () => {
    const w = await mountPage();
    const host = document.querySelector('dfx-smart-table') as HTMLElement;
    expect(host, '页面里应有 dfx-smart-table 元素').toBeTruthy();

    const options = (host as unknown as { options?: Record<string, unknown> }).options;
    expect(options, '页面应把 options 挂到宿主元素上').toBeTruthy();

    const cid = String(options!.containerId);
    expect(document.getElementById(cid), `containerId=${cid} 必须在 DOM 里存在`).toBeTruthy();

    cleanup(w);
  });

  it('7 列、3 行数据、分页与列设置都传了', async () => {
    const w = await mountPage();
    const host = document.querySelector('dfx-smart-table') as HTMLElement;
    const options = (host as unknown as { options: Record<string, unknown> }).options;

    expect((options.columns as unknown[]).length).toBe(7);
    expect((options.data as unknown[]).length).toBe(3);
    expect(options.pageSize).toBe(20);
    expect(options.showIndex).toBe(false);
    expect(options.storageKey).toBe('owner_visible_columns');

    cleanup(w);
  });

  it('renderCell / onFilterChange 是函数（没被序列化）', async () => {
    const w = await mountPage();
    const host = document.querySelector('dfx-smart-table') as HTMLElement;
    const options = (host as unknown as { options: Record<string, unknown> }).options;
    expect(typeof options.renderCell).toBe('function');
    expect(typeof options.onFilterChange).toBe('function');
    cleanup(w);
  });
});

describe('人员管理页 · 真实渲染结果', () => {
  it('容器里真的出现 table 和 3 行数据', async () => {
    const w = await mountPage();
    const container = document.getElementById('detail-owner-table-container');
    expect(container, '容器必须在 DOM 里').toBeTruthy();
    expect(container!.querySelector('table'), '容器里必须有 table').toBeTruthy();
    expect(container!.querySelectorAll('tbody tr').length).toBe(3);
    cleanup(w);
  });

  it('表格里有人员姓名', async () => {
    const w = await mountPage();
    const text = document.getElementById('detail-owner-table-container')!.textContent || '';
    expect(text).toContain('张三');
    expect(text).toContain('李四');
    expect(text).toContain('王五');
    cleanup(w);
  });

  it('表头 7 列且中文标签正确', async () => {
    const w = await mountPage();
    const container = document.getElementById('detail-owner-table-container')!;
    const thText = Array.from(container.querySelectorAll('thead th'))
      .map((th) => (th.textContent || '').replace(/\s/g, ''));
    for (const label of ['人员', '维护环境', '负责测试套', '执行中', '待处理问题', '已完成轮次', '操作']) {
      expect(thText.some((t) => t.includes(label)), `表头应含「${label}」`).toBe(true);
    }
    cleanup(w);
  });

  it('每行有「详情」「测试套」两个按钮（3 人 = 6 个）', async () => {
    const w = await mountPage();
    const container = document.getElementById('detail-owner-table-container')!;
    expect(container.querySelectorAll('tbody .action-btn').length).toBe(6);
    cleanup(w);
  });

  it('没有"不存在 / 渲染失败"这类错误提示', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const w = await mountPage();
    const alertText = w.findAll('[role="alert"]').map((a) => a.text()).join(' ');
    expect(alertText).not.toContain('不存在');
    expect(alertText).not.toContain('渲染失败');
    cleanup(w);
    errSpy.mockRestore();
  });

  it('汇总卡与数据一致（3 人 / 3 套 / 2 执行中）', async () => {
    const w = await mountPage();
    const values = w.findAll('.summary-item .value').map((v) => v.text());
    expect(values[0]).toBe('3');
    expect(values[1]).toBe('3');
    expect(values[2]).toBe('2');
    cleanup(w);
  });

  it('内联 onclick 真的挂上了 window（点详情能开弹窗）', async () => {
    const w = await mountPage();
    const fn = (window as unknown as { __personnelOpenDetail?: (n: string) => void }).__personnelOpenDetail;
    expect(typeof fn).toBe('function');
    fn!('张三');
    await flushPromises();
    expect(w.find('.modal').classes()).toContain('on');
    expect(w.text()).toContain('责任人详情');
    cleanup(w);
  });

  it('线上真实数据形态：tester 全是逗号分隔多人，详情列表不能为空', async () => {
    // 线上 210/210 条的 tester 都是 "A,B,C" 这种形态。
    // 原实现用精确比较，导致表格说"负责 N 个套"、详情列表却是 0 个。
    const realShape = [
      { name: '套1', tester: '员佳毅94211,汪仕鑫93776,刘荣飞52253', status: '执行中', progress: 1 },
      { name: '套2', tester: '员佳毅94211,汪仕鑫93776', status: '已完成', progress: 2 },
      { name: '套3', tester: '程祖钊63369', status: '执行中', progress: 3 },
    ];
    const w = await mountPage(realShape);

    // 表格里员佳毅应有 2 个套
    const text = document.getElementById('detail-owner-table-container')!.textContent || '';
    expect(text).toContain('员佳毅94211');

    const fn = (window as unknown as { __personnelOpenDetail: (n: string) => void }).__personnelOpenDetail;
    fn('员佳毅94211');
    await flushPromises();

    // 详情列表必须有内容，且条数与表格一致
    const rows = w.findAll('.suite-row');
    expect(rows.length, '详情列表不能为空（原实现恒空）').toBeGreaterThan(0);
    const heading = w.find('.detail-suites h4').text();
    expect(heading).toContain('(2个)');

    cleanup(w);
  });
});
