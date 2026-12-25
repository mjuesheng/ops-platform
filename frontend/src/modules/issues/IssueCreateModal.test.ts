/**
 * 提交 Issue 弹窗测试（IssueCreateModal.vue）。
 * 覆盖：切换模板/环境后旧渲染结果丢弃、提交成功后旧渲染结果不写回、环境 SSH 信息并发返回只保留最后一次。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import type { VNode } from 'vue';

const messageMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
  createIssue: vi.fn(),
  fetchEnvSshInfo: vi.fn(),
  fetchInspectionLogs: vi.fn(),
  fetchIssueEnvOptions: vi.fn(),
  getIssueGitlabConfig: vi.fn(),
  renderIssueTemplate: vi.fn(),
  resolveIssueGitlabToken: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');

  const NButton = defineComponent({
    name: 'NButton',
    props: { type: String, size: String, disabled: Boolean, loading: Boolean },
    emits: ['click'],
    setup(props, { slots, emit }) {
      return () =>
        h(
          'button',
          {
            type: 'button',
            disabled: props.disabled || props.loading,
            onClick: () => emit('click'),
          },
          slots.default?.(),
        );
    },
  });

  const NInput = defineComponent({
    name: 'NInput',
    inheritAttrs: false,
    props: { value: { type: String, default: '' }, placeholder: String, size: String },
    emits: ['update:value'],
    setup(props, { emit, attrs }) {
      return () =>
        h('input', {
          ...attrs,
          value: props.value,
          placeholder: props.placeholder,
          onInput: (event: Event) => emit('update:value', (event.target as HTMLInputElement).value),
        });
    },
  });

  const NSelect = defineComponent({
    name: 'NSelect',
    inheritAttrs: false,
    props: {
      value: { type: [String, Number], default: undefined },
      options: { type: Array, default: () => [] },
      disabled: Boolean,
      filterable: Boolean,
      placeholder: String,
    },
    emits: ['update:value'],
    setup(props, { emit, attrs }) {
      return () =>
        h(
          'select',
          {
            ...attrs,
            disabled: props.disabled,
            onChange: (event: Event) => emit('update:value', (event.target as HTMLSelectElement).value),
          },
          (props.options as Array<{ label: string; value: string }>).map((option) =>
            h('option', { value: String(option.value) }, option.label),
          ),
        );
    },
  });

  const NModal = defineComponent({
    name: 'NModal',
    props: { show: Boolean, preset: String, title: String, maskClosable: Boolean },
    emits: ['update:show'],
    setup(props, { slots }) {
      return () =>
        props.show
          ? h('div', { class: 'n-modal-stub', role: 'dialog' }, [
              h('div', { class: 'n-modal-title' }, props.title ?? ''),
              slots.default ? slots.default() : null,
            ])
          : null;
    },
  });

  type CellColumn = {
    key?: string;
    title?: string;
    render?: (row: Record<string, unknown>, index: number) => unknown;
  };
  type RowProps = { class?: string; onClick?: () => void };

  const NDataTable = defineComponent({
    name: 'NDataTable',
    props: {
      columns: { type: Array, default: () => [] },
      data: { type: Array, default: () => [] },
      rowKey: { type: [Function, String], default: undefined },
      rowProps: { type: Function, default: undefined },
    },
    setup(props) {
      return () => {
        const rows = props.data as Array<Record<string, unknown>>;
        const rowPropsFn = props.rowProps as ((row: Record<string, unknown>, index: number) => RowProps) | undefined;
        return h(
          'table',
          { class: 'n-data-table-stub' },
          rows.map((row, index) => {
            const extra = rowPropsFn ? rowPropsFn(row, index) : {};
            return h(
              'tr',
              { ...extra, onClick: extra.onClick },
              (props.columns as CellColumn[]).map((column) => {
                const cell = column.render
                  ? (column.render(row, index) as VNode)
                  : String(row[column.key ?? ''] ?? '');
                return h('td', [cell]);
              }),
            );
          }),
        );
      };
    },
  });

  const NFlex = defineComponent({
    name: 'NFlex',
    inheritAttrs: false,
    setup(_, { slots, attrs }) {
      return () => h('div', { ...attrs }, slots.default?.());
    },
  });

  const NEmpty = defineComponent({
    name: 'NEmpty',
    props: { description: String },
    setup(props) {
      return () => h('div', { class: 'n-empty-stub' }, props.description ?? '');
    },
  });

  const NSpin = defineComponent({
    name: 'NSpin',
    props: { show: Boolean, size: String },
    setup(_props, { slots }) {
      return () => h('div', { class: 'n-spin-stub' }, slots.default?.());
    },
  });

  const NPagination = defineComponent({
    name: 'NPagination',
    props: { page: Number, pageSize: Number, itemCount: Number, size: String },
    emits: ['update:page'],
    setup() {
      return () => h('div', { class: 'n-pagination-stub' });
    },
  });

  return {
    NButton,
    NDataTable,
    NEmpty,
    NFlex,
    NInput,
    NModal,
    NPagination,
    NSelect,
    NSpin,
    useMessage: () => messageMocks,
  };
});

vi.mock('../../api/issues', () => ({ ...apiMocks }));

import IssueCreateModal from './IssueCreateModal.vue';

const {
  createIssue,
  fetchEnvSshInfo,
  fetchInspectionLogs,
  fetchIssueEnvOptions,
  getIssueGitlabConfig,
  renderIssueTemplate,
  resolveIssueGitlabToken,
} = apiMocks;

const LOG_A = {
  id: 1,
  inspection_id: 'insp-1',
  action: '创建虚拟机',
  alarm_name: '',
  object_type: 'vm',
  object_name: 'vm-a',
  description: '描述A',
  start_time: '2026-12-24T10:00:00',
};

const LOG_B = {
  ...LOG_A,
  id: 2,
  action: '删除虚拟机',
  object_name: 'vm-b',
  start_time: '2026-12-24T11:00:00',
};

const mounted: VueWrapper[] = [];

function mountModal(): VueWrapper {
  const wrapper = mount(IssueCreateModal, { props: { show: false } });
  mounted.push(wrapper);
  return wrapper;
}

async function openModal(wrapper: VueWrapper): Promise<void> {
  await wrapper.setProps({ show: true });
  await flushPromises();
}

async function selectValue(wrapper: VueWrapper, ariaLabel: string, value: string): Promise<void> {
  const select = wrapper.find(`select[aria-label="${ariaLabel}"]`);
  expect(select.exists()).toBe(true);
  await select.setValue(value);
  await flushPromises();
}

function submitButton(wrapper: VueWrapper) {
  return wrapper.findAll('button').find((button) => button.text().includes('提交到 GitLab'));
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchIssueEnvOptions.mockResolvedValue([
    { value: '10.0.0.1', label: '环境一', product: 'hci' },
    { value: '10.0.0.2', label: '环境二', product: 'hci' },
  ]);
  getIssueGitlabConfig.mockResolvedValue({
    base_url: 'http://gitlab.example.com',
    project: 'grp/proj',
    issue_repos: [],
  });
  fetchEnvSshInfo.mockResolvedValue({ port: 22, user: 'root', password: 'p' });
  fetchInspectionLogs.mockResolvedValue({ success: true, data: [LOG_A, LOG_B], total: 2 });
  renderIssueTemplate.mockResolvedValue('模板正文');
  resolveIssueGitlabToken.mockResolvedValue('token-1');
  createIssue.mockResolvedValue({ url: 'http://gitlab.example.com/grp/proj/-/issues/9' });
});

afterEach(() => {
  while (mounted.length > 0) mounted.pop()?.unmount();
});

describe('IssueCreateModal 渲染结果失效', () => {
  it('切换问题模板后丢弃在途模板渲染结果，不写回预览与标题', async () => {
    let resolveRender: (value: string) => void = () => undefined;
    renderIssueTemplate.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveRender = resolve;
        }),
    );
    const wrapper = mountModal();
    await openModal(wrapper);

    await selectValue(wrapper, '选择环境', '10.0.0.1');
    await selectValue(wrapper, '选择问题模板', 'hci_ulog');
    const firstRow = wrapper.find('tr.issues-log-row');
    expect(firstRow.exists()).toBe(true);
    await firstRow.trigger('click');
    await flushPromises();

    await selectValue(wrapper, '选择问题模板', 'hci_alert');
    resolveRender('旧模板正文');
    await flushPromises();

    expect(wrapper.find('.issues-create-preview').exists()).toBe(false);
    expect((wrapper.find('#issue-create-title').element as HTMLInputElement).value).toBe('');
    expect(submitButton(wrapper)?.attributes('disabled')).toBeDefined();
  });

  it('切换环境后丢弃旧环境在途模板渲染结果', async () => {
    let resolveRender: (value: string) => void = () => undefined;
    renderIssueTemplate.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveRender = resolve;
        }),
    );
    const wrapper = mountModal();
    await openModal(wrapper);

    await selectValue(wrapper, '选择环境', '10.0.0.1');
    await selectValue(wrapper, '选择问题模板', 'hci_ulog');
    await wrapper.find('tr.issues-log-row').trigger('click');
    await flushPromises();

    await selectValue(wrapper, '选择环境', '10.0.0.2');
    resolveRender('旧环境正文');
    await flushPromises();

    expect(wrapper.find('.issues-create-preview').exists()).toBe(false);
    expect((wrapper.find('#issue-create-title').element as HTMLInputElement).value).toBe('');
  });

  it('提交成功后丢弃在途模板渲染结果，不重新写入预览与标题', async () => {
    let resolveSecondRender: (value: string) => void = () => undefined;
    renderIssueTemplate
      .mockResolvedValueOnce('第一份正文')
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveSecondRender = resolve;
          }),
      );
    const wrapper = mountModal();
    await openModal(wrapper);

    await selectValue(wrapper, '选择环境', '10.0.0.1');
    await selectValue(wrapper, '选择问题模板', 'hci_ulog');
    const rows = wrapper.findAll('tr.issues-log-row');
    expect(rows).toHaveLength(2);
    await rows[0].trigger('click');
    await flushPromises();
    expect(wrapper.find('.issues-create-preview').text()).toContain('第一份正文');

    // 选中第二条日志触发第二次渲染（挂起），第一条正文仍可提交
    await rows[1].trigger('click');
    await flushPromises();
    await submitButton(wrapper)?.trigger('click');
    await flushPromises();
    expect(createIssue).toHaveBeenCalledTimes(1);

    // 提交完成后挂起的第二次渲染才返回
    resolveSecondRender('第二份正文');
    await flushPromises();

    // 重新打开弹窗，旧渲染结果不应重新出现
    await wrapper.setProps({ show: false });
    await wrapper.setProps({ show: true });
    await flushPromises();
    expect(wrapper.find('.issues-create-preview').exists()).toBe(false);
    expect((wrapper.find('#issue-create-title').element as HTMLInputElement).value).toBe('');
  });
});

describe('IssueCreateModal 环境 SSH 信息并发', () => {
  it('连续切换环境时只保留最后一次请求的 SSH 信息', async () => {
    let resolveFirst: (value: unknown) => void = () => undefined;
    let resolveSecond: (value: unknown) => void = () => undefined;
    fetchEnvSshInfo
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
    const wrapper = mountModal();
    await openModal(wrapper);

    await selectValue(wrapper, '选择环境', '10.0.0.1');
    await selectValue(wrapper, '选择环境', '10.0.0.2');

    resolveSecond({ port: 2202, user: 'userb', password: 'pb' });
    await flushPromises();
    resolveFirst({ port: 1111, user: 'usera', password: 'pa' });
    await flushPromises();

    const info = wrapper.find('.issues-create-ssh-info').text();
    expect(info).toContain('PORT：2202');
    expect(info).toContain('USER：userb');
    expect(info).not.toContain('1111');
    expect(info).not.toContain('usera');
  });

  it('后一次环境请求失败时，前一次的迟到 SSH 信息不写回', async () => {
    let resolveFirst: (value: unknown) => void = () => undefined;
    fetchEnvSshInfo
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error('ssh query failed'));
    const wrapper = mountModal();
    await openModal(wrapper);

    await selectValue(wrapper, '选择环境', '10.0.0.1');
    await selectValue(wrapper, '选择环境', '10.0.0.2');
    resolveFirst({ port: 1111, user: 'usera', password: 'pa' });
    await flushPromises();

    const info = wrapper.find('.issues-create-ssh-info').text();
    expect(info).toContain('PORT：22');
    expect(info).toContain('USER：root');
    expect(info).not.toContain('1111');
    expect(info).not.toContain('usera');
  });
});

describe('IssueCreateModal 环境日志竞态', () => {
  it('切换环境后丢弃旧环境的在途日志请求', async () => {
    let resolveOld: (value: unknown) => void = () => undefined;
    let resolveNew: (value: unknown) => void = () => undefined;
    fetchInspectionLogs
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNew = resolve;
          }),
      );
    const wrapper = mountModal();
    await openModal(wrapper);

    await selectValue(wrapper, '选择环境', '10.0.0.1');
    await selectValue(wrapper, '选择问题模板', 'hci_ulog');
    await flushPromises();
    expect(fetchInspectionLogs).toHaveBeenCalledTimes(1);
    expect(fetchInspectionLogs).toHaveBeenLastCalledWith(
      expect.objectContaining({ env_ip: '10.0.0.1', log_type: 'hci_ulog' }),
    );

    await selectValue(wrapper, '选择环境', '10.0.0.2');
    await flushPromises();
    expect(fetchInspectionLogs).toHaveBeenCalledTimes(2);
    expect(fetchInspectionLogs).toHaveBeenLastCalledWith(
      expect.objectContaining({ env_ip: '10.0.0.2', log_type: 'hci_ulog' }),
    );

    resolveOld({ success: true, data: [LOG_A], total: 1 });
    await flushPromises();
    expect(wrapper.findAll('tr.issues-log-row')).toHaveLength(0);
    expect(wrapper.find('.issues-create-logs-count').text()).toContain('共 0 条');

    resolveNew({ success: true, data: [LOG_B], total: 1 });
    await flushPromises();
    const rows = wrapper.findAll('tr.issues-log-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].text()).toContain('删除虚拟机');
    expect(wrapper.find('.issues-create-logs-count').text()).toContain('共 1 条');
  });
});
