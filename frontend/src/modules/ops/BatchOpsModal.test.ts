import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import BatchOpsModal from './BatchOpsModal.vue';
import type { EnvRecord } from '../../api/environments';

/**
 * 批量操作弹窗单测：加载环境、执行命令校验与结果、上传校验与结果、mysql 部署确认。
 * naive-ui 组件以轻量 stub 代替，接口层整体 mock。
 */

const apiMocks = vi.hoisted(() => ({
  fetchEnvList: vi.fn(),
  batchOpsExecute: vi.fn(),
  batchOpsUpload: vi.fn(),
  batchOpsVmClean: vi.fn(),
  mysqlMonitorDeploy: vi.fn(),
}));
const messageMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
const dialogMocks = vi.hoisted(() => ({ warning: vi.fn() }));

vi.mock('../../api/environments', () => ({ fetchEnvList: apiMocks.fetchEnvList }));
vi.mock('../../api/batchOps', () => ({
  batchOpsExecute: apiMocks.batchOpsExecute,
  batchOpsUpload: apiMocks.batchOpsUpload,
  batchOpsVmClean: apiMocks.batchOpsVmClean,
  mysqlMonitorDeploy: apiMocks.mysqlMonitorDeploy,
}));
vi.mock('../../api/client', () => ({
  ApiError: class ApiError extends Error {},
  fieldText: (value: unknown) => String(value ?? ''),
}));
vi.mock('./BatchOpsScpModal.vue', () => ({
  default: defineComponent({
    name: 'BatchOpsScpModal',
    props: { show: { type: Boolean, default: false } },
    template: '<div />',
  }),
}));
vi.mock('./BatchOpsVmCleanModal.vue', () => ({
  default: defineComponent({
    name: 'BatchOpsVmCleanModal',
    props: { show: { type: Boolean, default: false } },
    template: '<div />',
  }),
}));

vi.mock('naive-ui', () => ({
  useMessage: () => messageMocks,
  useDialog: () => dialogMocks,
  NModal: defineComponent({
    name: 'NModal',
    props: { show: { type: Boolean, default: false }, title: { type: String, default: '' } },
    emits: ['update:show'],
    setup(props, { slots }) {
      return () =>
        props.show
          ? h('div', { class: 'n-modal-stub' }, [h('div', { class: 'n-modal-title' }, props.title), slots.default?.()])
          : null;
    },
  }),
  NButton: defineComponent({
    name: 'NButton',
    props: { disabled: { type: Boolean, default: false }, loading: { type: Boolean, default: false } },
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
  NInput: defineComponent({
    name: 'NInput',
    props: { value: { type: [String, Number], default: '' }, type: { type: String, default: 'text' } },
    emits: ['update:value'],
    setup(props, { emit, attrs }) {
      return () => {
        const tag = props.type === 'textarea' ? 'textarea' : 'input';
        return h(tag, {
          ...attrs,
          value: props.value,
          onInput: (event: Event) => emit('update:value', (event.target as HTMLInputElement).value),
        });
      };
    },
  }),
  NCheckbox: defineComponent({
    name: 'NCheckbox',
    props: { checked: { type: Boolean, default: false } },
    emits: ['update:checked'],
    setup(props, { slots, emit, attrs }) {
      return () =>
        h('label', [
          h('input', {
            ...attrs,
            type: 'checkbox',
            checked: props.checked,
            onChange: (event: Event) => emit('update:checked', (event.target as HTMLInputElement).checked),
          }),
          slots.default?.(),
        ]);
    },
  }),
  NSelect: defineComponent({
    name: 'NSelect',
    props: {
      value: { type: [String, Number], default: '' },
      options: { type: Array as () => { label: string; value: string }[], default: () => [] },
    },
    emits: ['update:value'],
    setup(props, { emit, attrs }) {
      return () =>
        h(
          'select',
          {
            ...attrs,
            value: props.value,
            onChange: (event: Event) => emit('update:value', (event.target as HTMLSelectElement).value),
          },
          props.options.map((option) => h('option', { value: option.value }, option.label)),
        );
    },
  }),
}));

const envs: EnvRecord[] = [
  { cluster_ip: '10.0.0.1', product: 'hci', version: '6.7.0', group_info: 'A', node_count: 3 },
  { cluster_ip: '10.0.0.2', product: 'scp', version: '6.7.0', group_info: 'B', node_count: 1, arch: 'ARM' },
] as EnvRecord[];

function mountModal() {
  return mount(BatchOpsModal, { props: { show: false }, attachTo: document.body });
}

async function openModal() {
  const wrapper = mountModal();
  await wrapper.setProps({ show: true });
  await flushPromises();
  return wrapper;
}

function buttonByText(wrapper: ReturnType<typeof mountModal>, text: string) {
  const button = wrapper.findAll('button').find((item) => item.text().includes(text));
  expect(button, `按钮「${text}」`).toBeTruthy();
  return button!;
}

describe('批量操作弹窗', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.fetchEnvList.mockResolvedValue(envs);
    apiMocks.batchOpsExecute.mockResolvedValue({ success: true, total: 1, success_count: 1, results: [] });
    apiMocks.batchOpsUpload.mockResolvedValue({ success: true, total: 1, success_count: 1, results: [] });
    apiMocks.mysqlMonitorDeploy.mockResolvedValue({
      success: true,
      total: 1,
      success_count: 1,
      results: [
        {
          env_ip: '10.0.0.2',
          status: 'success',
          node_count: 1,
          nodes: [{ node_ip: '10.0.0.21', status: 'success' }],
        },
      ],
    });
  });

  it('打开时加载环境列表并展示已选计数', async () => {
    const wrapper = await openModal();
    expect(apiMocks.fetchEnvList).toHaveBeenCalledTimes(1);
    expect(wrapper.find('#bo-env-list').text()).toContain('10.0.0.1');
    expect(wrapper.find('#bo-env-list').text()).toContain('10.0.0.2');
    expect(wrapper.find('#bo-env-count').text()).toContain('已选 0 个集群 0 个节点');

    const boxes = wrapper.findAll('#bo-env-list input[type="checkbox"]');
    await boxes[0].setValue(true);
    expect(wrapper.find('#bo-env-count').text()).toContain('已选 1 个集群 1 个节点');
  });

  it('执行命令前校验环境与命令，成功后展示结果并允许中止前状态', async () => {
    const wrapper = await openModal();
    await wrapper.find('#bo-execute-btn').trigger('click');
    expect(messageMocks.error).toHaveBeenCalledWith('请先选择目标环境');

    const boxes = wrapper.findAll('#bo-env-list input[type="checkbox"]');
    await boxes[0].setValue(true);
    await wrapper.find('#bo-execute-btn').trigger('click');
    expect(messageMocks.error).toHaveBeenCalledWith('请输入命令');

    await wrapper.find('#bo-command').setValue('hostname');
    apiMocks.batchOpsExecute.mockResolvedValue({
      success: true,
      total: 1,
      success_count: 1,
      results: [{ env_ip: '10.0.0.1', status: 'success', output: 'node1' }],
    });
    await wrapper.find('#bo-execute-btn').trigger('click');
    await flushPromises();
    expect(apiMocks.batchOpsExecute).toHaveBeenCalledWith(
      { env_ips: ['10.0.0.1'], command: 'hostname', exec_target: 'controller' },
      expect.any(AbortSignal),
    );
    expect(wrapper.find('#bo-results-summary').text()).toBe('1/1 成功');
    expect(wrapper.find('#bo-results-list').text()).toContain('node1');
    expect(wrapper.find('#bo-status-10-0-0-1').text()).toBe('✓');
    expect(wrapper.find('#bo-duration-10-0-0-1').exists()).toBe(true);
    expect(wrapper.find('#bo-output-10-0-0-1').text()).toBe('node1');
    expect(messageMocks.success).toHaveBeenCalledWith('完成: 1/1 成功');
  });

  it('上传脚本校验环境/文件/远程路径并回填结果', async () => {
    const wrapper = await openModal();
    await wrapper.find('#bo-tab-upload').trigger('click');
    expect(wrapper.find('#bo-run-after').exists()).toBe(true);
    await wrapper.find('#bo-upload-btn').trigger('click');
    expect(messageMocks.error).toHaveBeenCalledWith('请先选择目标环境');

    const boxes = wrapper.findAll('#bo-upload-env-list input[type="checkbox"]');
    await boxes[0].setValue(true);
    await wrapper.find('#bo-upload-btn').trigger('click');
    expect(messageMocks.error).toHaveBeenCalledWith('请选择文件');

    const file = new File(['echo hi'], 'run.sh', { type: 'text/plain' });
    const input = wrapper.find('#bo-file-input').element as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    apiMocks.batchOpsUpload.mockResolvedValue({
      success: true,
      total: 1,
      success_count: 1,
      results: [{ env_ip: '10.0.0.1', status: 'success', upload_ok: true }],
    });
    await wrapper.find('#bo-upload-btn').trigger('click');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flushPromises();
    expect(apiMocks.batchOpsUpload).toHaveBeenCalledWith(
      expect.objectContaining({
        env_ips: ['10.0.0.1'],
        remote_path: '/tmp/',
        run_after_upload: false,
        file_name: 'run.sh',
      }),
      expect.any(AbortSignal),
    );
    expect(wrapper.find('#bo-results-list').text()).toContain('上传成功');
  });

  it('mysql 进程监控只列 ARM/C86 环境，部署前弹确认', async () => {
    const wrapper = await openModal();
    await wrapper.find('#bo-tab-mysql').trigger('click');
    const items = wrapper.findAll('#bo-mysql-env-list input[type="checkbox"]');
    expect(items).toHaveLength(1);
    expect(wrapper.find('#bo-mysql-env-list').text()).toContain('10.0.0.2');

    await items[0].setValue(true);
    expect(wrapper.find('#bo-mysql-env-count').text()).toContain('已选 1 个环境');
    await wrapper.find('#bo-mysql-deploy-btn').trigger('click');
    expect(dialogMocks.warning).toHaveBeenCalledTimes(1);
    const options = dialogMocks.warning.mock.calls[0][0] as {
      content: string;
      onPositiveClick: () => void;
    };
    expect(options.content).toContain('将向 1 个环境的每个节点');
    options.onPositiveClick();
    await flushPromises();
    expect(apiMocks.mysqlMonitorDeploy).toHaveBeenCalledWith({
      env_ips: ['10.0.0.2'],
      env_metas: [{ cluster_ip: '10.0.0.2', env_key: null, name: null, arch: 'ARM' }],
    });
    expect(wrapper.find('#bo-results-list').text()).toContain('10.0.0.2');
  });

  it('未选目标环境时 SCP 升级与残留虚拟机清理先提示并拦截', async () => {
    const wrapper = await openModal();
    await buttonByText(wrapper, 'SCP升级').trigger('click');
    expect(messageMocks.error).toHaveBeenCalledWith('请先选择目标环境');
    expect(wrapper.findComponent({ name: 'BatchOpsScpModal' }).props('show')).toBe(false);

    await buttonByText(wrapper, '残留虚拟机清理').trigger('click');
    expect(messageMocks.error).toHaveBeenCalledTimes(2);
    expect(wrapper.findComponent({ name: 'BatchOpsVmCleanModal' }).props('show')).toBe(false);

    const boxes = wrapper.findAll('#bo-env-list input[type="checkbox"]');
    await boxes[0].setValue(true);
    await buttonByText(wrapper, 'SCP升级').trigger('click');
    expect(wrapper.findComponent({ name: 'BatchOpsScpModal' }).props('show')).toBe(true);
    await buttonByText(wrapper, '残留虚拟机清理').trigger('click');
    expect(wrapper.findComponent({ name: 'BatchOpsVmCleanModal' }).props('show')).toBe(true);
  });

  it('mysql 架构快捷选择按并集追加选中环境', async () => {
    apiMocks.fetchEnvList.mockResolvedValue([
      ...envs,
      {
        cluster_ip: '10.0.0.3',
        product: 'hci',
        version: '6.7.0',
        group_info: 'C',
        node_count: 2,
        arch: 'x86_64',
      },
    ]);
    const wrapper = await openModal();
    await wrapper.find('#bo-tab-mysql').trigger('click');
    expect(wrapper.findAll('#bo-mysql-env-list input[type="checkbox"]')).toHaveLength(2);

    await buttonByText(wrapper, '选 ARM').trigger('click');
    expect(wrapper.find('#bo-mysql-env-count').text()).toContain('已选 1 个环境');
    await buttonByText(wrapper, '选 C86').trigger('click');
    expect(wrapper.find('#bo-mysql-env-count').text()).toContain('已选 2 个环境');
    const boxes = wrapper.findAll('#bo-mysql-env-list input[type="checkbox"]');
    expect(boxes.every((box) => (box.element as HTMLInputElement).checked)).toBe(true);
  });
});
