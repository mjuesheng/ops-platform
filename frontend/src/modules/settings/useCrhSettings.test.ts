import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getSystemSettings: vi.fn(),
  saveSystemSettings: vi.fn(),
  validateCrhToken: vi.fn(),
}));
vi.mock('../../api/settings', () => api);

const fb = vi.hoisted(() => ({
  notify: vi.fn(),
  confirm: vi.fn(async () => true),
  alert: vi.fn(async () => undefined),
  prompt: vi.fn(async () => null),
}));
vi.mock('./useSettingsFeedback', () => ({ useSettingsFeedback: () => fb }));

import { useCrhSettings } from './useCrhSettings';

const win = window as unknown as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  win.getCrhToken = () => '';
  win.getCrhAuth = () => '';
  api.getSystemSettings.mockResolvedValue({ data: {} });
});

describe('useCrhSettings 加载失败保护', () => {
  it('读取系统设置失败时提示错误且不把同步开关回退为关闭', async () => {
    api.getSystemSettings.mockResolvedValueOnce({ data: { sync_failure_to_crh: 'true' } });
    const state = useCrhSettings();
    await state.load();
    expect(state.syncFailureToCrh.value).toBe(true);

    api.getSystemSettings.mockRejectedValueOnce(new Error('网络错误'));
    await state.load();
    expect(state.syncFailureToCrh.value).toBe(true);
    expect(fb.notify).toHaveBeenCalledWith('读取系统设置失败: 网络错误', 'error');
  });
});
