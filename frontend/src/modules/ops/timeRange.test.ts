import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MINUTES,
  PRESETS,
  buildShortcuts,
  fromLocalInput,
  initialRange,
  presetOf,
  rangeOf,
  toLocalInput,
} from './timeRange';

/**
 * 时间范围的纯逻辑。
 *
 * 这里的每个断言都对应 legacy 侧真实依赖的行为：
 * 值格式必须能被 datetime-local 吃掉、跨度必须对得上预设、
 * 非法输入不能把页面搞崩。
 */
describe('timeRange · 预设定义', () => {
  it('7 档预设，从 15 分钟到 30 天', () => {
    expect(PRESETS.map((p) => p.label)).toEqual([
      '15 分钟', '1 小时', '6 小时', '24 小时', '7 天', '15 天', '30 天',
    ]);
    expect(PRESETS.map((p) => p.minutes)).toEqual([15, 60, 360, 1440, 10080, 21600, 43200]);
  });

  it('key 唯一，否则 presetOf 会认错', () => {
    const keys = PRESETS.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('默认跨度是 24 小时', () => {
    expect(DEFAULT_MINUTES).toBe(1440);
  });
});

describe('timeRange · 区间计算', () => {
  const NOW = new Date('2026-12-11T10:00:00+08:00').getTime();

  it('rangeOf 以传入的 now 为终点往回推', () => {
    const [s, e] = rangeOf(360, NOW);
    expect(e).toBe(NOW);
    expect(Math.round((e - s) / 60000)).toBe(360);
  });

  it('每个预设的跨度都对得上', () => {
    for (const p of PRESETS) {
      const [s, e] = rangeOf(p.minutes, NOW);
      expect(Math.round((e - s) / 60000)).toBe(p.minutes);
    }
  });

  it('buildShortcuts 的 key 是中文标签，返回有效区间', () => {
    const sc = buildShortcuts(() => NOW);
    expect(Object.keys(sc)).toEqual(PRESETS.map((p) => p.label));
    for (const fn of Object.values(sc)) {
      const [s, e] = fn();
      expect(e).toBeGreaterThan(s);
      expect(e).toBe(NOW);
    }
  });
});

describe('timeRange · 格式互转', () => {
  it('toLocalInput 产出 datetime-local 能吃的格式', () => {
    const ts = new Date('2026-12-11T09:05:00+08:00').getTime();
    expect(toLocalInput(ts)).toBe('2026-12-11T09:05');
  });

  it('toLocalInput 正确补零', () => {
    const ts = new Date('2026-01-02T03:04:00+08:00').getTime();
    expect(toLocalInput(ts)).toBe('2026-01-02T03:04');
  });

  it('fromLocalInput 能读回 toLocalInput 的输出', () => {
    const ts = new Date('2026-12-11T09:05:00+08:00').getTime();
    const back = fromLocalInput(toLocalInput(ts));
    expect(back).not.toBeNull();
    // 只精确到分钟，秒被抹掉
    expect(Math.floor(back! / 60000)).toBe(Math.floor(ts / 60000));
  });

  it('非法输入返回 null，不是 NaN', () => {
    expect(fromLocalInput('')).toBeNull();
    expect(fromLocalInput('not-a-date')).toBeNull();
    expect(fromLocalInput('2026-13-45T99:99')).toBeNull();
  });
});

describe('timeRange · 预设反推', () => {
  const NOW = new Date('2026-12-11T10:00:00+08:00').getTime();

  it('标准跨度能认出对应 key', () => {
    for (const p of PRESETS) {
      expect(presetOf(rangeOf(p.minutes, NOW))).toBe(p.key);
    }
  });

  it('非标准跨度给 custom', () => {
    expect(presetOf([NOW - 123 * 60000, NOW])).toBe('custom');
  });

  it('空值给 custom，不能抛错', () => {
    expect(presetOf(null)).toBe('custom');
  });
});

describe('timeRange · 初始值', () => {
  const NOW = new Date('2026-12-11T10:00:00+08:00').getTime();

  it('合法 start/end 优先，不被 preset 覆盖', () => {
    const [s, e] = initialRange('2026-12-01T00:00', '2026-12-01T06:00', 'last7d', NOW);
    expect(Math.round((e - s) / 60000)).toBe(360);
  });

  it('没有 start/end 时按 preset 推', () => {
    const [s, e] = initialRange('', '', 'last6h', NOW);
    expect(Math.round((e - s) / 60000)).toBe(360);
  });

  it('非法 start/end 回落到默认 24 小时，不崩', () => {
    const [s, e] = initialRange('bad', 'worse', 'last24h', NOW);
    expect(Math.round((e - s) / 60000)).toBe(1440);
  });

  it('未知 preset 也回落到默认', () => {
    const [s, e] = initialRange('', '', 'no_such_preset', NOW);
    expect(Math.round((e - s) / 60000)).toBe(1440);
  });

  it('end <= start 视为非法，改用 preset', () => {
    const [s, e] = initialRange('2026-12-01T06:00', '2026-12-01T00:00', 'last6h', NOW);
    expect(e).toBeGreaterThan(s);
    expect(Math.round((e - s) / 60000)).toBe(360);
  });
});
