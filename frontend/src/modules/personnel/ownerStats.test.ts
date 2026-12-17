import { describe, expect, it } from 'vitest';
import {
  OWNER_COLUMNS,
  OWNER_COLUMNS_DEFAULT,
  calcOwnerStats,
  calcOwnerSummary,
  type Suite,
} from './ownerStats';

/**
 * 人员管理聚合逻辑的金标准测试。
 *
 * 这些断言是从 `Web_UI/pages/detail.js:72` 的 `calculateDetailOwnerData`
 * 逐行推出的，不是凭空设计。改造后必须全部通过 —— 否则就是行为变了。
 */

const s = (tester: string, status: string, progress: number): Suite => ({
  tester, status, progress,
});

describe('calcOwnerStats · 基本聚合', () => {
  it('一个人的多个测试套正确累加', () => {
    const r = calcOwnerStats([
      s('张三', '执行中', 3),
      s('张三', '已完成', 5),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]).toEqual({
      name: '张三',
      envCount: 0,
      suiteCount: 2,
      runningCount: 1,
      pendingIssues: 0,
      completedRounds: 8,
    });
  });

  it('多人各算各的', () => {
    const r = calcOwnerStats([s('张三', '执行中', 1), s('李四', '已完成', 2)]);
    expect(r.map((o) => o.name)).toEqual(['张三', '李四']);
    expect(r[0].suiteCount).toBe(1);
    expect(r[1].suiteCount).toBe(1);
  });

  it('只有「执行中」计入 runningCount', () => {
    const r = calcOwnerStats([
      s('甲', '执行中', 0),
      s('甲', '已完成', 0),
      s('甲', '未开始', 0),
      s('甲', '执行中', 0),
    ]);
    expect(r[0].runningCount).toBe(2);
    expect(r[0].suiteCount).toBe(4);
  });

  it('空列表返回空数组', () => {
    expect(calcOwnerStats([])).toEqual([]);
  });
});

describe('calcOwnerStats · tester 字段解析', () => {
  it('逗号分隔的多个负责人各记一次', () => {
    // 一个测试套挂两个人 → 两人都 +1
    const r = calcOwnerStats([s('张三,李四', '执行中', 4)]);
    expect(r).toHaveLength(2);
    expect(r.every((o) => o.suiteCount === 1)).toBe(true);
    expect(r.every((o) => o.runningCount === 1)).toBe(true);
    // 进度各记一次（原始实现逐人累加）
    expect(r.every((o) => o.completedRounds === 4)).toBe(true);
  });

  it('逗号后有空格也能正确拆分', () => {
    const r = calcOwnerStats([s('张三, 李四 ,王五', '', 0)]);
    expect(r.map((o) => o.name)).toEqual(['张三', '李四', '王五']);
  });

  it('连续逗号 / 首尾逗号产生的空项被丢弃', () => {
    const r = calcOwnerStats([s(',张三,,李四,', '', 0)]);
    expect(r.map((o) => o.name)).toEqual(['张三', '李四']);
  });

  it('没有 tester 的测试套被跳过', () => {
    const r = calcOwnerStats([
      { tester: null, status: '执行中', progress: 5 },
      { tester: undefined, status: '执行中', progress: 5 },
      { tester: '', status: '执行中', progress: 5 },
      { tester: '   ', status: '执行中', progress: 5 },
    ]);
    expect(r).toEqual([]);
  });

  it('tester 只有空白字符时不产生人员', () => {
    expect(calcOwnerStats([s('  ', '执行中', 3)])).toEqual([]);
  });
});

describe('calcOwnerStats · 进度累加', () => {
  it('progress 缺失按 0 算', () => {
    const r = calcOwnerStats([{ tester: '甲', status: '执行中' }]);
    expect(r[0].completedRounds).toBe(0);
  });

  it('progress 为 null 按 0 算', () => {
    const r = calcOwnerStats([{ tester: '甲', status: 'x', progress: null as unknown as number }]);
    expect(r[0].completedRounds).toBe(0);
  });

  it('progress 为 0 不丢', () => {
    const r = calcOwnerStats([s('甲', 'x', 0), s('甲', 'x', 0)]);
    expect(r[0].completedRounds).toBe(0);
  });

  it('小数进度累加不取整', () => {
    const r = calcOwnerStats([s('甲', 'x', 0.5), s('甲', 'x', 0.25)]);
    expect(r[0].completedRounds).toBe(0.75);
  });
});

describe('calcOwnerStats · 恒为 0 的字段', () => {
  it('envCount 与 pendingIssues 没有数据来源，保持 0', () => {
    // 原始实现里这两个字段从未被赋值。保持一致性，不擅自补逻辑。
    const r = calcOwnerStats([s('甲', '执行中', 9)]);
    expect(r[0].envCount).toBe(0);
    expect(r[0].pendingIssues).toBe(0);
  });
});

describe('calcOwnerSummary · 汇总卡片', () => {
  it('四个数与页面展示口径一致', () => {
    const owners = calcOwnerStats([
      s('张三', '执行中', 3),
      s('李四', '已完成', 5),
      s('张三', '已完成', 2),
    ]);
    const sum = calcOwnerSummary(owners);
    expect(sum.peopleCount).toBe(2);
    expect(sum.totalSuites).toBe(3);
    expect(sum.runningCount).toBe(1);
    expect(sum.totalRounds).toBe(10);
  });

  it('空列表全是 0', () => {
    expect(calcOwnerSummary([])).toEqual({
      peopleCount: 0, totalSuites: 0, runningCount: 0, totalRounds: 0,
    });
  });

  it('只统计传入的人（筛选后汇总用）', () => {
    const all = calcOwnerStats([s('张三', 'x', 3), s('李四', 'x', 5)]);
    const onlyZhang = all.filter((o) => o.name === '张三');
    const sum = calcOwnerSummary(onlyZhang);
    expect(sum.peopleCount).toBe(1);
    expect(sum.totalSuites).toBe(1);
    expect(sum.totalRounds).toBe(3);
  });
});

describe('列定义与原页面一致', () => {
  it('7 列，key 与顺序都对', () => {
    expect(OWNER_COLUMNS.map((c) => c.key)).toEqual([
      'name', 'envCount', 'suiteCount', 'runningCount', 'pendingIssues', 'completedRounds', 'actions',
    ]);
  });

  it('只有人员和操作列的 filterable/sortable 与原来一致', () => {
    const name = OWNER_COLUMNS.find((c) => c.key === 'name')!;
    expect(name.filterable).toBe(true);
    expect(name.sortable).toBe(true);
    expect(name.filterType).toBe('text');

    const actions = OWNER_COLUMNS.find((c) => c.key === 'actions')!;
    expect(actions.sortable).toBe(false);
    expect(actions.filterable).toBe(false);

    // 其余数值列可排序但不可筛选
    for (const k of ['envCount', 'suiteCount', 'runningCount', 'pendingIssues', 'completedRounds']) {
      const c = OWNER_COLUMNS.find((x) => x.key === k)!;
      expect(c.sortable).toBe(true);
      expect(c.filterable).toBe(false);
    }
  });

  it('默认可见列 = 全部列', () => {
    expect(OWNER_COLUMNS_DEFAULT).toEqual(OWNER_COLUMNS.map((c) => c.key));
  });

  it('各列宽度为百分比且合计 100%，人员/操作列比数字列宽', () => {
    const widths = OWNER_COLUMNS.map((c) => c.width);
    for (const width of widths) expect(width).toMatch(/^\d+%$/);
    expect(widths.reduce((sum, width) => sum + Number.parseInt(width, 10), 0)).toBe(100);
    const pct = (key: string) => Number.parseInt(OWNER_COLUMNS.find((c) => c.key === key)!.width, 10);
    expect(pct('name')).toBeGreaterThan(pct('envCount'));
    expect(pct('actions')).toBeGreaterThan(pct('envCount'));
    expect(pct('suiteCount')).toBeGreaterThan(pct('runningCount'));
  });
});
