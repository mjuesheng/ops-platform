import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { reactive } from 'vue';
import WorkspaceDebugPanel from './WorkspaceDebugPanel.vue';
import type { WorkspaceAgentsState } from './useWorkspaceAgents';

describe('WorkspaceDebugPanel 检查请求保护', () => {
  it('busy 时按钮禁用且点击/回车不重复调用 debugCheck', async () => {
    const dbg = reactive({
      open: true,
      checked: true,
      busy: true,
      branch: 'dev',
      listMessage: '',
      listTone: '',
      candidates: [],
      step: '',
      stepTone: '',
      state: '',
      stateTone: '',
    });
    const debugCheck = vi.fn();
    const state = {
      debugOf: () => dbg,
      debugCheck,
      debugToggle: vi.fn(),
      debugNeedsAutoOff: vi.fn(),
      debugInstall: vi.fn(),
      debugRestore: vi.fn(),
      debugRefresh: vi.fn(),
    };
    const wrapper = mount(WorkspaceDebugPanel, {
      props: { state: state as unknown as WorkspaceAgentsState, agentId: 1, autoOn: false },
    });
    const checkBtn = wrapper.findAll('button').find((b) => b.text().includes('检查分支'));
    expect(checkBtn).toBeTruthy();
    expect(checkBtn!.attributes('disabled')).toBeDefined();
    await checkBtn!.trigger('click');
    const input = wrapper.get('.wa-debug-branch input');
    await input.setValue('dev');
    await input.trigger('keyup.enter');
    expect(debugCheck).not.toHaveBeenCalled();

    dbg.busy = false;
    await wrapper.vm.$nextTick();
    expect(checkBtn!.attributes('disabled')).toBeUndefined();
    await checkBtn!.trigger('click');
    expect(debugCheck).toHaveBeenCalledWith(1);
  });
});
