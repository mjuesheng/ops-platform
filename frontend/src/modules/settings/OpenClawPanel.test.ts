/**
 * AI 配置 → OpenClaw 子页：说明文案改用 naive-ui NAlert 组件呈现的渲染测试。
 */
import { describe, expect, it, vi } from 'vitest';
import { computed, ref } from 'vue';
import { mount } from '@vue/test-utils';
import OpenClawPanel from './OpenClawPanel.vue';
import type { useAiConfig } from './useAiConfig';

type AiConfigState = ReturnType<typeof useAiConfig>;

function makeState(configured: boolean): AiConfigState {
  return {
    baseUrl: ref(''),
    hookToken: ref(''),
    showToken: ref(false),
    defaultAgent: ref('personal'),
    temperature: ref(0.7),
    maxTokens: ref(4096),
    stream: ref(true),
    isConfigured: computed(() => configured),
    connectionStatus: computed(() => ({ text: '', tone: '' })),
    agentOptions: ref([{ label: 'personal', value: 'personal' }]),
    saving: ref(false),
    load: vi.fn(),
    testConnection: vi.fn(),
    save: vi.fn(),
  } as unknown as AiConfigState;
}

describe('OpenClaw 配置说明', () => {
  it('未配置时用 NAlert 呈现警告与配置说明', () => {
    const wrapper = mount(OpenClawPanel, { props: { ai: makeState(false) } });
    const warning = wrapper.find('.oc-warning');
    expect(warning.exists()).toBe(true);
    expect(warning.classes()).toContain('n-alert');
    expect(warning.text()).toContain('请填写服务地址和认证 Token 并保存');
    const help = wrapper.find('.oc-help');
    expect(help.exists()).toBe(true);
    expect(help.classes()).toContain('n-alert');
    expect(help.text()).toContain('配置说明');
    wrapper.unmount();
  });

  it('配置说明包含服务地址 / 连接超时 / Token / 温度要点', () => {
    const wrapper = mount(OpenClawPanel, { props: { ai: makeState(true) } });
    expect(wrapper.find('.oc-warning').exists()).toBe(false);
    const help = wrapper.find('.oc-help');
    expect(help.exists()).toBe(true);
    expect(help.text()).toContain('http://127.0.0.1:18789');
    expect(help.text()).toContain('gateway.bind');
    expect(help.text()).toContain('hook_token');
    expect(help.text()).toContain('默认 0.7');
    expect(wrapper.find('#ai-base-url').exists()).toBe(true);
    expect(wrapper.find('#ai-hook-token').exists()).toBe(true);
    expect(wrapper.find('#ai-max-tokens').exists()).toBe(true);
    wrapper.unmount();
  });
});
