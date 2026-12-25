import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { batchMarkFailures, getFailureCrhOptions } from '../../api/pipeline';
import BatchClassifyModal from './BatchClassifyModal.vue';
import type { FailureRow } from './pipelineAnalysisModel';

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');

  const NModal = defineComponent({
    name: 'NModal',
    props: {
      show: Boolean,
      preset: String,
      title: String,
    },
    emits: ['update:show'],
    setup(props, { slots, emit }) {
      return () =>
        props.show
          ? h('div', { class: 'n-modal', role: 'dialog' }, [
              h(
                'button',
                { class: 'n-modal-close', type: 'button', onClick: () => emit('update:show', false) },
                'x',
              ),
              slots.default?.(),
            ])
          : null;
    },
  });

  const NButton = defineComponent({
    name: 'NButton',
    props: {
      disabled: Boolean,
      loading: Boolean,
      type: String,
      size: String,
    },
    emits: ['click'],
    setup(props, { slots, emit }) {
      return () =>
        h(
          'button',
          {
            type: 'button',
            disabled: props.disabled || props.loading,
            onClick: (event: MouseEvent) => emit('click', event),
          },
          slots.default?.(),
        );
    },
  });

  return { NButton, NModal };
});

vi.mock('../../api/pipeline', () => ({
  batchMarkFailures: vi.fn(),
  getFailureCrhOptions: vi.fn(),
}));

const mockBatchMarkFailures = vi.mocked(batchMarkFailures);
const mockGetOptions = vi.mocked(getFailureCrhOptions);

const toastMock = vi.fn();

const OPTIONS: Record<string, unknown> = {
  test_result_options: [{ value: 'auto_failed', label: '自动化失败' }],
  handle_result_options: [{ value: 'handled', label: '已处理' }],
  fail_reason_options: [{ value: 'product_bug', label: '产品缺陷' }],
  blocked_reason_options: [{ value: 'env', label: '环境' }],
};

function rowsOf(count: number): FailureRow[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    failure_reason: `失败原因${index + 1}`,
  })) as unknown as FailureRow[];
}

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
  const found = wrapper.findAll('button').find((item) => item.text() === text);
  expect(found, `按钮「${text}」应存在`).toBeTruthy();
  return found!;
}

async function mountOpenModal(rows = rowsOf(2)): Promise<VueWrapper> {
  const wrapper = mount(BatchClassifyModal, { props: { show: false, rows } });
  await wrapper.setProps({ show: true });
  await flushPromises();
  return wrapper;
}

async function fillForm(wrapper: VueWrapper): Promise<void> {
  await wrapper.find('#batch-classify-failed-reason').setValue('product_bug');
  await wrapper.find('#batch-classify-handle-result').setValue('handled');
}

beforeEach(() => {
  vi.resetAllMocks();
  mockGetOptions.mockResolvedValue(OPTIONS);
  mockBatchMarkFailures.mockResolvedValue({ updated: 2 });
  globalWindow.showToast = toastMock;
});

afterEach(() => {
  delete globalWindow.showToast;
});

describe('BatchClassifyModal · 在途提交失效与行数', () => {
  it('关闭后重开弹窗，旧提交成功响应被丢弃且不关闭新会话', async () => {
    const pending = deferred<{ updated?: number }>();
    mockBatchMarkFailures.mockReturnValueOnce(pending.promise);
    const wrapper = await mountOpenModal();
    await fillForm(wrapper);
    await button(wrapper, '提交').trigger('click');
    expect(mockBatchMarkFailures).toHaveBeenCalledTimes(1);

    await wrapper.setProps({ show: false });
    await flushPromises();
    await wrapper.setProps({ show: true });
    await flushPromises();

    expect(button(wrapper, '提交').attributes('disabled')).toBeUndefined();

    pending.resolve({ updated: 2 });
    await flushPromises();

    expect(toastMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('submitted')).toBeUndefined();
    expect(wrapper.emitted('update:show')).toBeUndefined();
  });

  it('关闭后重开弹窗，旧提交失败响应不弹错误提示', async () => {
    const pending = deferred<{ updated?: number }>();
    mockBatchMarkFailures.mockReturnValueOnce(pending.promise);
    const wrapper = await mountOpenModal();
    await fillForm(wrapper);
    await button(wrapper, '提交').trigger('click');

    await wrapper.setProps({ show: false });
    await flushPromises();
    await wrapper.setProps({ show: true });
    await flushPromises();

    pending.reject(new Error('网络断开'));
    await flushPromises();

    expect(toastMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('submitted')).toBeUndefined();
  });

  it('提交中关闭后重开，新会话可立即再次提交', async () => {
    const pending = deferred<{ updated?: number }>();
    mockBatchMarkFailures.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ updated: 1 });
    const wrapper = await mountOpenModal();
    await fillForm(wrapper);
    await button(wrapper, '提交').trigger('click');
    expect(mockBatchMarkFailures).toHaveBeenCalledTimes(1);

    await wrapper.setProps({ show: false });
    await flushPromises();
    await wrapper.setProps({ show: true });
    await flushPromises();
    await fillForm(wrapper);
    await button(wrapper, '提交').trigger('click');
    await flushPromises();

    expect(mockBatchMarkFailures).toHaveBeenCalledTimes(2);
    expect(wrapper.emitted('submitted')).toEqual([[1]]);
    expect(toastMock).toHaveBeenCalledWith('批量分类完成，更新 1 条（精确匹配勾选的 2 条）', 'success');
  });

  it('提交期间行数变化时，成功提示仍使用提交时的行数', async () => {
    const pending = deferred<{ updated?: number }>();
    mockBatchMarkFailures.mockReturnValueOnce(pending.promise);
    const wrapper = await mountOpenModal(rowsOf(2));
    await fillForm(wrapper);
    await button(wrapper, '提交').trigger('click');

    await wrapper.setProps({ rows: rowsOf(3) });
    pending.resolve({ updated: 2 });
    await flushPromises();

    expect(toastMock).toHaveBeenCalledWith('批量分类完成，更新 2 条（精确匹配勾选的 2 条）', 'success');
    expect(wrapper.emitted('submitted')).toEqual([[2]]);
  });

  it('切换测试结果时清理关联字段，不把旧失败分类/处理结果写入载荷', async () => {
    mockGetOptions.mockResolvedValueOnce({
      ...OPTIONS,
      test_result_options: [
        { value: 'auto_failed', label: '自动化失败' },
        { value: 'block', label: '阻塞' },
      ],
    });
    const wrapper = await mountOpenModal();
    await fillForm(wrapper);
    await wrapper
      .find('input[type="radio"][name="batch-classify-test-result"][value="block"]')
      .setValue(true);
    await wrapper.find('#batch-classify-blocked-reason').setValue('env');
    await button(wrapper, '提交').trigger('click');
    await flushPromises();

    const payload = mockBatchMarkFailures.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload.test_result).toBe('block');
    expect(payload.test_result_detail).toEqual({
      failed_reason: '',
      failed_reason_detail: {},
      blocked_reason: 'env',
      blocked_reason_detail: '',
    });
    expect(payload.handle_result).toBe('unhandle');
  });

  it('从阻塞切回自动化失败时清空阻塞原因并重置处理结果', async () => {
    mockGetOptions.mockResolvedValueOnce({
      ...OPTIONS,
      test_result_options: [
        { value: 'auto_failed', label: '自动化失败' },
        { value: 'block', label: '阻塞' },
      ],
    });
    const wrapper = await mountOpenModal();
    await wrapper
      .find('input[type="radio"][name="batch-classify-test-result"][value="block"]')
      .setValue(true);
    await wrapper.find('#batch-classify-blocked-reason').setValue('env');
    await wrapper
      .find('input[type="radio"][name="batch-classify-test-result"][value="auto_failed"]')
      .setValue(true);
    await fillForm(wrapper);
    await button(wrapper, '提交').trigger('click');
    await flushPromises();

    const payload = mockBatchMarkFailures.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload.test_result).toBe('auto_failed');
    expect(payload.test_result_detail).toEqual({
      failed_reason: 'product_bug',
      failed_reason_detail: {},
      blocked_reason: '',
      blocked_reason_detail: '',
    });
    expect(payload.handle_result).toBe('handled');
  });
});
