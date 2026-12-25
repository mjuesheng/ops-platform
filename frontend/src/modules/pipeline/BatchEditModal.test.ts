import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import {
  batchEditPipelines,
  getCrhPipelineTree,
  getCrhProductTree,
  getPipelineCrhTimedTasks,
  getPipelineExecutors,
} from '../../api/pipeline';
import BatchEditModal from './BatchEditModal.vue';
import type { SuiteRow } from './pipelineSuiteModel';

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');

  const NModal = defineComponent({
    name: 'NModal',
    props: {
      show: Boolean,
      preset: String,
      maskClosable: Boolean,
    },
    emits: ['update:show'],
    setup(props, { slots }) {
      return () => (props.show ? h('div', { class: 'n-modal', role: 'dialog' }, slots.default?.()) : null);
    },
  });

  const NButton = defineComponent({
    name: 'NButton',
    props: {
      disabled: Boolean,
      loading: Boolean,
      type: String,
      size: String,
      secondary: Boolean,
      quaternary: Boolean,
    },
    emits: ['click'],
    setup(props, { attrs, slots, emit }) {
      return () =>
        h(
          'button',
          {
            ...attrs,
            type: 'button',
            disabled: props.disabled || props.loading,
            onClick: (event: MouseEvent) => emit('click', event),
          },
          slots.default?.(),
        );
    },
  });

  const NInput = defineComponent({
    name: 'NInput',
    inheritAttrs: false,
    props: {
      value: { type: String, default: '' },
      placeholder: { type: String, default: '' },
    },
    emits: ['update:value'],
    setup(props, { attrs, emit }) {
      return () =>
        h('input', {
          ...attrs,
          value: props.value,
          placeholder: props.placeholder,
          onInput: (event: Event) => emit('update:value', (event.target as HTMLInputElement).value),
        });
    },
  });

  const NInputNumber = defineComponent({
    name: 'NInputNumber',
    props: { value: { type: Number, default: 0 } },
    emits: ['update:value'],
    setup(props, { attrs, emit }) {
      return () =>
        h('input', {
          ...attrs,
          type: 'number',
          value: props.value,
          onInput: (event: Event) =>
            emit('update:value', Number((event.target as HTMLInputElement).value)),
        });
    },
  });

  const NRadioGroup = defineComponent({
    name: 'NRadioGroup',
    props: { value: { type: String, default: '' } },
    emits: ['update:value'],
    setup(_, { slots }) {
      return () => h('div', { class: 'n-radio-group' }, slots.default?.());
    },
  });

  const NRadio = defineComponent({
    name: 'NRadio',
    props: { value: { type: String, default: '' } },
    setup(_, { slots }) {
      return () => h('label', { class: 'n-radio' }, slots.default?.());
    },
  });

  const NSelect = defineComponent({
    name: 'NSelect',
    inheritAttrs: false,
    props: {
      value: { type: [String, Number], default: '' },
      options: { type: Array, default: () => [] },
      placeholder: String,
    },
    emits: ['update:value'],
    setup(props, { attrs, emit }) {
      return () =>
        h(
          'select',
          {
            ...attrs,
            class: 'n-select',
            value: props.value,
            onChange: (event: Event) =>
              emit('update:value', (event.target as HTMLSelectElement).value),
          },
          (props.options as Array<{ label: string; value: string }>).map((option) =>
            h(
              'option',
              { key: option.value, value: option.value, selected: option.value === props.value },
              option.label,
            ),
          ),
        );
    },
  });

  return { NButton, NInput, NInputNumber, NModal, NRadio, NRadioGroup, NSelect };
});

vi.mock('../../api/pipeline', () => ({
  batchEditPipelines: vi.fn(),
  batchMovePipelines: vi.fn(),
  getCrhPipelineTree: vi.fn(),
  getCrhProductTree: vi.fn(),
  getPipelineCrhTimedTasks: vi.fn(),
  getPipelineExecutors: vi.fn(),
}));

const mockGetTree = vi.mocked(getCrhPipelineTree);
const mockGetProductTree = vi.mocked(getCrhProductTree);
const mockGetTimed = vi.mocked(getPipelineCrhTimedTasks);
const mockBatchEdit = vi.mocked(batchEditPipelines);
const mockGetExecutors = vi.mocked(getPipelineExecutors);

const toastMock = vi.fn();

interface TestGlobals {
  showToast?: (message: string, type?: string) => void;
}
const globalWindow = window as unknown as TestGlobals;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function button(wrapper: VueWrapper, text: string) {
  const found = wrapper.findAll('button').find((item) => item.text().trim() === text);
  expect(found, `按钮「${text}」应存在`).toBeTruthy();
  return found!;
}

const SceneTimedTaskStub = {
  name: 'SceneTimedTaskCard',
  props: ['task', 'index'],
  template: '<div class="timed-stub">{{ task.repo_url }}|{{ task.trigger_time }}</div>',
};

const P1_ROW = { id: 'p1', pipeline_id: 'p1', timed_tasks: [] };
const P2_ROW = { id: 'p2', pipeline_id: 'p2', timed_tasks: [] };

const PRODUCT_TREE = {
  code: 0,
  data: [
    { name: 'HCI', versions: ['8.0.0'] },
    { name: 'SCP', versions: ['6.0.0'] },
  ],
};

function crhTask(repo: string): Record<string, unknown> {
  return {
    id: `${repo}-id`,
    repo_url: repo,
    branch: 'master',
    is_active: true,
    variables: [],
    trigger_datetime: {
      trigger_date: [1, 2, 3, 4, 5],
      trigger_time: '01:02:03',
    },
  };
}

function mountModal(rows: Array<Record<string, unknown>>, selectedIds: string[]): VueWrapper {
  return mount(BatchEditModal, {
    props: {
      show: true,
      rows: rows as unknown as SuiteRow[],
      selectedIds,
    },
    global: {
      stubs: { SceneTimedTaskCard: SceneTimedTaskStub },
    },
  });
}

async function openMoveForm(wrapper: VueWrapper): Promise<void> {
  await button(wrapper, '移动流水线路径').trigger('click');
  await flushPromises();
}

beforeEach(() => {
  vi.resetAllMocks();
  mockGetProductTree.mockResolvedValue(PRODUCT_TREE);
  document.cookie = 'crh_token=tok';
  document.cookie = 'crh_authorization=auth';
  globalWindow.showToast = toastMock;
});

afterEach(() => {
  document.cookie = 'crh_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  document.cookie = 'crh_authorization=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  delete globalWindow.showToast;
});

describe('BatchEditModal · 定时任务加载竞态', () => {
  it('切换流水线重开后，旧流水线的慢响应不覆盖当前任务', async () => {
    const p1 = deferred<Record<string, unknown>>();
    const p2 = deferred<Record<string, unknown>>();
    mockGetTimed.mockReturnValueOnce(p1.promise).mockReturnValueOnce(p2.promise);

    const wrapper = mountModal([P1_ROW], ['p1']);
    await button(wrapper, '修改定时任务').trigger('click');
    expect(mockGetTimed).toHaveBeenCalledTimes(1);
    expect(mockGetTimed.mock.calls[0][0]).toBe('p1');
    expect(mockGetTimed.mock.calls[0][1]).toMatchObject({
      'x-crh-token': 'tok',
      'x-crh-auth': 'auth',
    });

    await wrapper.setProps({ show: false });
    await wrapper.setProps({ show: true, rows: [P2_ROW] as never, selectedIds: ['p2'] });
    await flushPromises();
    await button(wrapper, '修改定时任务').trigger('click');
    expect(mockGetTimed).toHaveBeenCalledTimes(2);
    expect(mockGetTimed.mock.calls[1][0]).toBe('p2');

    p2.resolve({ data: { timed_tasks: [crhTask('repo-p2')] } });
    await flushPromises();
    expect(wrapper.find('.timed-stub').text()).toBe('repo-p2|01:02:03');

    p1.resolve({ data: { timed_tasks: [crhTask('repo-p1')] } });
    await flushPromises();
    expect(wrapper.find('.timed-stub').text()).toBe('repo-p2|01:02:03');
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('切换流水线后旧定时任务请求失败不弹错误提示', async () => {
    const p1 = deferred<Record<string, unknown>>();
    mockGetTimed
      .mockReturnValueOnce(p1.promise)
      .mockResolvedValueOnce({ data: { timed_tasks: [crhTask('repo-p2')] } });

    const wrapper = mountModal([P1_ROW], ['p1']);
    await button(wrapper, '修改定时任务').trigger('click');

    await wrapper.setProps({ show: false });
    await wrapper.setProps({ show: true, rows: [P2_ROW] as never, selectedIds: ['p2'] });
    await flushPromises();
    await button(wrapper, '修改定时任务').trigger('click');
    await flushPromises();
    expect(wrapper.find('.timed-stub').text()).toBe('repo-p2|01:02:03');

    p1.reject(new Error('网络断开'));
    await flushPromises();
    expect(wrapper.find('.timed-stub').text()).toBe('repo-p2|01:02:03');
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('定时任务加载失败时提示错误并保留本地缓存/默认任务', async () => {
    mockGetTimed.mockRejectedValueOnce(new Error('网络断开'));

    const wrapper = mountModal([P1_ROW], ['p1']);
    await button(wrapper, '修改定时任务').trigger('click');
    await flushPromises();

    expect(toastMock).toHaveBeenCalledWith(
      '定时任务加载失败，当前显示本地缓存/默认任务：网络断开',
      'error',
    );
    expect(wrapper.find('.timed-stub').exists()).toBe(true);
  });
});

describe('BatchEditModal · 移动路径目录树竞态', () => {
  it('切换目标产品后旧目录树响应不覆盖新树且旧请求被取消', async () => {
    const treeA = deferred<Record<string, unknown>>();
    const treeB = deferred<Record<string, unknown>>();
    mockGetTree.mockReturnValueOnce(treeA.promise).mockReturnValueOnce(treeB.promise);

    const wrapper = mountModal([P1_ROW], ['p1']);
    await openMoveForm(wrapper);

    expect(mockGetTree).toHaveBeenCalledTimes(1);
    expect(mockGetTree.mock.calls[0][0]).toBe('HCI');
    expect(mockGetTree.mock.calls[0][1]).toBe('8.0.0');
    const firstSignal = mockGetTree.mock.calls[0][2];
    expect(firstSignal).toBeInstanceOf(AbortSignal);

    const selects = wrapper.findAll('select');
    expect(selects).toHaveLength(2);
    await selects[0].setValue('SCP');
    await flushPromises();

    expect(mockGetTree).toHaveBeenCalledTimes(2);
    expect(mockGetTree.mock.calls[1][0]).toBe('SCP');
    expect(mockGetTree.mock.calls[1][1]).toBe('6.0.0');
    expect(firstSignal?.aborted).toBe(true);

    treeB.resolve({ data: [{ id: 'scp', name: 'scp-root', leaf: true }] });
    await flushPromises();
    expect(wrapper.findAll('.batch-move-node-name').map((item) => item.text())).toEqual(['scp-root']);

    treeA.resolve({ data: [{ id: 'hci', name: 'hci-root', leaf: true }] });
    await flushPromises();
    expect(wrapper.findAll('.batch-move-node-name').map((item) => item.text())).toEqual(['scp-root']);
    expect(wrapper.find('.batch-move-error').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('加载中...');
  });

  it('旧目录树请求失败不覆盖新树也不显示错误', async () => {
    const treeA = deferred<Record<string, unknown>>();
    mockGetTree
      .mockReturnValueOnce(treeA.promise)
      .mockResolvedValueOnce({ data: [{ id: 'scp', name: 'scp-root', leaf: true }] });

    const wrapper = mountModal([P1_ROW], ['p1']);
    await openMoveForm(wrapper);

    const selects = wrapper.findAll('select');
    await selects[0].setValue('SCP');
    await flushPromises();
    expect(wrapper.findAll('.batch-move-node-name').map((item) => item.text())).toEqual(['scp-root']);

    treeA.reject(new Error('网络断开'));
    await flushPromises();
    expect(wrapper.findAll('.batch-move-node-name').map((item) => item.text())).toEqual(['scp-root']);
    expect(wrapper.find('.batch-move-error').exists()).toBe(false);
  });

  it('卸载组件时取消在途的目录树请求', async () => {
    const treeA = deferred<Record<string, unknown>>();
    mockGetTree.mockReturnValueOnce(treeA.promise);

    const wrapper = mountModal([P1_ROW], ['p1']);
    await openMoveForm(wrapper);
    expect(mockGetTree).toHaveBeenCalledTimes(1);
    const signal = mockGetTree.mock.calls[0][2];
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    wrapper.unmount();
    expect(signal?.aborted).toBe(true);
  });
});

describe('BatchEditModal · 提交失效与执行机竞态', () => {
  it('关闭弹窗后在途提交结果被丢弃，重开可再次提交', async () => {
    const first = deferred<Record<string, unknown>>();
    const second = deferred<Record<string, unknown>>();
    mockBatchEdit.mockReturnValueOnce(first.promise as never).mockReturnValueOnce(second.promise as never);

    const wrapper = mountModal([P1_ROW], ['p1']);
    await button(wrapper, '批量修改并发数').trigger('click');
    await button(wrapper, '提交').trigger('click');
    expect(mockBatchEdit).toHaveBeenCalledTimes(1);
    expect(button(wrapper, '提交中...').attributes('disabled')).toBeDefined();

    await wrapper.setProps({ show: false });
    await wrapper.setProps({ show: true });
    await button(wrapper, '批量修改并发数').trigger('click');
    await button(wrapper, '提交').trigger('click');
    expect(mockBatchEdit).toHaveBeenCalledTimes(2);

    first.resolve({ success: [{ name: 'A' }], failed: [] });
    await flushPromises();
    expect(toastMock).not.toHaveBeenCalled();

    second.resolve({ success: [{ name: 'A' }], failed: [] });
    await flushPromises();
    expect(toastMock).toHaveBeenCalledTimes(1);
  });

  it('旧的执行机标签查询结果不覆盖新结果', async () => {
    const first = deferred<Record<string, unknown>>();
    const second = deferred<Record<string, unknown>>();
    mockGetExecutors.mockReturnValueOnce(first.promise as never).mockReturnValueOnce(second.promise as never);

    const wrapper = mountModal([P1_ROW], ['p1']);
    await button(wrapper, '修改执行机标签').trigger('click');
    expect(mockGetExecutors).toHaveBeenCalledTimes(1);
    await button(wrapper, '查询').trigger('click');
    expect(mockGetExecutors).toHaveBeenCalledTimes(2);

    second.resolve({ success: true, data: [{ label: '标签B', node: [1, 2] }] });
    await flushPromises();
    expect(wrapper.find('.batch-edit-note').text()).toBe('共 1 个执行机标签');
    expect(wrapper.find('select').text()).toContain('标签B (2 节点)');

    first.resolve({ success: true, data: [{ label: '标签A', node: [1] }] });
    await flushPromises();
    expect(wrapper.find('.batch-edit-note').text()).toBe('共 1 个执行机标签');
    expect(wrapper.find('select').text()).toContain('标签B (2 节点)');
    expect(wrapper.find('select').text()).not.toContain('标签A');
  });
});
