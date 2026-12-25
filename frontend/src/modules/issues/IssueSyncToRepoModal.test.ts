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
    props: { show: { type: Boolean, default: false }, preset: String, title: String },
    emits: ['update:show'],
    setup(props, { slots }) {
      return () =>
        h('div', { class: 'n-modal-stub', 'data-show': String(props.show) }, slots.default?.());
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
