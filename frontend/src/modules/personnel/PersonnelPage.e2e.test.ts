import { describe, expect, it, vi, beforeAll, afterAll } from 'vitest';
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

const fetcher = (rows: unknown[], overview?: unknown) => vi.fn(async (endpoint: string) => {
  if (endpoint.startsWith('/api/pipelines')) return { data: rows };
  if (endpoint.startsWith('/api/ops/overview-stats')) return overview ?? { maintainerCoverage: [] };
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

describe('人员管理页 · 维护环境关联与筛选按钮', () => {
  it('维护环境列取运维总览的维护人环境数，未匹配显示 -', async () => {
    const w = mount(PersonnelPage, {
      props: {
        fetcher: fetcher(SUITES, {
          maintainerCoverage: [
            { maintainer: '张三', expected: 2, inspected: 0 },
            { maintainer: '王五', expected: 1, inspected: 1 },
          ],
        }),
      },
      attachTo: document.body,
    });
    for (let i = 0; i < 6; i++) {
      await flushPromises();
      await new Promise((r) => setTimeout(r, 0));
    }
    const container = document.getElementById('detail-owner-table-container')!;
    const rowText = (name: string) => {
      const tr = Array.from(container.querySelectorAll('tbody tr')).find((r) => (r.textContent || '').includes(name));
      return tr ? Array.from(tr.children).map((td) => (td.textContent || '').trim()) : null;
    };
    const zhang = rowText('张三')!;
    expect(zhang[1]).toBe('2');
    const li = rowText('李四')!;
    expect(li[1]).toBe('-');
    cleanup(w);
  });

  it('人员列（及所有列）都没有筛选按钮', async () => {
    const w = await mountPage();
    const container = document.getElementById('detail-owner-table-container')!;
    expect(container.querySelectorAll('thead .st-filter').length).toBe(0);
    const nameTh = Array.from(container.querySelectorAll('thead th')).find((th) => (th.textContent || '').includes('人员'))!;
    expect(nameTh).toBeTruthy();
    // 排序按钮仍在
    expect(nameTh.querySelector('.st-sort')).toBeTruthy();
    cleanup(w);
  });
});

describe('人员管理页 · 表格配置未就绪修复', () => {
  it('接口挂起超过 8 秒时列定义已就绪，不出现「表格配置未就绪」报错', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const w = mount(PersonnelPage, {
      props: {
        fetcher: async (endpoint: string) => {
          await gate;
          if (endpoint.startsWith('/api/pipelines')) return { data: SUITES };
          return { maintainerCoverage: [] };
        },
      },
      attachTo: document.body,
    });
    await flushPromises();
    await new Promise((r) => setTimeout(r, 30));
    const host = document.querySelector('dfx-smart-table') as HTMLElement;
    expect(host).toBeTruthy();
    const options = (host as unknown as { options?: Record<string, unknown> }).options;
    expect(options, '接口未返回前 options 应已写入').toBeTruthy();
    expect((options!.columns as unknown[]).length).toBe(7);
    // SmartTable 8 秒检查时配置已就绪，不会进入错误分支
    const alertText = w.findAll('[role="alert"]').map((a) => a.text()).join(' ');
    expect(alertText).not.toContain('表格配置未就绪');

    release();
    for (let i = 0; i < 6; i++) {
      await flushPromises();
      await new Promise((r) => setTimeout(r, 0));
    }
    const container = document.getElementById('detail-owner-table-container')!;
    expect(container.querySelectorAll('tbody tr').length).toBe(3);
    expect(w.findAll('[role="alert"]').map((a) => a.text()).join(' ')).not.toContain('表格配置未就绪');
    cleanup(w);
  });
});

describe('人员管理页 · 恶意人名转义与事件委托', () => {
  const malicious = `');alert(1);// " onmouseover="alert(1)`;
  const img = '<img src=x onerror=alert(1)>';
  const rows = [
    { name: malicious, tester: `${malicious},${img}`, status: '执行中', progress: 3 },
    { name: img, tester: img, status: '已完成', progress: 5 },
  ];

  it('人名与测试人按文本转义渲染，不产生可执行 HTML，按钮不带 onclick 属性', async () => {
    const w = await mountPage(rows);
    const container = w.find('#detail-owner-table-container').element as HTMLElement;
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    for (const el of Array.from(container.querySelectorAll('*'))) {
      expect(el.hasAttribute('onerror')).toBe(false);
      expect(el.hasAttribute('onmouseover')).toBe(false);
    }
    expect(container.textContent).toContain(malicious);
    expect(container.textContent).toContain(img);
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button.action-btn'));
    expect(buttons.length).toBe(4);
    for (const btn of buttons) {
      expect(btn.hasAttribute('onclick')).toBe(false);
      expect(btn.hasAttribute('onmouseover')).toBe(false);
      expect(btn.hasAttribute('onerror')).toBe(false);
    }
    expect(buttons.some((b) => b.dataset.owner === malicious && b.dataset.action === 'detail')).toBe(true);
    expect(buttons.some((b) => b.dataset.owner === img && b.dataset.action === 'suites')).toBe(true);
    cleanup(w);
  });

  it('点详情按钮经父容器事件委托打开弹窗（data-owner 还原原始人名）', async () => {
    const w = await mountPage(rows);
    const container = w.find('#detail-owner-table-container').element as HTMLElement;
    const btn = Array.from(container.querySelectorAll<HTMLButtonElement>('button.action-btn'))
      .find((b) => b.dataset.owner === malicious && b.dataset.action === 'detail')!;
    expect(btn).toBeTruthy();
    btn.click();
    await flushPromises();
    expect(w.find('.modal').classes()).toContain('on');
    expect(w.text()).toContain('责任人详情');
    cleanup(w);
  });

  it('点测试套按钮经事件委托回调父级 onOpenSuites', async () => {
    const onOpenSuites = vi.fn();
    const w = mount(PersonnelPage, {
      props: { fetcher: fetcher(rows), onOpenSuites },
      attachTo: document.body,
    });
    for (let i = 0; i < 6; i++) {
      await flushPromises();
      await new Promise((r) => setTimeout(r, 0));
    }
    const container = w.find('#detail-owner-table-container').element as HTMLElement;
    const btn = Array.from(container.querySelectorAll<HTMLButtonElement>('button.action-btn'))
      .find((b) => b.dataset.owner === img && b.dataset.action === 'suites')!;
    expect(btn).toBeTruthy();
    btn.click();
    await flushPromises();
    expect(onOpenSuites).toHaveBeenCalledWith(img);
    cleanup(w);
  });
});

afterAll(async () => {
  // 等 legacy smart-table 的 100ms 定时器在 jsdom 销毁前跑完
  await new Promise((resolve) => setTimeout(resolve, 150));
});
