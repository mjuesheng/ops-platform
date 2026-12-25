import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getSettingsAiConfig: vi.fn(),
  saveSettingsAiConfig: vi.fn(),
  testAiChat: vi.fn(),
}));
vi.mock('../../api/settings', () => api);

const fb = vi.hoisted(() => ({
  notify: vi.fn(),
  confirm: vi.fn(async () => true),
  alert: vi.fn(async () => undefined),
  prompt: vi.fn(async () => null),
}));
vi.mock('./useSettingsFeedback', () => ({ useSettingsFeedback: () => fb }));

import { useAiConfig } from './useAiConfig';

const win = window as unknown as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  win.getOpenClawConfig = () => ({ baseUrl: 'http://127.0.0.1:18789', hookToken: 'tok' });
  win.getOpenClawQuickActions = () => [];
  win.saveOpenClawConfig = vi.fn();
  win.saveOpenClawQuickActions = vi.fn();
});

afterEach(() => {
  delete win.getOpenClawConfig;
  delete win.getOpenClawQuickActions;
  delete win.saveOpenClawConfig;
  delete win.saveOpenClawQuickActions;
});

describe('useAiConfig · temperature 边界值', () => {
  it('加载到 temperature=0 时保留 0，不回落默认 0.7', async () => {
    api.getSettingsAiConfig.mockResolvedValue({
      config: {
        openclaw: { default_agent: 'personal' },
        settings: { temperature: 0, max_tokens: 0, stream: false },
        quick_actions: [],
      },
    });
    const state = useAiConfig();
    await state.load();
    expect(state.temperature.value).toBe(0);
    expect(state.maxTokens.value).toBe(2000);
    expect(state.stream.value).toBe(false);
  });

  it('未配置 temperature 时使用默认 0.7', async () => {
    api.getSettingsAiConfig.mockResolvedValue({ config: { settings: {}, quick_actions: [] } });
    const state = useAiConfig();
    await state.load();
    expect(state.temperature.value).toBe(0.7);
  });

  it('保存 temperature=0 时提交 0 而不是 0.7', async () => {
    api.getSettingsAiConfig.mockResolvedValue({
      config: { openclaw: { default_agent: 'personal' }, settings: { temperature: 0 }, quick_actions: [] },
    });
    api.saveSettingsAiConfig.mockResolvedValue({ success: true });
    const state = useAiConfig();
    await state.load();
    state.temperature.value = 0;
    await state.save();
    expect(api.saveSettingsAiConfig).toHaveBeenCalledTimes(1);
    expect(api.saveSettingsAiConfig.mock.calls[0][0].settings.temperature).toBe(0);
    expect(state.temperature.value).toBe(0);
  });
});
