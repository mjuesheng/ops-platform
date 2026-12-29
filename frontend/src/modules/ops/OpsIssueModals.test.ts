import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import type { LeakIssuePayload } from '../../api/monitor';
import OpsIssueModals from './OpsIssueModals.vue';

/**
 * 运维 Issue 双弹窗单测：开窗填充与容错、提交校验与确认消息、确认发送各 agent 分支、
 * 跳转 AI 队列、静默发送 SSE 写历史、密码显示切换。
 * naive-ui 组件以轻量 stub 代替，接口与存储依赖整体 mock。
 */

const opsMocks = vi.hoisted(() => ({
  getUpgradeAuthInfoRaw: vi.fn(),
  getGitlabConfigRaw: vi.fn(),
  getIssueEnvVersionRaw: vi.fn(),
}));
const credentialMocks = vi.hoisted(() => ({ resolveCredentialFromServer: vi.fn() }));
const chatMocks = vi.hoisted(() => ({ postAiChatStream: vi.fn() }));
const aiMocks = vi.hoisted(() => ({
  aiProductStorageKey: vi.fn((key: string) => key),
  getCSCConfig: vi.fn(),
  getOpenClawConfig: vi.fn(),
}));

vi.mock('../../api/ops', () => ({
  getUpgradeAuthInfoRaw: opsMocks.getUpgradeAuthInfoRaw,
  getGitlabConfigRaw: opsMocks.getGitlabConfigRaw,
  getIssueEnvVersionRaw: opsMocks.getIssueEnvVersionRaw,
}));
vi.mock('../../api/credentials', () => ({
  resolveCredentialFromServer: credentialMocks.resolveCredentialFromServer,
}));
vi.mock('../../api/aiAssistant', () => ({
  postAiChatStream: chatMocks.postAiChatStream,
}));
vi.mock('../ai-assistant/aiAssistantModel', () => ({
  aiProductStorageKey: aiMocks.aiProductStorageKey,
  getCSCConfig: aiMocks.getCSCConfig,
  getOpenClawConfig: aiMocks.getOpenClawConfig,
}));

vi.mock('naive-ui', () => ({
  NButton: defineComponent({
    name: 'NButton',
    props: {
      disabled: { type: Boolean, default: false },
      type: { type: String, default: 'default' },
      size: { type: String, default: 'medium' },
    },
    emits: ['click'],
    setup(props, { slots, emit, attrs }) {
      return () =>
        h(
          'button',
          {
            ...attrs,
            disabled: props.disabled,
            onClick: (event: MouseEvent) => {
              if (!props.disabled) emit('click', event);
            },
          },
          slots.default?.(),
        );
    },
  }),
  NInput: defineComponent({
    name: 'NInput',
    inheritAttrs: false,
    props: {
      value: { type: [String, Number], default: '' },
      type: { type: String, default: 'text' },
      placeholder: { type: String, default: '' },
      readonly: { type: Boolean, default: false },
      autosize: { type: [Boolean, Object], default: false },
      inputProps: {
        type: Object as () => Record<string, unknown>,
        default: () => ({}),
      },
    },
    emits: ['update:value'],
    setup(props, { attrs, slots, emit }) {
      return () => {
        const isTextarea = props.type === 'textarea';
        const control = h(isTextarea ? 'textarea' : 'input', {
          ...attrs,
          ...props.inputProps,
          ...(isTextarea ? {} : { type: props.type }),
          placeholder: props.placeholder,
          readOnly: props.readonly,
          value: String(props.value ?? ''),
          onInput: (event: Event) =>
            emit('update:value', (event.target as HTMLInputElement).value),
        });
        return slots.suffix
          ? h('div', { class: 'n-input-stub' }, [control, slots.suffix()])
          : control;
      };
    },
  }),
  NCheckbox: defineComponent({
    name: 'NCheckbox',
    inheritAttrs: false,
    props: { checked: { type: Boolean, default: false } },
    emits: ['update:checked'],
    setup(props, { slots, emit, attrs }) {
      return () =>
        h('label', [
          h('input', {
            ...attrs,
            type: 'checkbox',
            checked: props.checked,
            onChange: (event: Event) =>
              emit('update:checked', (event.target as HTMLInputElement).checked),
          }),
          slots.default?.(),
        ]);
    },
  }),
  NSelect: defineComponent({
    name: 'NSelect',
    props: {
      value: { default: '' },
      options: {
        type: Array as () => { label: string; value: string }[],
        default: () => [],
      },
    },
    emits: ['update:value'],
    setup(props, { emit, attrs }) {
      return () =>
        h(
          'select',
          {
            ...attrs,
            value: props.value,
            onChange: (event: Event) =>
              emit('update:value', (event.target as HTMLSelectElement).value),
          },
          props.options.map((option) =>
            h('option', { key: option.value, value: option.value }, option.label),
          ),
        );
    },
  }),
}));

type Exposed = { openLeakIssue: (payload: LeakIssuePayload) => Promise<void> };

const basePayload: LeakIssuePayload = {
  clusterIp: '10.0.0.1',
  nodeIp: '10.0.0.2',
  days: 3,
  process: 'model-router',
  type: 'memory',
  rValue: 1.2,
  analysis: '',
  grafanaUrl: 'http://grafana/d/x',
  product: 'hci',
  fromTs: '',
  toTs: '',
};

let showToast: ReturnType<typeof vi.fn>;
let switchPage: ReturnType<typeof vi.fn>;

function makeSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  let index = 0;
  const response = {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: () => {
          if (index < chunks.length) {
            const value = encoder.encode(chunks[index]);
            index += 1;
            return Promise.resolve({ done: false, value });
          }
          return Promise.resolve({ done: true, value: undefined });
        },
        cancel: () => Promise.resolve(),
      }),
    },
  };
  return response as unknown as Response;
}

function inputValue(wrapper: VueWrapper, selector: string): string {
  return (wrapper.find(selector).element as HTMLInputElement | HTMLTextAreaElement).value;
}

function isVisible(wrapper: VueWrapper, selector: string): boolean {
  return wrapper.find(selector).classes().includes('on');
}

async function openModal(
  wrapper: VueWrapper,
  payload: LeakIssuePayload = basePayload,
): Promise<void> {
  await (wrapper.vm as unknown as Exposed).openLeakIssue(payload);
  await flushPromises();
}

async function openAndSubmit(wrapper: VueWrapper, payload: LeakIssuePayload = basePayload): Promise<void> {
  await openModal(wrapper, payload);
  await wrapper.find('#tc-issue-submit-btn').trigger('click');
  await flushPromises();
}

function mountModals(): VueWrapper {
  return mount(OpsIssueModals);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  showToast = vi.fn();
  switchPage = vi.fn();
  window.showToast = showToast;
  window.switchPage = switchPage;

  opsMocks.getUpgradeAuthInfoRaw.mockResolvedValue({
    ok: true,
    status: 200,
    data: { code: 0, sshUser: 'root', sshPort: 22, password: 'P@ss', username: 'admin' },
  });
  opsMocks.getGitlabConfigRaw.mockResolvedValue({
    ok: true,
    status: 200,
    data: { base_url: 'http://code.sangfor.org', project: '00000/dfx-issues' },
  });
  opsMocks.getIssueEnvVersionRaw.mockResolvedValue({
    ok: true,
    status: 200,
    data: { code: 0, data: { hci_version: 'HCI 8.0', scp_version: 'SCP 6.0' } },
  });
  credentialMocks.resolveCredentialFromServer.mockResolvedValue('tok-1');
  aiMocks.aiProductStorageKey.mockImplementation((key: string) => key);
  aiMocks.getCSCConfig.mockReturnValue({ cloudIp: '1.1.1.1', password: 'pw', pluginPath: '/p' });
  aiMocks.getOpenClawConfig.mockReturnValue({ baseUrl: 'http://oc', hookToken: 'hook' });
  chatMocks.postAiChatStream.mockResolvedValue(
    makeSseResponse(['data: {"content":"ok"}\n', 'data: {"done":true}\n']),
  );
});

describe('OpsIssueModals 打开与填充', () => {
  it('未配置 GitLab 地址时提示 error 且不打开弹窗', async () => {
    opsMocks.getGitlabConfigRaw.mockResolvedValue({ ok: true, status: 200, data: {} });
    const wrapper = mountModals();
    await openModal(wrapper);
    expect(showToast).toHaveBeenCalledWith('请先在设置中配置 GitLab 地址', 'error');
    expect(isVisible(wrapper, '#testclaw-issue-modal')).toBe(false);
    expect((wrapper.find('#tc-issue-submit-btn').element as HTMLButtonElement).disabled).toBe(true);
    expect(aiMocks.aiProductStorageKey).not.toHaveBeenCalled();
  });

  it('认证信息与 GitLab 配置填充表单，rawText 与 raw-data 同步并启用提交', async () => {
    const wrapper = mountModals();
    await openModal(wrapper);
    expect(inputValue(wrapper, '#tc-issue-env-ip')).toBe('10.0.0.1');
    expect(inputValue(wrapper, '#tc-issue-frontend-user')).toBe('admin');
    expect(inputValue(wrapper, '#tc-issue-frontend-pass')).toBe('P@ss');
    expect(inputValue(wrapper, '#tc-issue-ssh-user')).toBe('root');
    expect(inputValue(wrapper, '#tc-issue-ssh-pass')).toBe('P@sssangfornetwork');
    expect(inputValue(wrapper, '#tc-issue-ssh-port')).toBe('22');
    expect(inputValue(wrapper, '#tc-issue-gitlab-url')).toBe('http://code.sangfor.org');
    expect(inputValue(wrapper, '#tc-issue-gitlab-project')).toBe('00000/dfx-issues');
    expect(inputValue(wrapper, '#tc-issue-gitlab-token')).toBe('tok-1');
    expect(inputValue(wrapper, '#tc-issue-gitlab-token')).not.toBe('');
    const desc = inputValue(wrapper, '#tc-issue-desc');
    expect(desc).toContain('## 1、是否阻塞');
    expect(desc).toContain('HCI 8.0');
    expect(desc).toContain('SCP 6.0');
    expect(desc).toContain('PASSWORD: P@sssangfornetwork');
    expect(inputValue(wrapper, '#tc-issue-raw-data')).toBe(desc);
    expect(isVisible(wrapper, '#testclaw-issue-modal')).toBe(true);
    expect((wrapper.find('#tc-issue-submit-btn').element as HTMLButtonElement).disabled).toBe(false);
    expect(wrapper.find('#tc-issue-submit-btn').text()).toBe('提交');
  });

  it('mq. 地址首轮无 token 时回落 http 地址再取，拿到 token 后不再请求', async () => {
    opsMocks.getGitlabConfigRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: { base_url: 'https://mq.code.sangfor.org', project: '00000/dfx-issues' },
    });
    credentialMocks.resolveCredentialFromServer
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('fallback-token');
    const wrapper = mountModals();
    await openModal(wrapper);
    expect(credentialMocks.resolveCredentialFromServer).toHaveBeenNthCalledWith(
      1,
      'https://mq.code.sangfor.org',
    );
    expect(credentialMocks.resolveCredentialFromServer).toHaveBeenNthCalledWith(
      2,
      'http://code.sangfor.org',
    );
    expect(inputValue(wrapper, '#tc-issue-gitlab-token')).toBe('fallback-token');
  });

  it('首轮拿到 token 时不发起回落请求', async () => {
    opsMocks.getGitlabConfigRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: { base_url: 'https://mq.code.sangfor.org', project: '00000/dfx-issues' },
    });
    credentialMocks.resolveCredentialFromServer.mockResolvedValue('direct-token');
    const wrapper = mountModals();
    await openModal(wrapper);
    expect(credentialMocks.resolveCredentialFromServer).toHaveBeenCalledTimes(1);
    expect(inputValue(wrapper, '#tc-issue-gitlab-token')).toBe('direct-token');
  });

  it('env-version 失败时回落降级文案，auth-info 失败时回落默认账号', async () => {
    opsMocks.getUpgradeAuthInfoRaw.mockRejectedValue(new Error('down'));
    opsMocks.getIssueEnvVersionRaw.mockRejectedValue(new Error('down'));
    const wrapper = mountModals();
    await openModal(wrapper);
    const desc = inputValue(wrapper, '#tc-issue-desc');
    expect(desc).toContain('无法连接环境获取版本信息');
    expect(desc).toContain('### 2.2、SCP版本信息\n不涉及');
    expect(inputValue(wrapper, '#tc-issue-frontend-user')).toBe('admin');
    expect(inputValue(wrapper, '#tc-issue-frontend-pass')).toBe('');
    expect(inputValue(wrapper, '#tc-issue-ssh-user')).toBe('root');
    expect(inputValue(wrapper, '#tc-issue-ssh-pass')).toBe('sangfornetwork');
    expect(desc).toContain('PASSWORD: -');
    expect(isVisible(wrapper, '#testclaw-issue-modal')).toBe(true);
  });

  it('密码输入框初始为 password，切换按钮可切换明文与 aria-label', async () => {
    const wrapper = mountModals();
    await openModal(wrapper);
    const tokenInput = wrapper.find('#tc-issue-gitlab-token');
    expect(tokenInput.attributes('type')).toBe('password');
    const eyes = wrapper.findAll('button.oi-eye');
    expect(eyes).toHaveLength(3);
    expect(eyes[0].attributes('aria-label')).toBe('显示或隐藏凭据');
    await eyes[0].trigger('click');
    expect(wrapper.find('#tc-issue-gitlab-token').attributes('type')).toBe('text');
    expect(wrapper.findAll('button.oi-eye')[0].attributes('aria-label')).toBe('隐藏凭据');
    await wrapper.findAll('button.oi-eye')[0].trigger('click');
    expect(wrapper.find('#tc-issue-gitlab-token').attributes('type')).toBe('password');
    expect(wrapper.findAll('button.oi-eye')[0].attributes('aria-label')).toBe('显示凭据');
  });
});

describe('OpsIssueModals 提交校验与确认消息', () => {
  it('环境 IP 为空时提示 error 且不打开确认弹窗', async () => {
    const wrapper = mountModals();
    await openAndSubmit(wrapper, { ...basePayload, clusterIp: '' });
    expect(showToast).toHaveBeenCalledWith('环境IP为空', 'error');
    expect(isVisible(wrapper, '#testclaw-issue-confirm-modal')).toBe(false);
  });

  it('Issue 项目地址为空时提示 error 且不打开确认弹窗', async () => {
    const wrapper = mountModals();
    await openModal(wrapper);
    await wrapper.find('#tc-issue-gitlab-project').setValue('');
    await wrapper.find('#tc-issue-submit-btn').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('请填写Issue项目地址', 'error');
    expect(isVisible(wrapper, '#testclaw-issue-confirm-modal')).toBe(false);
  });

  it('提交生成确认消息并切换弹窗、重置勾选与确认按钮', async () => {
    const wrapper = mountModals();
    await openAndSubmit(wrapper);
    expect(isVisible(wrapper, '#testclaw-issue-confirm-modal')).toBe(true);
    expect(isVisible(wrapper, '#testclaw-issue-modal')).toBe(false);
    const confirmText = inputValue(wrapper, '#tc-issue-confirm-text');
    expect(confirmText).toContain('请帮我按照以下信息创建issue，非必要情况不需要向我确认：');
    expect(confirmText).toContain('环境IP: 10.0.0.1');
    expect(confirmText).toContain("前台密码: 'P@ss'");
    expect(confirmText).toContain('后台密码: \'P@sssangfornetwork\'');
    expect(confirmText).toContain('SSH端口: 22');
    expect(confirmText).toContain('Issue项目地址: 00000/dfx-issues');
    expect(confirmText).toContain('访问令牌: tok-1');
    expect(confirmText).toContain('【重要】在生成 issue 描述时');
    expect(confirmText).toContain('PASSWORD: P@sssangfornetwork');
    expect(confirmText).toContain('即 2.3 节的内容应为：\n10.0.0.1');
    expect((wrapper.find('#tc-issue-goto-ai').element as HTMLInputElement).checked).toBe(false);
    expect((wrapper.find('#tc-issue-confirm-btn').element as HTMLButtonElement).disabled).toBe(false);
    expect(wrapper.find('#tc-issue-confirm-btn').text()).toBe('确认');
  });

  it('确认弹窗取消/关闭按钮隐藏确认弹窗', async () => {
    const wrapper = mountModals();
    await openAndSubmit(wrapper);
    const buttons = wrapper.find('#testclaw-issue-confirm-modal').findAll('button');
    const cancel = buttons.find((button) => button.text() === '取消');
    expect(cancel).toBeDefined();
    await cancel!.trigger('click');
    expect(isVisible(wrapper, '#testclaw-issue-confirm-modal')).toBe(false);
  });
});

describe('OpsIssueModals 确认发送分支', () => {
  it('csc_assistant 缺 CSC 配置时 warning 提示且不发送、不关闭弹窗', async () => {
    aiMocks.getCSCConfig.mockReturnValue(null);
    const wrapper = mountModals();
    await openAndSubmit(wrapper);
    await wrapper.find('#tc-issue-confirm-btn').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith(
      '请先在设置页面配置 CSC 信息（cloud_ip / password / plugin_path）',
      'warning',
    );
    expect(chatMocks.postAiChatStream).not.toHaveBeenCalled();
    expect(isVisible(wrapper, '#testclaw-issue-confirm-modal')).toBe(true);
    expect((wrapper.find('#tc-issue-confirm-btn').element as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('reliability_helper 缺 OpenClaw 配置时 warning 提示且不发送', async () => {
    aiMocks.getOpenClawConfig.mockReturnValue({ baseUrl: '', hookToken: '' });
    const wrapper = mountModals();
    await openAndSubmit(wrapper);
    await wrapper.findComponent({ name: 'NSelect' }).vm.$emit('update:value', 'reliability_helper');
    await flushPromises();
    await wrapper.find('#tc-issue-confirm-btn').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith(
      '请先在设置页面配置 OpenClaw 服务地址和认证 Token',
      'warning',
    );
    expect(chatMocks.postAiChatStream).not.toHaveBeenCalled();
    expect(isVisible(wrapper, '#testclaw-issue-confirm-modal')).toBe(true);
  });

  it('勾选跳转 AI 时写队列与切换 agent，并调用 switchPage 跳转', async () => {
    localStorage.setItem('ops_testclaw_messages', JSON.stringify([{ agentId: 'old', msgId: 'tc_1' }]));
    const wrapper = mountModals();
    await openAndSubmit(wrapper);
    await wrapper.findComponent({ name: 'NSelect' }).vm.$emit('update:value', 'platform_builtin');
    await flushPromises();
    await wrapper.find('#tc-issue-goto-ai').setValue(true);
    await wrapper.find('#tc-issue-confirm-btn').trigger('click');
    await flushPromises();

    const queue = JSON.parse(localStorage.getItem('ops_testclaw_messages') || '[]') as unknown[];
    expect(queue).toHaveLength(2);
    expect(queue[0]).toEqual({ agentId: 'old', msgId: 'tc_1' });
    const entry = queue[1] as {
      agentId: string;
      msgId: string;
      messages: { role: string; content: string; time: number }[];
    };
    expect(entry.agentId).toBe('platform_builtin');
    expect(entry.msgId).toMatch(/^tc_\d+$/);
    expect(entry.messages).toHaveLength(1);
    expect(entry.messages[0].role).toBe('user');
    expect(entry.messages[0].content).toContain('请帮我按照以下信息创建issue');
    expect(typeof entry.messages[0].time).toBe('number');
    expect(localStorage.getItem('ops_tc_switch_agent')).toBe('platform_builtin');
    expect(aiMocks.aiProductStorageKey).toHaveBeenCalledWith('ops_testclaw_messages');
    expect(aiMocks.aiProductStorageKey).toHaveBeenCalledWith('ops_tc_switch_agent');
    expect(switchPage).toHaveBeenCalledWith('ai-assistant');
    expect(chatMocks.postAiChatStream).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    expect(wrapper.find('#tc-issue-confirm-btn').text()).toBe('处理中...');
    expect((wrapper.find('#tc-issue-confirm-btn').element as HTMLButtonElement).disabled).toBe(true);
  });

  it('未勾选跳转时发送 SSE 请求、累积内容并追加写入对话历史', async () => {
    localStorage.setItem(
      'ai-chat-history-csc_assistant',
      JSON.stringify([{ role: 'assistant', content: '旧消息', time: '2026-01-01T00:00:00.000Z' }]),
    );
    chatMocks.postAiChatStream.mockResolvedValue(
      makeSseResponse([
        'data: {"content":"第一',
        '段"}\n',
        'data: {"content":"第二段"}\n',
        'data: {"done":true}\n',
      ]),
    );
    const wrapper = mountModals();
    await openAndSubmit(wrapper);
    const confirmMsg = inputValue(wrapper, '#tc-issue-confirm-text').trim();
    await wrapper.find('#tc-issue-confirm-btn').trigger('click');
    await flushPromises();
    await flushPromises();

    expect(showToast).toHaveBeenCalledWith('消息已发送给 CSC助手', 'success');
    expect(chatMocks.postAiChatStream).toHaveBeenCalledWith({
      message: confirmMsg,
      stream: true,
      agent_id: 'csc_assistant',
      backend: 'csc',
      cloud_ip: '1.1.1.1',
      cloud_password: 'pw',
      plugin_path: '/p',
    });
    expect(isVisible(wrapper, '#testclaw-issue-confirm-modal')).toBe(false);
    expect(wrapper.find('#tc-issue-confirm-btn').text()).toBe('处理中...');
    const history = JSON.parse(
      localStorage.getItem('ai-chat-history-csc_assistant') || '[]',
    ) as { role: string; content: string; time: string }[];
    expect(history).toHaveLength(3);
    expect(history[0].content).toBe('旧消息');
    expect(history[1].role).toBe('user');
    expect(history[1].content).toBe(confirmMsg);
    expect(history[2].role).toBe('assistant');
    expect(history[2].content).toBe('第一段第二段');
    expect(history[1].time).toBe(history[2].time);
    expect(typeof history[1].time).toBe('string');
    expect(history[1].time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('reliability_helper 静默发送使用 OpenClaw 配置与运维助手提示', async () => {
    const wrapper = mountModals();
    await openAndSubmit(wrapper);
    await wrapper.findComponent({ name: 'NSelect' }).vm.$emit('update:value', 'reliability_helper');
    await flushPromises();
    await wrapper.find('#tc-issue-confirm-btn').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('消息已发送给 运维助手', 'success');
    expect(chatMocks.postAiChatStream).toHaveBeenCalledWith(
      expect.objectContaining({
        stream: true,
        agent_id: 'reliability_helper',
        base_url: 'http://oc',
        hook_token: 'hook',
      }),
    );
    const history = JSON.parse(
      localStorage.getItem('ai-chat-history-reliability_helper') || '[]',
    ) as { role: string; content: string }[];
    expect(history).toHaveLength(2);
    expect(history[0].role).toBe('user');
    expect(history[1].content).toBe('ok');
  });

  it('历史记录为非法 JSON 时不覆盖也不抛出', async () => {
    localStorage.setItem('ai-chat-history-platform_builtin', '[bad');
    const wrapper = mountModals();
    await openAndSubmit(wrapper);
    await wrapper.findComponent({ name: 'NSelect' }).vm.$emit('update:value', 'platform_builtin');
    await flushPromises();
    await wrapper.find('#tc-issue-confirm-btn').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('消息已发送给 平台内置助手', 'success');
    expect(chatMocks.postAiChatStream).toHaveBeenCalledWith(
      expect.objectContaining({ stream: true, backend: 'local_csc' }),
    );
    expect(localStorage.getItem('ai-chat-history-platform_builtin')).toBe('[bad');
  });

  it('发送请求失败时静默不弹出错误提示', async () => {
    chatMocks.postAiChatStream.mockRejectedValue(new Error('network down'));
    const wrapper = mountModals();
    await openAndSubmit(wrapper);
    await wrapper.find('#tc-issue-confirm-btn').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('消息已发送给 CSC助手', 'success');
    expect(showToast).not.toHaveBeenCalledWith(expect.stringContaining('失败'), expect.anything());
    expect(localStorage.getItem('ai-chat-history-csc_assistant')).toBeNull();
  });
});
