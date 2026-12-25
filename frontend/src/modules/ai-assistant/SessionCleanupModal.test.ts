/**
 * 会话清理设置弹窗：残留检查/清理状态读取的竞态防护，
 * 弹窗重开或重新检查后，旧请求的响应必须丢弃。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';

const api = vi.hoisted(() => ({
  getCleanupStatus: vi.fn(),
  getResidualSessions: vi.fn(),
  cleanResidualSessions: vi.fn(),
  saveWorkspaceRetention: vi.fn(),
}));
vi.mock('../../api/aiAssistant', () => api);

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NModal: defineComponent({
      name: 'NModal',
      props: { show: Boolean },
      setup(_, { slots }) {
        return () => h('div', { class: 'n-modal-stub' }, [
          slots.header?.(),
          slots.default?.(),
          slots.footer?.(),
        ]);
      },
    }),
    NButton: defineComponent({
      name: 'NButton',
      props: { disabled: Boolean, type: { type: String, default: '' }, size: { type: String, default: '' } },
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () => h('button', {
          disabled: props.disabled,
          onClick: () => emit('click'),
        }, slots.default?.());
      },
    }),
    NDataTable: defineComponent({
      name: 'NDataTable',
      props: { data: { type: Array, default: () => [] }, columns: { type: Array, default: () => [] } },
      setup(props) {
        return () => h('div', { class: 'n-data-table-stub' }, String((props.data as unknown[]).length));
      },
    }),
  };
});

import SessionCleanupModal from './SessionCleanupModal.vue';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const workspaces = [{
  workspace_agent_id: 6,
  employee_name: '张三',
  name: 'dfx_env_ops',
  workspace_path: '/w/dfx',
  cloud_ip: '198.51.100.7',
  session_retention_days: 7,
}] as never;

let wrapper: VueWrapper | null = null;

function mountModal(): VueWrapper {
  wrapper = mount(SessionCleanupModal, { props: { show: true, workspaces } });
  return wrapper;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getCleanupStatus.mockResolvedValue({ data: { enabled: true, interval_ms: 60000 } });
  api.getResidualSessions.mockResolvedValue({ data: { residual: [], errors: [] } });
  api.cleanResidualSessions.mockResolvedValue({ data: { released: [], errors: [] } });
  api.saveWorkspaceRetention.mockResolvedValue({ success: true });
});

describe('会话清理设置弹窗', () => {
  it('重新打开后旧检查响应晚到不覆盖新结果，checking 以最新检查为准', async () => {
    const first = deferred<{ data: { residual: Record<string, unknown>[]; errors: unknown[] } }>();
    const second = deferred<{ data: { residual: Record<string, unknown>[]; errors: unknown[] } }>();
    api.getResidualSessions
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const w = mountModal();
    await flushPromises();
    await w.get('#aichat-residual-check').trigger('click');
    expect(w.get('#aichat-residual-check').text()).toContain('检查中…');

    await w.setProps({ show: false });
    await w.setProps({ show: true, workspaces });
    await w.get('#aichat-residual-check').trigger('click');
    second.resolve({
      data: {
        residual: [{ session_id: 's2', title: '新残留会话', cloud_ip: '10.0.0.2', workspace_name: 'ws2', created_at: 2 }],
        errors: [],
      },
    });
    await flushPromises();
    expect(w.text()).toContain('新残留会话');
    expect(w.get('#aichat-residual-check').text()).toBe('检查');

    first.resolve({
      data: {
        residual: [{ session_id: 's1', title: '旧残留会话', cloud_ip: '10.0.0.1', workspace_name: 'ws1', created_at: 1 }],
        errors: [],
      },
    });
    await flushPromises();
    expect(w.text()).toContain('新残留会话');
    expect(w.text()).not.toContain('旧残留会话');
    expect(w.get('#aichat-residual-check').text()).toBe('检查');
    expect(w.get('#aichat-residual-check').attributes('disabled')).toBeUndefined();
    w.unmount();
    wrapper = null;
  });

  it('重新打开后旧检查失败响应不覆盖新的检查状态', async () => {
    const first = deferred<{ data: { residual: Record<string, unknown>[]; errors: unknown[] } }>();
    api.getResidualSessions
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce({ data: { residual: [], errors: [] } });
    const w = mountModal();
    await flushPromises();
    await w.get('#aichat-residual-check').trigger('click');
    await w.setProps({ show: false });
    await w.setProps({ show: true, workspaces });
    await w.get('#aichat-residual-check').trigger('click');
    await flushPromises();
    expect(w.get('#aichat-residual-empty').text()).toBe('未发现残留会话');
    first.reject(new Error('旧请求失败'));
    await flushPromises();
    expect(w.get('#aichat-residual-empty').text()).toBe('未发现残留会话');
    expect(w.text()).not.toContain('旧请求失败');
    w.unmount();
    wrapper = null;
  });

  it('重新打开后旧平台配置响应晚到不覆盖新状态', async () => {
    const oldStatus = deferred<{ data: Record<string, unknown> }>();
    api.getCleanupStatus
      .mockImplementationOnce(() => oldStatus.promise)
      .mockResolvedValueOnce({ data: { enabled: false } });
    const w = mountModal();
    await flushPromises();
    await w.setProps({ show: false });
    await w.setProps({ show: true, workspaces });
    await flushPromises();
    expect(w.get('#aichat-cleanup-status').text()).toContain('自动清理已关闭');
    oldStatus.resolve({ data: { enabled: true, interval_ms: 60000 } });
    await flushPromises();
    expect(w.get('#aichat-cleanup-status').text()).toContain('自动清理已关闭');
    expect(w.get('#aichat-cleanup-status').text()).not.toContain('自动清理已开启');
    w.unmount();
    wrapper = null;
  });

  it('检查失败显示错误文案并恢复按钮，可再次检查成功', async () => {
    api.getResidualSessions
      .mockRejectedValueOnce(new Error('执行机不可达'))
      .mockResolvedValueOnce({ data: { residual: [], errors: [] } });
    const w = mountModal();
    await flushPromises();
    await w.get('#aichat-residual-check').trigger('click');
    await flushPromises();
    expect(w.get('#aichat-residual-empty').text()).toBe('执行机不可达');
    expect((w.get('#aichat-residual-check').element as HTMLButtonElement).disabled).toBe(false);

    await w.get('#aichat-residual-check').trigger('click');
    await flushPromises();
    expect(w.get('#aichat-residual-empty').text()).toBe('未发现残留会话');
    expect((w.get('#aichat-residual-check').element as HTMLButtonElement).disabled).toBe(false);
    w.unmount();
    wrapper = null;
  });

  it('批量保存部分失败时把已成功项通过 saved 回传父组件', async () => {
    const toast = vi.fn();
    (window as unknown as { showToast?: typeof toast }).showToast = toast;
    const twoWorkspaces = [
      { workspace_agent_id: 6, employee_name: '张三', name: 'w1', workspace_path: '/w1', cloud_ip: '10.0.0.1', session_retention_days: 7 },
      { workspace_agent_id: 7, employee_name: '张三', name: 'w2', workspace_path: '/w2', cloud_ip: '10.0.0.2', session_retention_days: 14 },
    ] as never;
    api.saveWorkspaceRetention.mockImplementation((id: string) => (
      id === '6' ? Promise.resolve({ success: true }) : Promise.reject(new Error('保存失败'))
    ));
    const w = mount(SessionCleanupModal, { props: { show: true, workspaces: twoWorkspaces } });
    await flushPromises();
    const saveButton = w.findAll('button').find((b) => b.text() === '保存')!;
    await saveButton.trigger('click');
    await flushPromises();
    expect(w.emitted('saved')).toEqual([[{ 6: 7 }]]);
    expect(w.emitted('update:show')).toBeUndefined();
    expect(toast).toHaveBeenCalledWith('1 项已保存，1 项保存失败：保存失败', 'error');
    delete (window as unknown as { showToast?: unknown }).showToast;
    w.unmount();
    wrapper = null;
  });
});
