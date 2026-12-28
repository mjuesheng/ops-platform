import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import IssueDraftModal from './IssueDraftModal.vue';
import { issueDraftState, openIssueModal } from './issueDraft';
import type { IssueDraftPayload } from './issueDraft';

/**
 * 通用 Issue 弹窗（Vue）单测：覆盖原 Web_UI/pages/issue-shared.js 的 13 个断言点
 * （打开回填、配置加载/回退、校验、Token 弹窗与保存、两种提交通道、失败与成功回写）。
 */

const apiMocks = vi.hoisted(() => ({
  getIssueGitlabConfig: vi.fn(),
  resolveCredentialFromServer: vi.fn(),
  saveCredentialToServer: vi.fn(),
  updateFailure: vi.fn(),
  apiFetch: vi.fn(),
}));

const messageMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../../api/issues', () => ({
  getIssueGitlabConfig: apiMocks.getIssueGitlabConfig,
}));
vi.mock('../../api/credentials', () => ({
  resolveCredentialFromServer: apiMocks.resolveCredentialFromServer,
  saveCredentialToServer: apiMocks.saveCredentialToServer,
}));
vi.mock('../../api/pipeline', () => ({
  updateFailure: apiMocks.updateFailure,
}));
vi.mock('../../api/client', () => ({
  apiFetch: apiMocks.apiFetch,
}));

vi.mock('naive-ui', () => ({
  useMessage: () => messageMocks,
  NModal: defineComponent({
    name: 'NModal',
    props: { show: { type: Boolean, default: false }, title: { type: String, default: '' } },
    emits: ['update:show'],
    setup(props, { slots }) {
      return () =>
        props.show
          ? h('div', { class: 'n-modal-stub' }, [
              h('div', { class: 'n-modal-title' }, props.title),
              slots.default?.(),
              slots.footer?.(),
            ])
          : null;
    },
  }),
  NInput: defineComponent({
    name: 'NInput',
    props: {
      value: { type: [String, Number], default: '' },
      type: { type: String, default: 'text' },
      placeholder: { type: String, default: '' },
    },
    emits: ['update:value'],
    setup(props, { emit, attrs }) {
      return () => {
        const tag = props.type === 'textarea' ? 'textarea' : 'input';
        return h(tag, {
          ...attrs,
          value: props.value,
          placeholder: props.placeholder,
          onInput: (event: Event) => emit('update:value', (event.target as HTMLInputElement).value),
        });
      };
    },
  }),
  NButton: defineComponent({
    name: 'NButton',
    props: {
      disabled: { type: Boolean, default: false },
      loading: { type: Boolean, default: false },
      type: { type: String, default: 'default' },
    },
    emits: ['click'],
    setup(props, { slots, emit, attrs }) {
      return () =>
        h(
          'button',
          {
            ...attrs,
            disabled: props.disabled,
            onClick: () => {
              if (!props.disabled) emit('click');
            },
          },
          slots.default?.(),
        );
    },
  }),
  NCheckbox: defineComponent({
    name: 'NCheckbox',
    props: { checked: { type: Boolean, default: false } },
    emits: ['update:checked'],
    setup(props, { slots, emit }) {
      return () =>
        h('label', [
          h('input', {
            type: 'checkbox',
            checked: props.checked,
            onChange: (event: Event) =>
              emit('update:checked', (event.target as HTMLInputElement).checked),
          }),
          slots.default?.(),
        ]);
    },
  }),
}));

const {
  getIssueGitlabConfig,
  resolveCredentialFromServer,
  saveCredentialToServer,
  updateFailure,
  apiFetch,
} = apiMocks;

const BASE_DRAFT: IssueDraftPayload = {
  sourceType: 'failure',
  failureId: '12',
  title: '失败：用例A',
  description: '描述正文',
  baseUrl: 'http://git.example',
  project: 'group/proj',
  assignee: 'zhangsan',
  labels: 'dfx,bug',
  notifyAssignee: true,
  loadConfig: false,
};

function createResponse(
  ok: boolean,
  payload: unknown,
  status = ok ? 200 : 400,
  contentType = 'application/json',
): Response {
  return {
    ok,
    status,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null) },
    json: async () => payload,
  } as unknown as Response;
}

function field(wrapper: ReturnType<typeof mount>, label: string): HTMLInputElement {
  const element = wrapper.find(`[aria-label="${label}"]`).element;
  return element as HTMLInputElement;
}

function mountModal(draft: Partial<IssueDraftPayload> = {}, show = true) {
  return mount(IssueDraftModal, { props: { show, draft: { ...BASE_DRAFT, ...draft } } });
}

const openMock = vi.fn();

describe('IssueDraftModal 通用 Issue 弹窗', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getIssueGitlabConfig.mockResolvedValue({
      base_url: 'http://git.example',
      project: 'group/proj',
      assignee: 'zhangsan',
      labels: ['dfx', 'bug'],
    });
    resolveCredentialFromServer.mockResolvedValue('tok-1');
    saveCredentialToServer.mockResolvedValue(undefined);
    updateFailure.mockResolvedValue({ code: 0 });
    vi.stubGlobal('PlatformProduct', { current: vi.fn(() => 'hci') });
    openMock.mockReset();
    vi.spyOn(window, 'open').mockImplementation((...args: Parameters<Window['open']>) => {
      openMock(...args);
      return null;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete window.loadTestSuiteData;
    delete window.filterLogDetailLogs;
  });

  it('openIssueModal 写入统一草稿状态（标题/默认描述/来源）', () => {
    openIssueModal(12, '用例A', '断言失败');
    expect(issueDraftState.show).toBe(true);
    expect(issueDraftState.payload).toEqual({
      sourceType: 'failure',
      failureId: '12',
      title: '失败：用例A',
      description:
        '**失败原因：**\n断言失败\n\n**环境：**\n待补充\n\n**复现步骤：**\n1. \n\n**期望结果：**\n\n**实际结果：**',
      baseUrl: '',
      project: '',
      assignee: '',
      labels: '',
      notifyAssignee: false,
      loadConfig: true,
    });
  });

  it('打开弹窗回填草稿字段并加载 GitLab 配置', async () => {
    const wrapper = mountModal({ loadConfig: true, baseUrl: '', project: '', assignee: '', labels: '' });
    await flushPromises();
    expect(getIssueGitlabConfig).toHaveBeenCalledTimes(1);
    expect(field(wrapper, 'GitLab 地址').value).toBe('http://git.example');
    expect(field(wrapper, '项目').value).toBe('group/proj');
    expect(field(wrapper, '标题').value).toBe('失败：用例A');
    expect(field(wrapper, '指派人').value).toBe('zhangsan');
    expect(field(wrapper, '标签').value).toBe('dfx,bug');
    expect(field(wrapper, '描述').value).toBe('描述正文');
  });

  it('GitLab 配置加载失败时回退默认地址', async () => {
    getIssueGitlabConfig.mockRejectedValueOnce(new Error('network'));
    const wrapper = mountModal({ loadConfig: true, baseUrl: '', project: '' });
    await flushPromises();
    expect(field(wrapper, 'GitLab 地址').value).toBe('http://code.sangfor.org');
    expect(field(wrapper, '项目').value).toBe('');
  });

  it('缺少标题或项目时提示且不发起请求', async () => {
    const wrapper = mountModal({ title: '', project: '' });
    await wrapper.find('#issue-draft-submit-btn').trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('请填写标题和项目');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('无 Token 时展示 Token 弹窗且不发请求', async () => {
    resolveCredentialFromServer.mockResolvedValueOnce(null);
    const wrapper = mountModal();
    await wrapper.find('#issue-draft-submit-btn').trigger('click');
    await flushPromises();
    expect(wrapper.find('#issue-draft-token-modal').exists()).toBe(true);
    expect(wrapper.text()).toContain('git.example');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('平台产品作用域下走 /api/issues/create 并回写失败记录', async () => {
    apiFetch.mockResolvedValueOnce(
      createResponse(true, { issue: { web_url: 'http://git.example/issues/1' } }),
    );
    window.loadTestSuiteData = vi.fn();
    const wrapper = mountModal();
    await wrapper.find('#issue-draft-submit-btn').trigger('click');
    await flushPromises();
    expect(apiFetch).toHaveBeenCalledTimes(1);
    const [url, init] = apiFetch.mock.calls[0] as [string, { method: string; body: Record<string, unknown> }];
    expect(url).toBe('/api/issues/create');
    expect(init.method).toBe('POST');
    expect(init.body).toEqual({
      title: '失败：用例A',
      description: '描述正文',
      baseUrl: 'http://git.example',
      project: 'group/proj',
      token: 'tok-1',
      labels: 'dfx,bug',
      assignee: 'zhangsan',
    });
    expect(updateFailure).toHaveBeenCalledWith('12', { issue_url: 'http://git.example/issues/1' });
    expect(messageMocks.success).toHaveBeenCalledWith('Issue创建成功');
    expect(window.loadTestSuiteData).toHaveBeenCalled();
    expect(openMock).toHaveBeenCalledWith('http://git.example/issues/1', '_blank');
    expect(wrapper.find('#issue-draft-modal').exists()).toBe(false);
  });

  it('非平台产品时直连 GitLab 接口，日志来源回写 inspection_log', async () => {
    vi.stubGlobal('PlatformProduct', { current: vi.fn(() => null) });
    apiFetch
      .mockResolvedValueOnce(createResponse(true, { web_url: 'http://git.example/issues/2' }))
      .mockResolvedValueOnce(createResponse(true, { ok: true }));
    window.filterLogDetailLogs = vi.fn();
    const wrapper = mountModal({
      sourceType: 'log',
      failureId: '55',
      baseUrl: 'http://git.example',
      project: 'https://mq.code.sangfor.org/00000/dfx-issues',
      assignee: 'lisi',
      labels: 'dfx',
      title: '日志标题',
      description: '日志描述',
    });
    await wrapper.find('#issue-draft-submit-btn').trigger('click');
    await flushPromises();
    expect(apiFetch).toHaveBeenCalledTimes(2);
    const [url, init] = apiFetch.mock.calls[0] as [
      string,
      { method: string; headers: Record<string, string>; body: Record<string, unknown> },
    ];
    expect(url).toBe(`http://git.example/api/v4/projects/${encodeURIComponent('00000/dfx-issues')}/issues`);
    expect(init.headers['PRIVATE-TOKEN']).toBe('tok-1');
    expect(init.body).toEqual({
      title: '日志标题',
      description: '日志描述',
      labels: 'dfx',
      assignee_username: 'lisi',
    });
    const [putUrl, putInit] = apiFetch.mock.calls[1] as [string, { method: string; body: Record<string, unknown> }];
    expect(putUrl).toBe('/api/ops/logs/55');
    expect(putInit.method).toBe('PUT');
    expect(putInit.body).toEqual({ issue_url: 'http://git.example/issues/2' });
    expect(window.filterLogDetailLogs).toHaveBeenCalled();
    expect(updateFailure).not.toHaveBeenCalled();
    expect(openMock).toHaveBeenCalledWith('http://git.example/issues/2', '_blank');
  });

  it('401/403 提示 Token 失效并打开 Token 弹窗', async () => {
    apiFetch.mockResolvedValueOnce(createResponse(false, { message: 'unauthorized' }, 401));
    const wrapper = mountModal();
    await wrapper.find('#issue-draft-submit-btn').trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('Token 已过期或无权限，请重新配置');
    expect(wrapper.find('#issue-draft-token-modal').exists()).toBe(true);
    const submit = wrapper.find('#issue-draft-submit-btn').element as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
  });

  it('非 JSON 错误响应提示 HTTP 状态码', async () => {
    apiFetch.mockResolvedValueOnce(createResponse(false, 'oops', 500, 'text/plain'));
    const wrapper = mountModal();
    await wrapper.find('#issue-draft-submit-btn').trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('创建Issue失败: HTTP 500');
  });

  it('JSON 错误响应优先提示 message 字段', async () => {
    apiFetch.mockResolvedValueOnce(createResponse(false, { message: '项目不存在' }, 404));
    const wrapper = mountModal();
    await wrapper.find('#issue-draft-submit-btn').trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('创建Issue失败: 项目不存在');
  });

  it('创建成功但缺少 web_url 时提示失败', async () => {
    apiFetch.mockResolvedValueOnce(createResponse(true, { issue: {} }));
    const wrapper = mountModal();
    await wrapper.find('#issue-draft-submit-btn').trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('创建失败: 未知错误');
    expect(openMock).not.toHaveBeenCalled();
    expect(wrapper.find('#issue-draft-modal').exists()).toBe(true);
  });

  it('提交异常时提示错误并恢复按钮', async () => {
    resolveCredentialFromServer.mockRejectedValueOnce(new Error('服务异常'));
    const wrapper = mountModal();
    await wrapper.find('#issue-draft-submit-btn').trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('创建失败: 服务异常');
    const submit = wrapper.find('#issue-draft-submit-btn').element as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
  });

  it('saveToken 校验空令牌并保存成功关闭 Token 弹窗', async () => {
    resolveCredentialFromServer.mockResolvedValueOnce(null);
    const wrapper = mountModal();
    await wrapper.find('#issue-draft-submit-btn').trigger('click');
    await flushPromises();
    const saveButton = () =>
      wrapper.findAll('button').find((button) => button.text() === '保存');

    await saveButton()!.trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('请输入令牌');
    expect(saveCredentialToServer).not.toHaveBeenCalled();

    messageMocks.error.mockClear();
    await wrapper.find('[aria-label="GitLab 令牌"]').setValue('new-token');
    await saveButton()!.trigger('click');
    await flushPromises();
    expect(saveCredentialToServer).toHaveBeenCalledWith('http://git.example', 'new-token');
    expect(messageMocks.success).toHaveBeenCalledWith('令牌已保存到服务端');
    expect(wrapper.find('#issue-draft-token-modal').exists()).toBe(false);
  });

  it('saveToken 保存失败时提示错误且不关闭 Token 弹窗', async () => {
    resolveCredentialFromServer.mockResolvedValueOnce(null);
    saveCredentialToServer.mockRejectedValueOnce(new Error('保存异常'));
    const wrapper = mountModal();
    await wrapper.find('#issue-draft-submit-btn').trigger('click');
    await flushPromises();
    await wrapper.find('[aria-label="GitLab 令牌"]').setValue('new-token');
    const saveButton = wrapper.findAll('button').find((button) => button.text() === '保存');
    await saveButton!.trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('保存失败: 保存异常');
    expect(wrapper.find('#issue-draft-token-modal').exists()).toBe(true);
  });
});
