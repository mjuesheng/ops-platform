import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import type { PropType } from 'vue';
import type { IssueRow } from './issueModel';

const messageMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
const api = vi.hoisted(() => ({
  createIssue: vi.fn(),
  getIssueGitlabConfig: vi.fn(),
  resolveIssueGitlabToken: vi.fn(),
}));
vi.mock('../../api/issues', () => api);

vi.mock('naive-ui', () => ({
  NModal: defineComponent({
    props: {
      show: { type: Boolean, default: false },
      preset: String,
      title: String,
      maskClosable: { type: Boolean, default: true },
      closable: { type: Boolean, default: true },
      closeOnEsc: { type: Boolean, default: true },
    },
    emits: ['update:show'],
    setup(props, { slots }) {
      return () =>
        h(
          'div',
          {
            class: 'n-modal-stub',
            'data-show': String(props.show),
            'data-closable': String(props.closable),
            'data-close-on-esc': String(props.closeOnEsc),
          },
          slots.default?.(),
        );
    },
  }),
  NAlert: defineComponent({
    setup(_, { slots }) {
      return () => h('div', { class: 'n-alert-stub' }, slots.default?.());
    },
  }),
  NFlex: defineComponent({
    setup(_, { slots }) {
      return () => h('div', { class: 'n-flex-stub' }, slots.default?.());
    },
  }),
  NButton: defineComponent({
    props: { disabled: Boolean, loading: Boolean, type: String },
    emits: ['click'],
    setup(props, { slots, emit }) {
      return () =>
        h('button', { disabled: props.disabled, onClick: () => emit('click') }, slots.default?.());
    },
  }),
  NSelect: defineComponent({
    props: {
      value: { type: String, default: '' },
      options: {
        type: Array as PropType<Array<{ label: string; value: string }>>,
        default: () => [],
      },
      disabled: Boolean,
      loading: Boolean,
      placeholder: String,
    },
    emits: ['update:value'],
    inheritAttrs: false,
    setup(props, { emit, attrs }) {
      return () =>
        h(
          'select',
          {
            ...attrs,
            value: props.value,
            disabled: props.disabled,
            onChange: (event: Event) =>
              emit('update:value', (event.target as HTMLSelectElement).value),
          },
          props.options.map((option) => h('option', { value: option.value }, option.label)),
        );
    },
  }),
  NInput: defineComponent({
    props: {
      value: { type: String, default: '' },
      type: { type: String, default: 'text' },
      showPasswordOn: String,
      inputProps: Object,
      placeholder: String,
    },
    emits: ['update:value'],
    inheritAttrs: false,
    setup(props, { emit, attrs }) {
      return () =>
        h('input', {
          ...attrs,
          ...((props.inputProps as Record<string, unknown> | undefined) ?? {}),
          type: props.type,
          value: props.value,
          placeholder: props.placeholder,
          'data-show-password-on': props.showPasswordOn,
          onInput: (event: Event) =>
            emit('update:value', (event.target as HTMLInputElement).value),
        });
    },
  }),
  useMessage: () => messageMock,
}));

import IssueSyncToRepoModal from './IssueSyncToRepoModal.vue';

const SOURCE = {
  iid: 7,
  title: '源问题',
  description: '',
  labels: [],
  repoProject: 'https://git.example.com/group/a',
  webUrl: 'https://git.example.com/group/a/-/issues/7',
} as unknown as IssueRow;

beforeEach(() => {
  vi.clearAllMocks();
  api.getIssueGitlabConfig.mockResolvedValue({
    base_url: 'https://git.example.com',
    issue_repos: [{ name: '仓库B', project: 'https://git.example.com/group/b' }],
  });
});

describe('IssueSyncToRepoModal · Token 输入', () => {
  it('Token 使用密码输入框并关闭浏览器自动填充，标题输入框仍为文本', async () => {
    const wrapper = mount(IssueSyncToRepoModal, { props: { show: true, source: SOURCE } });
    await flushPromises();
    const tokenInput = wrapper.find('input[aria-label="Token"]');
    expect(tokenInput.exists()).toBe(true);
    expect(tokenInput.attributes('type')).toBe('password');
    expect(tokenInput.attributes('autocomplete')).toBe('new-password');
    expect(tokenInput.attributes('data-show-password-on')).toBe('click');
    const titleInput = wrapper.find('input[aria-label="Issue 标题"]');
    expect(titleInput.attributes('type')).toBe('text');
    wrapper.unmount();
  });
});

describe('IssueSyncToRepoModal · 竞态保护', () => {
  it('重开弹窗时丢弃过期的 GitLab 配置响应', async () => {
    let resolveFirst: (value: unknown) => void = () => undefined;
    let resolveSecond: (value: unknown) => void = () => undefined;
    api.getIssueGitlabConfig
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );
    const wrapper = mount(IssueSyncToRepoModal, { props: { show: false, source: SOURCE } });
    await wrapper.setProps({ show: true });
    await flushPromises();
    await wrapper.setProps({ show: false });
    await wrapper.setProps({ show: true });
    await flushPromises();

    resolveSecond({
      base_url: 'https://git.example.com',
      issue_repos: [{ name: '新仓库', project: 'https://git.example.com/group/new' }],
    });
    await flushPromises();
    const options = () =>
      wrapper.findAll('select[aria-label="选择目标仓库"] option').map((item) => item.text());
    expect(options()).toEqual(['新仓库（https://git.example.com/group/new）']);

    resolveFirst({
      base_url: 'https://old.example.com',
      issue_repos: [{ name: '旧仓库', project: 'https://old.example.com/group/old' }],
    });
    await flushPromises();
    expect(options()).toEqual(['新仓库（https://git.example.com/group/new）']);
    wrapper.unmount();
  });

  it('提交中关闭并重开弹窗后，旧提交响应不再写回新会话', async () => {
    let resolveOldToken: (value: string) => void = () => undefined;
    api.resolveIssueGitlabToken
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveOldToken = resolve;
          }),
      )
      .mockResolvedValue('token-b');
    api.createIssue.mockResolvedValue({ url: 'https://git.example.com/group/b/-/issues/8' });

    const wrapper = mount(IssueSyncToRepoModal, { props: { show: false, source: SOURCE } });
    await wrapper.setProps({ show: true });
    await flushPromises();

    await wrapper.find('select[aria-label="选择目标仓库"]').setValue('https://git.example.com/group/b');
    await wrapper.find('input[aria-label="Issue 描述"]').setValue('A 描述');
    await wrapper.find('input[aria-label="Issue 标签"]').setValue('bug');
    await wrapper.findAll('button').find((button) => button.text() === '同步')!.trigger('click');
    await flushPromises();

    expect(api.createIssue).not.toHaveBeenCalled();
    expect(wrapper.find('.n-modal-stub').attributes('data-closable')).toBe('false');
    expect(wrapper.find('.n-modal-stub').attributes('data-close-on-esc')).toBe('false');

    const SOURCE_B = {
      ...SOURCE,
      iid: 9,
      title: '新问题',
      description: 'B 描述',
      webUrl: 'https://git.example.com/group/a/-/issues/9',
    } as unknown as IssueRow;
    await wrapper.setProps({ show: false });
    await wrapper.setProps({ show: true, source: SOURCE_B });
    await flushPromises();

    resolveOldToken('token-a');
    await flushPromises();
    expect(api.createIssue).not.toHaveBeenCalled();
    expect(wrapper.find('.n-modal-stub').attributes('data-show')).toBe('true');
    expect((wrapper.find('input[aria-label="Issue 标题"]').element as HTMLInputElement).value).toBe(
      '新问题',
    );

    await wrapper.find('select[aria-label="选择目标仓库"]').setValue('https://git.example.com/group/b');
    await wrapper.findAll('button').find((button) => button.text() === '同步')!.trigger('click');
    await flushPromises();
    expect(api.createIssue).toHaveBeenCalledTimes(1);
    expect(api.createIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '新问题',
        description: 'B 描述',
        project: 'https://git.example.com/group/b',
        token: 'token-b',
        sourceIssueIid: 9,
      }),
    );
    wrapper.unmount();
  });
});
