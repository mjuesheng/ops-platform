import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { nextTick, ref, shallowRef } from 'vue';

const api = vi.hoisted(() => ({
  applyCscSetupModel: vi.fn(),
  checkCsc: vi.fn(),
  getCscSetup: vi.fn(),
  saveCscConfig: vi.fn(),
  startCscSetup: vi.fn(),
  testCsc: vi.fn(),
}));
vi.mock('../../api/settings', () => api);

const agentMock = vi.hoisted(() => ({
  load: vi.fn(async () => undefined),
  dispose: vi.fn(),
}));

vi.mock('./useWorkspaceAgents', () => ({
  useWorkspaceAgents: () => agentMock,
}));

vi.mock('./WorkspaceAgentsSection.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'WorkspaceAgentsSection',
      setup() {
        return () => h('div', { class: 'agents-stub' });
      },
    }),
  };
});

import CscPanel from './CscPanel.vue';
import type { SettingsAiConfig } from '../../api/settings';
import type { useAiConfig } from './useAiConfig';

type AiConfigState = ReturnType<typeof useAiConfig>;

let wrapper: VueWrapper | null = null;

function makeAi(onGlobalChange: ReturnType<typeof vi.fn>) {
  const quickActions = ref([{ key: 'qa-0', icon: '🚀', label: '快捷', prompt: 'p', isGlobal: false }]);
  const aiConfigData = shallowRef<SettingsAiConfig | null>(null);
  const ai = {
    aiConfigData,
    quickActions,
    onGlobalChange,
    addQuickAction: vi.fn(),
    removeQuickAction: vi.fn(),
  } as unknown as AiConfigState;
  return { ai, quickActions, aiConfigData };
}

function mountPanel(ai: AiConfigState): VueWrapper {
  wrapper = mount(CscPanel, { props: { ai, openGitlabTab: vi.fn() }, attachTo: document.body });
  return wrapper;
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
});

describe('CscPanel CSC 执行机子页', () => {
  it('配置首次载入时回填 IP/密码/目录输入框', async () => {
    const { ai, aiConfigData } = makeAi(vi.fn(async () => undefined));
    const w = mountPanel(ai);
    await flushPromises();
    aiConfigData.value = {
      csc: { cloud_ip: '10.0.0.1', cloud_password: 'secret', plugin_dir: '/opt/helper' },
    } as unknown as SettingsAiConfig;
    await nextTick();
    await flushPromises();
    expect((w.get('#csc-cloud-ip').element as HTMLInputElement).value).toBe('10.0.0.1');
    expect((w.get('#csc-cloud-password').element as HTMLInputElement).value).toBe('secret');
  });

  it('页面缓存中挂载时不加载工作区 Agent，收到 settings-activate 后才加载', async () => {
    const cache = document.createElement('div');
    cache.id = 'page-cache';
    const page = document.createElement('div');
    page.id = 'page-settings';
    cache.appendChild(page);
    document.body.appendChild(cache);
    const { ai } = makeAi(vi.fn(async () => undefined));
    wrapper = mount(CscPanel, {
      props: { ai, openGitlabTab: vi.fn() },
      attachTo: page,
    });
    await flushPromises();
    expect(agentMock.load).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('settings-activate'));
    await flushPromises();
    expect(agentMock.load).toHaveBeenCalledTimes(1);
  });

  it('用户编辑 CSC 表单后，配置刷新不覆盖未保存输入', async () => {
    const { ai, aiConfigData } = makeAi(vi.fn(async () => undefined));
    const w = mountPanel(ai);
    await flushPromises();
    aiConfigData.value = { csc: { cloud_ip: '10.0.0.1' } } as unknown as SettingsAiConfig;
    await nextTick();
    await flushPromises();
    const input = w.get('#csc-cloud-ip');
    await input.setValue('10.0.0.9');
    await nextTick();
    aiConfigData.value = { csc: { cloud_ip: '10.0.0.2' } } as unknown as SettingsAiConfig;
    await nextTick();
    await flushPromises();
    expect((w.get('#csc-cloud-ip').element as HTMLInputElement).value).toBe('10.0.0.9');
  });

  it('快捷操作取消全局确认时复选框回滚为未选中', async () => {
    const onGlobalChange = vi.fn(async () => undefined);
    const { ai } = makeAi(onGlobalChange);
    const w = mountPanel(ai);
    await flushPromises();
    const input = w.get('#qa-global-0');
    (input.element as HTMLInputElement).checked = true;
    await input.trigger('change');
    await flushPromises();
    expect(onGlobalChange).toHaveBeenCalledTimes(1);
    expect(ai.quickActions.value[0].isGlobal).toBe(false);
    expect((w.get('#qa-global-0').element as HTMLInputElement).checked).toBe(false);
  });

  it('全局确认抛异常时复选框同样回滚且不产生未处理异常', async () => {
    const onGlobalChange = vi.fn(async () => {
      throw new Error('弹窗异常');
    });
    const { ai } = makeAi(onGlobalChange);
    const w = mountPanel(ai);
    await flushPromises();
    const input = w.get('#qa-global-0');
    (input.element as HTMLInputElement).checked = true;
    await input.trigger('change');
    await flushPromises();
    expect(ai.quickActions.value[0].isGlobal).toBe(false);
    expect((w.get('#qa-global-0').element as HTMLInputElement).checked).toBe(false);
  });

  it('快捷操作确认全局后复选框保持选中并更新状态', async () => {
    const onGlobalChange = vi.fn(async (row: { isGlobal: boolean }, next: boolean) => {
      row.isGlobal = next;
    });
    const { ai } = makeAi(onGlobalChange);
    const w = mountPanel(ai);
    await flushPromises();
    const input = w.get('#qa-global-0');
    (input.element as HTMLInputElement).checked = true;
    await input.trigger('change');
    await flushPromises();
    expect(ai.quickActions.value[0].isGlobal).toBe(true);
    expect((w.get('#qa-global-0').element as HTMLInputElement).checked).toBe(true);
  });
});
