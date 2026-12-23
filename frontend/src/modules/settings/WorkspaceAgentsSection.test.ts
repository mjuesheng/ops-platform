/**
 * 工作区 Agent 区块：说明文案改用 naive-ui NAlert 组件呈现的渲染测试。
 */
import { describe, expect, it, vi } from 'vitest';
import { reactive, ref } from 'vue';
import { mount } from '@vue/test-utils';
import WorkspaceAgentsSection from './WorkspaceAgentsSection.vue';
import type { WorkspaceAgentsState } from './useWorkspaceAgents';

function makeState(): WorkspaceAgentsState {
  return {
    newEnvRows: ref([]),
    creating: ref(false),
    createStatus: ref(''),
    loadFailed: ref(false),
    agents: ref([]),
    newForm: reactive({ name: '', workPath: '', skills: '' }),
    autoDialog: reactive({
      open: false,
      loading: false,
      loadError: '',
      enabled: false,
      enableLocked: false,
      interval: 1,
      min: 1,
      max: 24,
      scopeText: '',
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
      saving: false,
    }),
    createAgent: vi.fn(),
    closeAutoUpdate: vi.fn(),
    formatDate: vi.fn((v: string) => v),
  } as unknown as WorkspaceAgentsState;
}

describe('工作区 Agent 区块说明', () => {
  it('区块说明 / 新建说明 / 环境变量声明说明均以 NAlert 呈现', () => {
    const wrapper = mount(WorkspaceAgentsSection, {
      props: { state: makeState(), openGitlabTab: vi.fn() },
    });
    const sectionDesc = wrapper.find('.wa-section-desc');
    expect(sectionDesc.exists()).toBe(true);
    expect(sectionDesc.classes()).toContain('n-alert');
    expect(sectionDesc.text()).toContain('新建一个工作区 = 新建一个 agent');
    const newNote = wrapper.find('.wa-new-note');
    expect(newNote.exists()).toBe(true);
    expect(newNote.classes()).toContain('n-alert');
    expect(newNote.text()).toContain('只有创建人可以修改和删除');
    const envHint = wrapper.find('.wa-new-env-hint');
    expect(envHint.exists()).toBe(true);
    expect(envHint.classes()).toContain('n-alert');
    expect(envHint.text()).toContain('系统环境变量');
    expect(envHint.text()).toContain('/etc/profile.d');
    wrapper.unmount();
  });
});
