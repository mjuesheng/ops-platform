import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getScheduleConfig: vi.fn(),
  saveScheduleConfig: vi.fn(),
  getCrhProductTree: vi.fn(),
}));
vi.mock('../../api/settings', () => api);

const fb = vi.hoisted(() => ({
  notify: vi.fn(),
  confirm: vi.fn(async () => true),
  alert: vi.fn(async () => undefined),
  prompt: vi.fn(async () => null),
}));
vi.mock('./useSettingsFeedback', () => ({ useSettingsFeedback: () => fb }));

import { DEFAULT_SYNC_RULES } from './settingsModel';
import { normalizeIntervalValue, normalizeLeakDays, useScheduleSettings } from './useScheduleSettings';

beforeEach(() => {
  vi.clearAllMocks();
  api.getScheduleConfig.mockResolvedValue({ data: {} });
  api.saveScheduleConfig.mockResolvedValue({ success: true });
  api.getCrhProductTree.mockResolvedValue({ code: 0, data: [{ name: 'HCI', versions: ['V1'] }] });
});

describe('useScheduleSettings · 同步规则与保存校验', () => {
  it('已存同步规则为空数组时保持为空，不回填默认规则', async () => {
    api.getScheduleConfig.mockResolvedValue({
      data: { pipeline_sync: { enabled: true, cron: '0 2 * * *', sync_rules: [] } },
    });
    const state = useScheduleSettings();
    await state.load();
    expect(state.rules.value).toEqual([]);
  });

  it('缺少 sync_rules 字段时回填默认规则', async () => {
    const state = useScheduleSettings();
    await state.load();
    expect(state.rules.value.map((r) => r.version)).toEqual(DEFAULT_SYNC_RULES.map((r) => r.version));
  });

  it('新增规则未选版本时拦截保存并提示', async () => {
    const state = useScheduleSettings();
    await state.load();
    await state.addRule();
    expect(state.rules.value.at(-1)?.version).toBe('');
    await state.save();
    expect(fb.notify).toHaveBeenCalledWith('请为新增的同步规则选择版本，或删除该行', 'warning');
    expect(api.saveScheduleConfig).not.toHaveBeenCalled();
    expect(state.saving.value).toBe(false);

    const row = state.rules.value.at(-1)!;
    row.version = 'V1';
    row.pathsText = 'a, b';
    await state.save();
    expect(api.saveScheduleConfig).toHaveBeenCalledTimes(1);
    const cfg = (api.saveScheduleConfig.mock.calls as unknown[][])[0][0] as Record<string, { sync_rules?: unknown[] }>;
    expect(cfg.pipeline_sync.sync_rules).toContainEqual({ product: 'HCI', version: 'V1', paths: ['a', 'b'] });
  });

  it('未加载完成时保存直接返回', async () => {
    const state = useScheduleSettings();
    await state.save();
    expect(api.saveScheduleConfig).not.toHaveBeenCalled();
  });

  it('间隔与泄漏天数归一化到合法范围', () => {
    expect(normalizeIntervalValue('minutes', 99)).toBe(59);
    expect(normalizeIntervalValue('minutes', 1)).toBe(2);
    expect(normalizeIntervalValue('hours', 30)).toBe(23);
    expect(normalizeIntervalValue('hours', 0)).toBe(1);
    expect(normalizeIntervalValue('minutes', 'abc')).toBe(6);
    expect(normalizeLeakDays(0)).toBe(1);
    expect(normalizeLeakDays(200)).toBe(90);
    expect(normalizeLeakDays('abc')).toBe(7);
  });

  it('加载时归一化间隔与泄漏天数，保存时也按归一化值提交', async () => {
    api.getScheduleConfig.mockResolvedValue({
      data: {
        pipeline_sync: { enabled: true, cron: '*/99 * * * *' },
        resource_leak: { enabled: true, cron: '0 2 * * *', days: 500 },
      },
    });
    const state = useScheduleSettings();
    await state.load();
    const syncForm = state.forms.value.find((f) => f.name === 'pipeline_sync')!;
    expect(syncForm.type).toBe('interval');
    expect(syncForm.intervalValue).toBe(59);
    expect(state.cronOf(syncForm)).toBe('*/59 * * * *');
    const leakForm = state.forms.value.find((f) => f.name === 'resource_leak')!;
    expect(leakForm.days).toBe(90);
    leakForm.days = 500;
    syncForm.intervalValue = 0;
    await state.save();
    expect(api.saveScheduleConfig).toHaveBeenCalledTimes(1);
    const cfg = (api.saveScheduleConfig.mock.calls as unknown[][])[0][0] as Record<string, { cron?: string; days?: number }>;
    expect(cfg.resource_leak.days).toBe(90);
    expect(cfg.pipeline_sync.cron).toBe('*/2 * * * *');
  });
});

describe('useScheduleSettings · 加载错误态', () => {
  it('加载失败记录 loadError 并提示，重试成功后清空', async () => {
    api.getScheduleConfig.mockRejectedValueOnce(new Error('网络错误'));
    const state = useScheduleSettings();
    await state.load();
    expect(state.loadError.value).toBe('网络错误');
    expect(state.loading.value).toBe(false);
    expect(fb.notify).toHaveBeenCalledWith('加载定时配置失败: 网络错误', 'error');

    api.getScheduleConfig.mockResolvedValueOnce({ data: { pipeline_sync: { enabled: true, cron: '0 2 * * *' } } });
    await state.load();
    expect(state.loadError.value).toBe('');
    expect(state.loaded.value).toBe(true);
  });
});
