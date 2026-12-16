import { describe, expect, it } from 'vitest';
import { calcOwnerStats, calcOwnerSummary } from './ownerStats';

/**
 * 人员聚合的“退休快照”测试（原 `ownerStats.parity.test.ts` 的替代）。
 *
 * 原来的对拍测试从 `Web_UI/pages/detail.js` 里抽 `calculateDetailOwnerData`
 * 源码来跑；2026-12-15 该旧实现退役（文件删除），抽取方式失效。
 * 这里把新旧对拍验证过的输出**冻结成显式期望值**，继续锁住聚合口径：
 *   - 输入与旧对拍用例逐条一致
 *   - 期望值取自退役前的旧实现实际输出（2026-12-15 抓取）
 * 之后如果有人改动 `calcOwnerStats` 的行为，这些断言会立刻发现。
 */

const owner = (
  name: string,
  suiteCount: number,
  runningCount: number,
  completedRounds: number,
) => ({
  name,
  envCount: 0,
  suiteCount,
  runningCount,
  pendingIssues: 0,
  completedRounds,
});

describe('calcOwnerStats · 旧实现输出快照', () => {
  it('单人多套', () => {
    const suites = [
      { tester: '张三', status: '执行中', progress: 3 },
      { tester: '张三', status: '已完成', progress: 5 },
    ];
    expect(calcOwnerStats(suites)).toEqual([owner('张三', 2, 1, 8)]);
  });

  it('多人混合状态', () => {
    const suites = [
      { tester: '张三', status: '执行中', progress: 1 },
      { tester: '李四', status: '已完成', progress: 2 },
      { tester: '王五', status: '未开始', progress: 0 },
    ];
    expect(calcOwnerStats(suites)).toEqual([
      owner('张三', 1, 1, 1),
      owner('李四', 1, 0, 2),
      owner('王五', 1, 0, 0),
    ]);
  });

  it('一个测试套挂多人（逗号分隔）', () => {
    const suites = [{ tester: '张三,李四', status: '执行中', progress: 4 }];
    expect(calcOwnerStats(suites)).toEqual([
      owner('张三', 1, 1, 4),
      owner('李四', 1, 1, 4),
    ]);
  });

  it('逗号带空格与空项', () => {
    const suites = [{ tester: '张三, 李四 ,, 王五,', status: '执行中', progress: 2 }];
    expect(calcOwnerStats(suites)).toEqual([
      owner('张三', 1, 1, 2),
      owner('李四', 1, 1, 2),
      owner('王五', 1, 1, 2),
    ]);
  });

  it('缺 tester 的被跳过', () => {
    const suites = [
      { tester: null, status: '执行中', progress: 5 },
      { tester: '', status: '执行中', progress: 5 },
      { tester: '张三', status: '执行中', progress: 1 },
    ];
    expect(calcOwnerStats(suites)).toEqual([owner('张三', 1, 1, 1)]);
  });

  it('progress 缺失按 0 累加', () => {
    const suites = [
      { tester: '甲', status: '执行中' },
      { tester: '乙', status: 'x', progress: undefined },
    ];
    expect(calcOwnerStats(suites)).toEqual([
      owner('甲', 1, 1, 0),
      owner('乙', 1, 0, 0),
    ]);
  });

  it('空列表', () => {
    expect(calcOwnerStats([])).toEqual([]);
  });

  it('200 条固定种子数据的输出与旧实现一致', () => {
    const names = ['张三', '李四', '王五', '赵六', '钱七'];
    const statuses = ['执行中', '已完成', '未开始', '暂停'];
    const suites = [];
    for (let i = 0; i < 200; i++) {
      const k = ((i * 7) % 4) + 1;
      const picked = Array.from({ length: k }, (_, j) => names[(i + j * 3) % names.length]);
      suites.push({
        tester: picked.join(','),
        status: statuses[i % statuses.length],
        progress: i % 11,
      });
    }
    expect(calcOwnerStats(suites)).toEqual([
      owner('张三', 100, 10, 505),
      owner('李四', 100, 10, 496),
      owner('钱七', 100, 10, 496),
      owner('王五', 100, 10, 496),
      owner('赵六', 100, 10, 496),
    ]);
  });
});

describe('calcOwnerSummary · 旧实现输出快照', () => {
  it('汇总口径与旧 renderDetailOwnerSummary 一致', () => {
    const suites = [
      { tester: '张三', status: '执行中', progress: 3 },
      { tester: '李四,王五', status: '已完成', progress: 2 },
      { tester: '张三', status: '已完成', progress: 1 },
    ];
    const owners = calcOwnerStats(suites);
    expect(owners).toEqual([
      owner('张三', 2, 1, 4),
      owner('李四', 1, 0, 2),
      owner('王五', 1, 0, 2),
    ]);
    expect(calcOwnerSummary(owners)).toEqual({
      peopleCount: 3,
      totalSuites: 4,
      runningCount: 1,
      totalRounds: 8,
    });
  });
});
