import { describe, expect, it } from 'vitest';
import {
  TC_WEEK_DAY_NAMES,
  buildCronUpdate,
  cronFieldOf,
  cronModalTitle,
  cronToDesc,
  generateTcCronFromUI,
  parseTcCronToUI,
  resetTcCronToGlobal,
  updateTcCronPreview,
  type CronUIState,
} from './opsCronModel';

function dailyUI(time: string): CronUIState {
  return { type: 'daily', time, weeklyDays: [], intervalVal: 6, intervalUnit: 'minutes' };
}

function weeklyUI(time: string, days: number[]): CronUIState {
  return { type: 'weekly', time, weeklyDays: days, intervalVal: 6, intervalUnit: 'minutes' };
}

function intervalUI(val: number, unit: 'minutes' | 'hours'): CronUIState {
  return { type: 'interval', time: '03:00', weeklyDays: [], intervalVal: val, intervalUnit: unit };
}

describe('opsCronModel 常量与映射', () => {
  it('周名数组周日在首位（0=周日）', () => {
    expect(TC_WEEK_DAY_NAMES).toEqual(['周日', '周一', '周二', '周三', '周四', '周五', '周六']);
  });

  it('cronFieldOf 覆盖六种巡检类型并按旧逻辑兜底为 reliability_cron', () => {
    expect(cronFieldOf('stab')).toBe('stability_cron');
    expect(cronFieldOf('reli')).toBe('reliability_cron');
    expect(cronFieldOf('csc-stab')).toBe('csc_stability_cron');
    expect(cronFieldOf('csc-reli')).toBe('csc_reliability_cron');
    expect(cronFieldOf('csc-codex-stab')).toBe('csc_codex_stability_cron');
    expect(cronFieldOf('csc-codex-reli')).toBe('csc_codex_reliability_cron');
    expect(cronFieldOf('unknown')).toBe('reliability_cron');
  });

  it('cronModalTitle 按旧 titleMap 返回标题，无专门标题回落「定时配置」', () => {
    expect(cronModalTitle('stab')).toBe('稳定性巡检 定时配置');
    expect(cronModalTitle('reli')).toBe('可靠性巡检 定时配置');
    expect(cronModalTitle('csc-stab')).toBe('CSC稳定性巡检 定时配置');
    expect(cronModalTitle('csc-reli')).toBe('CSC可靠性巡检 定时配置');
    expect(cronModalTitle('csc-codex-stab')).toBe('定时配置');
    expect(cronModalTitle('csc-codex-reli')).toBe('定时配置');
    expect(cronModalTitle('other')).toBe('定时配置');
  });
});

describe('parseTcCronToUI', () => {
  it('空值与不足 5 段回落默认每天 03:00', () => {
    const expected: CronUIState = {
      type: 'daily',
      time: '03:00',
      weeklyDays: [],
      intervalVal: 6,
      intervalUnit: 'minutes',
    };
    expect(parseTcCronToUI(null)).toEqual(expected);
    expect(parseTcCronToUI('')).toEqual(expected);
    expect(parseTcCronToUI('* * *')).toEqual(expected);
    expect(parseTcCronToUI('invalid expr')).toEqual(expected);
  });

  it('5 段每天定时解析为 daily 与补零时间', () => {
    expect(parseTcCronToUI('15 4 * * *')).toEqual(dailyUI('04:15'));
    expect(parseTcCronToUI('0 3 * * *')).toEqual(dailyUI('03:00'));
    expect(parseTcCronToUI('5 23 * * *')).toEqual(dailyUI('23:05'));
  });

  it('6 段（含秒）丢弃秒段按 5 段解析', () => {
    expect(parseTcCronToUI('0 15 4 * * *')).toEqual(dailyUI('04:15'));
    expect(parseTcCronToUI('30 0 */2 1,3 * *')).toEqual(intervalUI(2, 'hours'));
  });

  it('周字段解析为 weekly 与周几数组，非法值被忽略', () => {
    const weekly = parseTcCronToUI('30 2 * * 1,3,5');
    expect(weekly.type).toBe('weekly');
    expect(weekly.time).toBe('02:30');
    expect(weekly.weeklyDays).toEqual([1, 3, 5]);
    expect(parseTcCronToUI('0 3 * * 0,6').weeklyDays).toEqual([0, 6]);
    expect(parseTcCronToUI('0 3 * * 1,9,x').weeklyDays).toEqual([1]);
  });

  it('分钟周期解析为 interval minutes', () => {
    expect(parseTcCronToUI('*/15 * * * *')).toEqual(intervalUI(15, 'minutes'));
    expect(parseTcCronToUI('*/0 * * * *')).toEqual(intervalUI(1, 'minutes'));
    expect(parseTcCronToUI('*/abc * * * *')).toEqual(intervalUI(1, 'minutes'));
  });

  it('小时周期解析为 interval hours', () => {
    expect(parseTcCronToUI('0 */2 * * *')).toEqual(intervalUI(2, 'hours'));
    expect(parseTcCronToUI('0 */0 * * *')).toEqual(intervalUI(1, 'hours'));
  });
});

describe('generateTcCronFromUI', () => {
  it('每天定时生成 5 段 cron', () => {
    expect(generateTcCronFromUI(dailyUI('04:15'))).toBe('15 04 * * *');
    expect(generateTcCronFromUI(dailyUI('03:00'))).toBe('00 03 * * *');
  });

  it('每天定时时间为空时回落 03:00', () => {
    expect(generateTcCronFromUI(dailyUI(''))).toBe('00 03 * * *');
  });

  it('每周定时按数值升序拼接周几，未选周几时周字段为 *', () => {
    expect(generateTcCronFromUI(weeklyUI('02:30', [5, 1, 3]))).toBe('30 02 * * 1,3,5');
    expect(generateTcCronFromUI(weeklyUI('02:30', [6, 0]))).toBe('30 02 * * 0,6');
    expect(generateTcCronFromUI(weeklyUI('02:30', []))).toBe('30 02 * * *');
  });

  it('周期执行生成分钟/小时表达式，非法值回落 1', () => {
    expect(generateTcCronFromUI(intervalUI(15, 'minutes'))).toBe('*/15 * * * *');
    expect(generateTcCronFromUI(intervalUI(2, 'hours'))).toBe('0 */2 * * *');
    expect(generateTcCronFromUI(intervalUI(0, 'minutes'))).toBe('*/1 * * * *');
    expect(generateTcCronFromUI(intervalUI(Number.NaN, 'hours'))).toBe('0 */1 * * *');
  });

  it('parse 与 generate 往返一致', () => {
    const crons = ['15 04 * * *', '30 02 * * 1,3,5', '0 */2 * * *', '*/15 * * * *', '00 03 * * 0,6'];
    for (const cron of crons) {
      expect(generateTcCronFromUI(parseTcCronToUI(cron))).toBe(cron);
    }
  });
});

describe('cronToDesc', () => {
  it('空值描述为未启动', () => {
    expect(cronToDesc(null)).toBe('未启动');
    expect(cronToDesc('')).toBe('未启动');
  });

  it('每天定时描述', () => {
    expect(cronToDesc('0 3 * * *')).toBe('每天 03:00 执行');
    expect(cronToDesc('15 4 * * *')).toBe('每天 04:15 执行');
    expect(cronToDesc('0 15 4 * * *')).toBe('每天 04:15 执行');
  });

  it('每周定时描述用中文周名并以顿号连接', () => {
    expect(cronToDesc('30 2 * * 1,3')).toBe('每周 周一、周三 02:30 执行');
    expect(cronToDesc('0 3 * * 0')).toBe('每周 周日 03:00 执行');
    expect(cronToDesc('0 3 * * 9')).toBe('每周 9 03:00 执行');
  });

  it('分钟与小时周期描述', () => {
    expect(cronToDesc('*/15 * * * *')).toBe('每 15 分钟执行');
    expect(cronToDesc('0 */2 * * *')).toBe('每 2 小时整点执行');
  });

  it('无法解析的表达式原样返回', () => {
    expect(cronToDesc('bad')).toBe('bad');
  });
});

describe('updateTcCronPreview 与 resetTcCronToGlobal', () => {
  it('普通状态按当前表单生成 cron 预览', () => {
    expect(
      updateTcCronPreview({ ui: dailyUI('04:15'), defaultCron: '0 3 * * *', isReset: false }),
    ).toEqual({ text: 'cron: 15 04 * * * -> 每天 04:15 执行', isReset: false });
  });

  it('来自重置且处于重置态时保持默认文案与标记', () => {
    expect(
      updateTcCronPreview({ ui: dailyUI('04:15'), defaultCron: '0 3 * * *', isReset: true }, true),
    ).toEqual({ text: '使用默认: 0 3 * * * -> 每天 03:00 执行', isReset: true });
  });

  it('非重置来源会退出重置态并按表单预览', () => {
    expect(
      updateTcCronPreview({ ui: dailyUI('04:15'), defaultCron: '0 3 * * *', isReset: true }),
    ).toEqual({ text: 'cron: 15 04 * * * -> 每天 04:15 执行', isReset: false });
  });

  it('非重置态传入 fromReset 仍按表单预览', () => {
    expect(
      updateTcCronPreview({ ui: dailyUI('04:15'), defaultCron: '0 3 * * *', isReset: false }, true),
    ).toEqual({ text: 'cron: 15 04 * * * -> 每天 04:15 执行', isReset: false });
  });

  it('resetTcCronToGlobal 拼接默认 cron 与描述', () => {
    expect(resetTcCronToGlobal('0 3 * * *')).toBe('使用默认: 0 3 * * * -> 每天 03:00 执行');
    expect(resetTcCronToGlobal('*/10 * * * *')).toBe('使用默认: */10 * * * * -> 每 10 分钟执行');
  });
});

describe('buildCronUpdate', () => {
  it('cluster-/single- 前缀使用 env_key', () => {
    expect(buildCronUpdate('cluster-abc', 'stability_cron', '0 3 * * *')).toEqual({
      env_key: 'cluster-abc',
      stability_cron: '0 3 * * *',
    });
    expect(buildCronUpdate('single-1', 'csc_reliability_cron', null)).toEqual({
      env_key: 'single-1',
      csc_reliability_cron: null,
    });
  });

  it('IP 形式 envId 使用 env_ip', () => {
    expect(buildCronUpdate('10.0.0.1', 'reliability_cron', null)).toEqual({
      env_ip: '10.0.0.1',
      reliability_cron: null,
    });
    expect(buildCronUpdate('10.0.0.2', 'csc_codex_stability_cron', '*/5 * * * *')).toEqual({
      env_ip: '10.0.0.2',
      csc_codex_stability_cron: '*/5 * * * *',
    });
  });
});
