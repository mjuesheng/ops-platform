import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { getFailureCrhOptions, updateFailure } from '../../api/pipeline';
import PipelineClassifyModal from './PipelineClassifyModal.vue';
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
  getFailureCrhOptions: vi.fn(),
  updateFailure: vi.fn(),
}));

const mockGetOptions = vi.mocked(getFailureCrhOptions);
const mockUpdateFailure = vi.mocked(updateFailure);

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

function rowOf(id: number, desc: string): FailureRow {
  return {
    id,
    test_result: 'auto_failed',
    test_result_detail: {
      failed_reason: 'product_bug',
      failed_reason_detail: {},
    },
    handle_result: 'handled',
    result_desc: desc,
  } as unknown as FailureRow;
}

function button(wrapper: VueWrapper, text: string) {
  const found = wrapper.findAll('button').find((item) => item.text().trim() === text);
  expect(found, `按钮「${text}」应存在`).toBeTruthy();
  return found!;
}

async function mountOpenModal(): Promise<VueWrapper> {
  const wrapper = mount(PipelineClassifyModal, {
    props: {
      show: false,
      failureId: '10',
      row: rowOf(10, '记录A'),
      failureType: '',
    },
  });
  await wrapper.setProps({ show: true });
  await flushPromises();
  return wrapper;
}

async function openRecord(wrapper: VueWrapper, id: string, row: FailureRow): Promise<void> {
  await wrapper.setProps({ show: false });
  await flushPromises();
  await wrapper.setProps({ show: true, failureId: id, row });
  await flushPromises();
}

beforeEach(() => {
  vi.resetAllMocks();
  mockGetOptions.mockResolvedValue({});
  mockUpdateFailure.mockResolvedValue({ success: true });
  globalWindow.showToast = toastMock;
});

afterEach(() => {
  delete globalWindow.showToast;
});

describe('PipelineClassifyModal · 在途保存失效', () => {
  it('保存中取消并打开另一条记录，旧成功响应不关闭新弹窗也不提示', async () => {
    const pending = deferred<Record<string, unknown>>();
    mockUpdateFailure.mockReturnValueOnce(pending.promise);
    const wrapper = await mountOpenModal();
    await button(wrapper, '保存').trigger('click');
    expect(mockUpdateFailure).toHaveBeenCalledTimes(1);
    expect(mockUpdateFailure.mock.calls[0][0]).toBe('10');
    expect(button(wrapper, '保存').attributes('disabled')).toBeDefined();

    (wrapper.vm as unknown as { close: () => void }).close();
    await flushPromises();
    expect(wrapper.emitted('update:show')).toEqual([[false]]);

    await openRecord(wrapper, '20', rowOf(20, '记录B'));
    expect(button(wrapper, '保存').attributes('disabled')).toBeUndefined();

    pending.resolve({ success: true });
    await flushPromises();

    expect(toastMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('saved')).toBeUndefined();
    expect(wrapper.emitted('update:show')).toEqual([[false]]);
  });

  it('通过弹窗关闭按钮关闭后，旧保存响应同样失效', async () => {
    const pending = deferred<Record<string, unknown>>();
    mockUpdateFailure.mockReturnValueOnce(pending.promise);
    const wrapper = await mountOpenModal();
    await button(wrapper, '保存').trigger('click');

    await wrapper.find('.n-modal-close').trigger('click');
    expect(wrapper.emitted('update:show')).toEqual([[false]]);

    await openRecord(wrapper, '20', rowOf(20, '记录B'));
    expect(button(wrapper, '保存').attributes('disabled')).toBeUndefined();

    pending.resolve({ success: true });
    await flushPromises();

    expect(toastMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('saved')).toBeUndefined();
    expect(wrapper.emitted('update:show')).toEqual([[false]]);
  });

  it('关闭后重开，saving 被清除且可立即保存新记录', async () => {
    const pending = deferred<Record<string, unknown>>();
    mockUpdateFailure
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ success: true });
    const wrapper = await mountOpenModal();
    await button(wrapper, '保存').trigger('click');

    (wrapper.vm as unknown as { close: () => void }).close();
    await flushPromises();
    expect(button(wrapper, '保存').attributes('disabled')).toBeUndefined();

    await openRecord(wrapper, '20', rowOf(20, '记录B'));
    await button(wrapper, '保存').trigger('click');
    await flushPromises();

    expect(mockUpdateFailure).toHaveBeenCalledTimes(2);
    expect(mockUpdateFailure.mock.calls[1][0]).toBe('20');
    expect(wrapper.emitted('saved')).toEqual([[]]);
    expect(toastMock).toHaveBeenCalledWith('分类已更新', 'success');
    expect(wrapper.emitted('update:show')).toEqual([[false], [false]]);
  });

  it('切换记录后旧保存失败响应不弹错误提示', async () => {
    const pending = deferred<Record<string, unknown>>();
    mockUpdateFailure.mockReturnValueOnce(pending.promise);
    const wrapper = await mountOpenModal();
    await button(wrapper, '保存').trigger('click');

    (wrapper.vm as unknown as { close: () => void }).close();
    await flushPromises();
    await openRecord(wrapper, '20', rowOf(20, '记录B'));

    pending.reject(new Error('网络断开'));
    await flushPromises();

    expect(mockUpdateFailure).toHaveBeenCalledTimes(1);
    expect(toastMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('saved')).toBeUndefined();
  });

  it('保存成功时正常提示、触发事件并关闭弹窗', async () => {
    mockUpdateFailure.mockResolvedValueOnce({ success: true });
    const wrapper = await mountOpenModal();
    await button(wrapper, '保存').trigger('click');
    await flushPromises();

    expect(mockUpdateFailure).toHaveBeenCalledTimes(1);
    expect(mockUpdateFailure.mock.calls[0][0]).toBe('10');
    expect(toastMock).toHaveBeenCalledWith('分类已更新', 'success');
    expect(wrapper.emitted('saved')).toEqual([[]]);
    expect(wrapper.emitted('update:show')).toEqual([[false]]);
  });

  it('阻塞原因 BugID 可单独移除，其余明细保留', async () => {
    mockGetOptions.mockResolvedValue({
      blocked_reason_options: [{ value: 'blocked', label: '阻塞', subType: 'tagInput' }],
    });
    const row = {
      id: 11,
      test_result: 'block',
      test_result_detail: {
        blocked_reason: 'blocked',
        blocked_reason_detail: { product_bug: ['BUG-1', 'BUG-2'], blocked: 'x' },
      },
      handle_result: 'handled',
      result_desc: '记录B',
    } as unknown as FailureRow;
    const wrapper = await mountOpenModal();
    await openRecord(wrapper, '11', row);
    const chipTexts = () =>
      wrapper.findAll('.classify-chip').map((c) => c.text().replace(/\s+/g, ''));
    expect(chipTexts()).toEqual(['BUG-1✕', 'BUG-2✕']);
    expect(wrapper.findAll('.classify-chip-remove')[0].attributes('aria-label')).toBe('移除BugID');

    await wrapper.findAll('.classify-chip-remove')[0].trigger('click');
    expect(chipTexts()).toEqual(['BUG-2✕']);
  });
});
