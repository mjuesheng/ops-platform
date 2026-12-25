import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import PersonnelPage from './PersonnelPage.vue';
import { calcOwnerStats } from './ownerStats';

/**
 * 人员管理页组件测试。
 *
 * 断言对照的是原 `Web_UI/pages/detail.js` 的行为：
 *   - 汇总卡四个数与 renderDetailOwnerSummary 同口径
 *   - 详情弹窗内容与 showDetailOwnerDetail 同字段
 *   - 详情里"负责的测试套"用的是 tester === name 精确匹配（原行为）
 *   - 超过 10 条时显示"...还有 N 个"
 */

const SUITES = [
  { name: '套A', tester: '张三', status: '执行中', progress: 3 },
  { name: '套B', tester: '张三', status: '已完成', progress: 5 },
  { name: '套C', tester: '李四', status: '执行中', progress: 2 },
  { name: '套D', tester: '张三,李四', status: '已完成', progress: 1 },
];

const okFetcher = (rows: unknown[], overview?: unknown) => vi.fn(async (endpoint: string) => {
  if (endpoint.startsWith('/api/pipelines')) return { data: rows };
  if (endpoint.startsWith('/api/ops/overview-stats')) return overview ?? { maintainerCoverage: [] };
  return { data: [] };
});

/** 读取页面写到 dfx-smart-table 元素上的 options */
function tableOptionsOf(w: Awaited<ReturnType<typeof mountPage>>['w'] | ReturnType<typeof mount>) {
  const host = w.find('dfx-smart-table');
  return (host.element as unknown as { options?: Record<string, unknown> }).options;
}

async function mountPage(rows: unknown[] = SUITES) {
  const fetcher = okFetcher(rows);
  const w = mount(PersonnelPage, { props: { fetcher } });
  await flushPromises();
  return { w, fetcher };
}

describe('人员管理页 · 取数', () => {
  it('挂载后并行取测试套与运维总览两个接口，不再请求未使用的 /api/envs 与 /api/gitlab/repos', async () => {
    const { fetcher } = await mountPage();
    const endpoints = fetcher.mock.calls.map((c) => c[0]).sort();
    expect(endpoints).toEqual(['/api/ops/overview-stats', '/api/pipelines?limit=1000']);
    expect(endpoints).not.toContain('/api/envs');
    expect(endpoints).not.toContain('/api/gitlab/repos');
  });

  it('接口未返回前就把列定义写入表格（避免 SmartTable 8 秒报表格配置未就绪）', async () => {
    let resolveAll: () => void = () => {};
    const gate = new Promise<void>((resolve) => { resolveAll = resolve; });
    const w = mount(PersonnelPage, {
      props: {
        fetcher: async (endpoint: string) => {
          await gate;
          return endpoint.startsWith('/api/pipelines') ? { data: SUITES } : { maintainerCoverage: [] };
        },
      },
    });
    await flushPromises();
    const early = tableOptionsOf(w);
    expect(early, '取数返回前 options 应已就绪').toBeTruthy();
    expect(Array.isArray(early!.columns)).toBe(true);
    expect((early!.columns as unknown[]).length).toBe(7);
    expect(Array.isArray(early!.data)).toBe(true);
    resolveAll();
    await flushPromises();
    const later = tableOptionsOf(w);
    expect((later!.data as unknown[]).length).toBe(2);
  });

  it('人员列的「维护环境」数来自运维总览的 maintainerCoverage', async () => {
    const fetcher = okFetcher(SUITES, {
      maintainerCoverage: [
        { maintainer: '张三', expected: 4, inspected: 2 },
        { maintainer: '李四', expected: 1, inspected: 1 },
      ],
    });
    const w = mount(PersonnelPage, {
      props: { fetcher },
    });
    await flushPromises();
    const data = tableOptionsOf(w)!.data as Array<{ name: string; envCount: number }>;
    const byName = Object.fromEntries(data.map((o) => [o.name, o.envCount]));
    expect(byName['张三']).toBe(4);
    expect(byName['李四']).toBe(1);
  });

  it('运维总览接口失败/为空时维护环境数按 0 处理，测试套列表照常展示', async () => {
    const w = mount(PersonnelPage, {
      props: {
        fetcher: async (endpoint: string) => {
          if (endpoint.startsWith('/api/pipelines')) return { data: SUITES };
          if (endpoint.startsWith('/api/ops/overview-stats')) throw new Error('overview down');
          return null;
        },
      },
    });
    await flushPromises();
    expect(w.findAll('.summary-item .value')[0].text()).toBe('2');
    const data = tableOptionsOf(w)!.data as Array<{ envCount: number }>;
    expect(data.every((o) => o.envCount === 0)).toBe(true);
  });

  it('更新时间写进页面（原 #detail-update-time 的位置）', async () => {
    const { w } = await mountPage();
    const txt = w.find('.updated-at').text();
    expect(txt).not.toBe('-');
    expect(txt.length).toBeGreaterThan(4);
  });

  it('筛选结果为空时汇总卡归零，不回退到全量数据', async () => {
    const { w } = await mountPage();
    const options = tableOptionsOf(w)!;
    (options.onFilterChange as (rows: unknown[]) => void)([]);
    await flushPromises();
    const values = w.findAll('.summary-item .value').map((v) => v.text());
    expect(values.length).toBeGreaterThan(0);
    expect(values.every((v) => v === '0')).toBe(true);
  });

  it('接口返回 null 时按加载失败处理并显示可见错误', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const w = mount(PersonnelPage, {
      props: { fetcher: async () => null },
    });
    await flushPromises();
    expect(w.find('[role="alert"]').text()).toContain('测试套列表加载失败');
    expect(w.find('[role="alert"]').text()).toContain('加载失败');
    expect(w.findAll('.summary-item .value')[0].text()).toBe('0');
    errSpy.mockRestore();
  });

  it('接口抛错时显示可见错误', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const w = mount(PersonnelPage, {
      props: { fetcher: async () => { throw new Error('net down'); } },
    });
    await flushPromises();
    expect(w.find('[role="alert"]').text()).toContain('加载失败');
    errSpy.mockRestore();
  });
});

describe('人员管理页 · 汇总卡', () => {
  it('四个数与原 renderDetailOwnerSummary 同口径', async () => {
    const { w } = await mountPage();
    const owners = calcOwnerStats(SUITES as never);
    const items = w.findAll('.summary-item');
    expect(items).toHaveLength(4);

    const expectPeople = owners.length;
    const expectSuites = owners.reduce((s, o) => s + o.suiteCount, 0);
    const expectRunning = owners.reduce((s, o) => s + o.runningCount, 0);
    const expectRounds = owners.reduce((s, o) => s + o.completedRounds, 0);

    expect(items[0].find('.value').text()).toBe(String(expectPeople));
    expect(items[0].find('.label').text()).toBe('人员总数');
    expect(items[1].find('.value').text()).toBe(String(expectSuites));
    expect(items[1].find('.label').text()).toBe('负责测试套');
    expect(items[2].find('.value').text()).toBe(String(expectRunning));
    expect(items[2].find('.label').text()).toBe('执行中');
    expect(items[3].find('.value').text()).toBe(String(expectRounds));
    expect(items[3].find('.label').text()).toBe('累计进度');
  });

  it('「执行中」用强调色（原实现 style="color:var(--c)"）', async () => {
    const { w } = await mountPage();
    expect(w.findAll('.summary-item')[2].find('.value').classes()).toContain('running');
  });
});

describe('人员管理页 · 详情弹窗', () => {
  /** 直接从组件暴露的方法打开详情（等价于点表格里的「详情」） */
  async function openDetail(rows: unknown[] = SUITES, name = '张三') {
    const w = mount(PersonnelPage, {
      // dfx-smart-table 未注册，stub 掉避免告警；详情逻辑与它无关
      global: { stubs: { 'dfx-smart-table': true } },
      props: { fetcher: okFetcher(rows) },
    });
    await flushPromises();
    (w.vm as unknown as { openOwnerDetail: (n: string) => void }).openOwnerDetail(name);
    await flushPromises();
    return w;
  }

  it('打开后弹窗有 on 类', async () => {
    const w = await openDetail();
    expect(w.find('.modal').classes()).toContain('on');
  });

  it('四个字段与 owner 数据一致', async () => {
    const w = await openDetail();
    const items = w.findAll('.detail-item');
    expect(items).toHaveLength(4);
    expect(items[0].text()).toContain('姓名');
    expect(items[0].text()).toContain('张三');
    expect(items[1].text()).toContain('负责测试套');
    expect(items[2].text()).toContain('执行中任务');
    expect(items[3].text()).toContain('已完成轮次');
  });

  it('「负责的测试套」按逗号拆分匹配（与聚合口径一致）', async () => {
    const w = await openDetail();
    // SUITES 里 tester 含张三的有：套A(张三)、套B(张三)、套D(张三,李四) = 3 个
    // 原实现用 tester === name 精确比较，只能命中 套A、套B（2 个），
    // 但表格里聚合出的是 3 —— 两处数字不一致，用户会以为坏了。已修为拆分匹配。
    const h4 = w.find('.detail-suites h4').text();
    expect(h4).toContain('(3个)');
  });

  it('详情里的套数与表格里的「负责测试套」列一致（防止两处数字打架）', async () => {
    const w = await openDetail();
    const owners = calcOwnerStats(SUITES as never);
    const zhang = owners.find((o) => o.name === '张三')!;
    // 表格该列显示的值
    const tableValue = String(zhang.suiteCount);
    // 详情标题里的值
    const detailValue = w.find('.detail-suites h4').text().match(/\((\d+)个\)/)?.[1];
    expect(detailValue).toBe(tableValue);
  });

  it('列出前 10 条，超过时显示剩余数量', async () => {
    const many = Array.from({ length: 13 }, (_, i) => ({
      name: `套${i}`, tester: '张三', status: '执行中', progress: 1,
    }));
    const w = await openDetail(many);
    expect(w.findAll('.suite-row')).toHaveLength(10);
    expect(w.find('.suite-more').text()).toContain('还有 3 个');
  });

  it('不超过 10 条时不显示"还有"', async () => {
    const w = await openDetail();
    expect(w.find('.suite-more').exists()).toBe(false);
  });

  it('关闭后弹窗失去 on 类', async () => {
    const w = await openDetail();
    await w.find('.modal-close').trigger('click');
    expect(w.find('.modal').classes()).not.toContain('on');
  });

  it('不存在的人名不打开弹窗', async () => {
    const w = await openDetail(SUITES, '查无此人');
    expect(w.find('.modal').classes()).not.toContain('on');
  });
});

describe('人员管理页 · 跳转测试套', () => {
  it('点「查看测试套」回调带责任人名', async () => {
    const onOpenSuites = vi.fn();
    const w = mount(PersonnelPage, {
      global: { stubs: { 'dfx-smart-table': true } },
      props: { fetcher: okFetcher(SUITES), onOpenSuites },
    });
    await flushPromises();
    (w.vm as unknown as { openOwnerDetail: (n: string) => void }).openOwnerDetail('张三');
    await flushPromises();
    await w.find('.btn-secondary').trigger('click');
    expect(onOpenSuites).toHaveBeenCalledWith('张三');
  });
});

describe('人员管理页 · 卸载清理 window 桥接', () => {
  it('挂载写入桥接函数，卸载后删除', async () => {
    const w = mount(PersonnelPage, { props: { fetcher: okFetcher(SUITES) } });
    await flushPromises();
    const g = window as unknown as Record<string, unknown>;
    expect(typeof g.__personnelOpenDetail).toBe('function');
    expect(typeof g.__personnelOpenSuites).toBe('function');
    w.unmount();
    expect(g.__personnelOpenDetail).toBeUndefined();
    expect(g.__personnelOpenSuites).toBeUndefined();
  });

  it('卸载时若全局被替换成别的函数则不删除', async () => {
    const w = mount(PersonnelPage, { props: { fetcher: okFetcher(SUITES) } });
    await flushPromises();
    const g = window as unknown as Record<string, unknown>;
    const replacement = vi.fn();
    g.__personnelOpenDetail = replacement;
    w.unmount();
    expect(g.__personnelOpenDetail).toBe(replacement);
    delete g.__personnelOpenDetail;
    delete g.__personnelOpenSuites;
  });
});
