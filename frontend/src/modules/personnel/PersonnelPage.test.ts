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

const okFetcher = (rows: unknown[]) => vi.fn(async (endpoint: string) => {
  if (endpoint.startsWith('/api/pipelines')) return { data: rows };
  return { data: [] };
});

async function mountPage(rows: unknown[] = SUITES) {
  const fetcher = okFetcher(rows);
  const w = mount(PersonnelPage, { props: { fetcher } });
  await flushPromises();
  return { w, fetcher };
}

describe('人员管理页 · 取数', () => {
  it('挂载后并行取三个接口', async () => {
    const { fetcher } = await mountPage();
    const endpoints = fetcher.mock.calls.map((c) => c[0]);
    expect(endpoints).toContain('/api/pipelines?limit=1000');
    expect(endpoints).toContain('/api/envs');
    expect(endpoints).toContain('/api/gitlab/repos');
  });

  it('更新时间写进页面（原 #detail-update-time 的位置）', async () => {
    const { w } = await mountPage();
    const txt = w.find('.updated-at').text();
    expect(txt).not.toBe('-');
    expect(txt.length).toBeGreaterThan(4);
  });

  it('接口返回 null 时不崩，人员为空', async () => {
    const w = mount(PersonnelPage, {
      props: { fetcher: async () => null },
    });
    await flushPromises();
    expect(w.findAll('.summary-item .value')[0].text()).toBe('0');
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
