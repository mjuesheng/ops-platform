import { describe, expect, it } from 'vitest';
import { date, requestId, size, statuses } from './types';

describe('upgrades/types · 纯函数与状态文案', () => {
  it('状态表包含常见升级状态中文', () => {
    expect(statuses.pending).toBe('排队中');
    expect(statuses.running).toBe('执行中');
    expect(statuses.succeeded).toBe('已成功');
    expect(statuses.failed).toBe('失败');
    expect(statuses.uncertain).toBe('待人工核对');
  });

  it('date 空值返回破折号，有效时间可格式化', () => {
    expect(date('')).toBe('—');
    expect(date('2026-01-02T03:04:05Z')).not.toBe('—');
  });

  it('size 空值返回破折号，字节换算为 MB', () => {
    expect(size(null as unknown as number)).toBe('—');
    expect(size(0)).toBe('0.0 MB');
    expect(size(1048576)).toBe('1.0 MB');
    expect(size(1572864)).toBe('1.5 MB');
  });

  it('requestId 生成 UUID v4 格式且每次不同', () => {
    const a = requestId();
    const b = requestId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(b).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
  });
});
