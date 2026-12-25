import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import type { SettingsAiConfig } from '../../api/settings';

const api = vi.hoisted(() => ({
  applyCscSetupModel: vi.fn(),
  checkCsc: vi.fn(),
  getCscSetup: vi.fn(),
  saveCscConfig: vi.fn(),
  startCscSetup: vi.fn(),
  testCsc: vi.fn(),
}));
vi.mock('../../api/settings', () => api);
vi.mock('./useSettingsFeedback', () => ({
  useSettingsFeedback: () => ({
    notify: vi.fn(),
    confirm: vi.fn(async () => true),
    alert: vi.fn(async () => undefined),
    prompt: vi.fn(async () => null),
  }),
}));

import { useCscExecutor } from './useCscExecutor';

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useCscExecutor · 析构后的安装流程', () => {
  it('启动安装请求返回前 dispose：不写回会话状态，也不留下轮询定时器', async () => {
    vi.useFakeTimers();
    let resolveStart: (value: {
      ok: boolean;
      session?: { id: number; current_model?: string };
    }) => void = () => {};
    api.startCscSetup.mockImplementation(
      () => new Promise<{ ok: boolean; session?: { id: number; current_model?: string } }>((resolve) => {
        resolveStart = resolve;
      }),
    );
    const state = useCscExecutor(ref<SettingsAiConfig | null>(null), vi.fn(async () => {}));
    state.cloudIp.value = '10.0.0.1';
    state.cloudPassword.value = 'pwd';
    const pending = state.startSetupInstall();
    expect(state.setup.value.phase).toBe('starting');
    state.dispose();
    resolveStart({ ok: true, session: { id: 9, current_model: 'm1' } });
    await pending;
    expect(state.setup.value.phase).toBe('starting');
    expect(state.setup.value.session).toBeNull();
    await vi.advanceTimersByTimeAsync(2500);
    expect(api.getCscSetup).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
