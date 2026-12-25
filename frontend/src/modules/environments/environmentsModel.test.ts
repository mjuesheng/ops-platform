import { describe, expect, it } from 'vitest';
import { capacityTone, summarizeLocalEnvs } from './environmentsModel';

function capacity(overrides: Partial<{
  used: number;
  max: number;
  remaining: number;
  percent: number;
}> = {}) {
  return { used: 0, max: 0, remaining: 0, percent: 0, ...overrides };
}

describe('summarizeLocalEnvs', () => {
  it('按传入容量计算百分比、进度条宽度与档位', () => {
    const envs = [
      { status: '使用中', monitor_node_count: 2 },
      { status: '空闲' },
      { status: '异常' },
      { status: '离线', monitor_node_count: 1 },
    ];
    const res = summarizeLocalEnvs(
      envs,
      capacity({ used: 35, max: 50, remaining: 15, percent: 70 }),
    );
    expect(res).toEqual({
      total: 4,
      running: 1,
      idle: 1,
      error: 2,
      monitored: 2,
      capPercent: 70,
      capTone: 'warn',
      capWidth: 70,
    });
  });

  it('容量上限为 0 时进度归零，remaining<=0 档位为 bad', () => {
    const res = summarizeLocalEnvs([], capacity({ used: 0, max: 0, remaining: 0, percent: 50 }));
    expect(res.capPercent).toBe(0);
    expect(res.capWidth).toBe(0);
    expect(res.capTone).toBe('bad');
  });

  it('percent 越界或非法值时夹紧/归零，宽度四舍五入', () => {
    const high = summarizeLocalEnvs(
      [],
      capacity({ used: 100, max: 100, remaining: 10, percent: 150 }),
    );
    expect(high.capPercent).toBe(100);
    expect(high.capWidth).toBe(100);

    const low = summarizeLocalEnvs(
      [],
      capacity({ used: 1, max: 100, remaining: 10, percent: -5 }),
    );
    expect(low.capPercent).toBe(0);
    expect(low.capWidth).toBe(0);

    const nan = summarizeLocalEnvs(
      [],
      capacity({ used: 1, max: 100, remaining: 10, percent: Number.NaN }),
    );
    expect(nan.capPercent).toBe(0);
    expect(nan.capWidth).toBe(0);

    const rounded = summarizeLocalEnvs(
      [],
      capacity({ used: 1, max: 100, remaining: 10, percent: 33.6 }),
    );
    expect(rounded.capPercent).toBe(33.6);
    expect(rounded.capWidth).toBe(34);
  });

  it('remaining>0 且 percent<70 时档位为 ok', () => {
    const res = summarizeLocalEnvs(
      [],
      capacity({ used: 10, max: 100, remaining: 90, percent: 10 }),
    );
    expect(res.capTone).toBe('ok');
  });
});

describe('capacityTone', () => {
  it('按剩余与百分比返回档位', () => {
    expect(capacityTone({ remaining: 0, max: 100, percent: 100 })).toBe('bad');
    expect(capacityTone({ remaining: 10, max: 100, percent: 90 })).toBe('warn');
    expect(capacityTone({ remaining: 50, max: 100, percent: 50 })).toBe('ok');
    expect(capacityTone({ remaining: 10, max: 0, percent: 90 })).toBe('ok');
  });
});
