import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { reactive } from 'vue';

vi.mock('naive-ui', async () => {
  const { defineComponent: dc, h: vh } = await import('vue');
  return {
    NModal: dc({
      name: 'NModal',
      props: { show: Boolean },
      setup(_, { slots }) {
        return () => vh('div', { class: 'mock-modal' }, slots.default?.());
      },
    }),
    NAlert: dc({
      name: 'NAlert',
      setup(_, { slots }) {
        return () => vh('div', { class: 'mock-alert' }, slots.default?.());
      },
    }),
    NButton: dc({
      name: 'NButton',
      props: { disabled: Boolean },
      setup(props, { slots, attrs }) {
        return () => vh('button', { ...attrs, disabled: props.disabled }, slots.default?.());
      },
    }),
  };
});

import WorkspaceAutoUpdateDialog from './WorkspaceAutoUpdateDialog.vue';
import type { WorkspaceAgentsState } from './useWorkspaceAgents';

describe('WorkspaceAutoUpdateDialog 保存中锁定输入', () => {
  it('saving 时 enabled/interval 与保存按钮禁用', async () => {
    const dlg = reactive({
      open: true,
      loading: false,
      loadError: '',
      enabled: true,
      enableLocked: false,
      interval: '6',
      min: 1,
      max: 24,
      scopeText: '全部能力',
      resolvedCount: 0,
      resolvedText: '',
      debugActive: false,
      debugChecked: true,
      debugError: '',
      branchText: '',
      lastAt: '',
      lastStatusText: '',
      lastStatusTone: '',
      lastError: '',
      saving: true,
    });
    const state = {
      autoDialog: dlg,
      closeAutoUpdate: vi.fn(),
      saveAutoUpdateDialog: vi.fn(),
      formatDate: (v: string) => v,
    };
    const wrapper = mount(WorkspaceAutoUpdateDialog, {
      props: { state: state as unknown as WorkspaceAgentsState },
    });
    expect((wrapper.get('#wa-auto-enabled').element as HTMLInputElement).disabled).toBe(true);
    expect((wrapper.get('#wa-auto-interval').element as HTMLInputElement).disabled).toBe(true);
    expect(wrapper.get('#wa-auto-save').attributes('disabled')).toBeDefined();

    dlg.saving = false;
    await wrapper.vm.$nextTick();
    expect((wrapper.get('#wa-auto-enabled').element as HTMLInputElement).disabled).toBe(false);
    expect((wrapper.get('#wa-auto-interval').element as HTMLInputElement).disabled).toBe(false);
    expect(wrapper.get('#wa-auto-save').attributes('disabled')).toBeUndefined();
  });
});
