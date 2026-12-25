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
const fb = vi.hoisted(() => ({
  notify: vi.fn(),
  confirm: vi.fn(async () => true),
  alert: vi.fn(async () => undefined),
  prompt: vi.fn(async () => null),
}));
vi.mock('./useSettingsFeedback', () => ({
  useSettingsFeedback: () => fb,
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


describe('useCscExecutor · 轮询与模型应用竞态', () => {
  it('轮询请求未返回时 cancelSetup：旧轮询结果不写回会话也不提示安装完成', async () => {
    vi.useFakeTimers();
    api.startCscSetup.mockResolvedValue({ ok: true, session: { id: 9, current_model: 'm1' } });
    let resolvePoll: (value: unknown) => void = () => {};
    api.getCscSetup.mockImplementation(() => new Promise<unknown>((resolve) => { resolvePoll = resolve; }));
    const state = useCscExecutor(ref<SettingsAiConfig | null>(null), vi.fn(async () => {}));
    state.cloudIp.value = '10.0.0.1';
    state.cloudPassword.value = 'pwd';
    await state.startSetupInstall();
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.getCscSetup).toHaveBeenCalledWith('9');
    state.cancelSetup();
    resolvePoll({ ok: true, session: { id: 9, done: true, current_model: 'm1' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(state.setup.value.session).toBeNull();
    expect(fb.notify).not.toHaveBeenCalledWith('安装完成', 'success');
  });

  it('上一轮轮询未返回时不重复发起请求', async () => {
    vi.useFakeTimers();
    api.startCscSetup.mockResolvedValue({ ok: true, session: { id: 9, current_model: 'm1' } });
    let resolvePoll: (value: unknown) => void = () => {};
    api.getCscSetup.mockImplementation(() => new Promise<unknown>((resolve) => { resolvePoll = resolve; }));
    const state = useCscExecutor(ref<SettingsAiConfig | null>(null), vi.fn(async () => {}));
    state.cloudIp.value = '10.0.0.1';
    state.cloudPassword.value = 'pwd';
    await state.startSetupInstall();
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.getCscSetup).toHaveBeenCalledTimes(1);
    resolvePoll({ ok: true, session: { id: 9, current_model: 'm1', steps: [] } });
    await vi.advanceTimersByTimeAsync(0);
    state.dispose();
  });

  it('applyModel 返回前会话被取消：旧结果不写回也不提示成功', async () => {
    vi.useFakeTimers();
    api.startCscSetup.mockResolvedValue({ ok: true, session: { id: 9, current_model: 'm1' } });
    let resolveApply: (value: unknown) => void = () => {};
    api.applyCscSetupModel.mockImplementation(() => new Promise<unknown>((resolve) => { resolveApply = resolve; }));
    const state = useCscExecutor(ref<SettingsAiConfig | null>(null), vi.fn(async () => {}));
    state.cloudIp.value = '10.0.0.1';
    state.cloudPassword.value = 'pwd';
    await state.startSetupInstall();
    state.setup.value.model = 'm2';
    const pending = state.applyModel();
    expect(state.applyingModel.value).toBe(true);
    state.cancelSetup();
    resolveApply({ ok: true, session: { id: 9, current_model: 'm3', steps: [{ id: 'model_switch', state: 'ok', detail: '模型已设置' }] } });
    await pending;
    expect(state.setup.value.session).toBeNull();
    expect(fb.notify).not.toHaveBeenCalledWith('模型已设置', 'success');
    expect(state.applyingModel.value).toBe(false);
  });
});
