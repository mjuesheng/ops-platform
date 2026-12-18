import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const messageMock = vi.hoisted(() => ({
  warning: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { createNaiveUiMock } = await import('./leakTestHelpers');
  return createNaiveUiMock(messageMock);
});

vi.mock('../../api/monitor', () => ({
  addLeakKnownAnnotation: vi.fn(),
}));

import LeakKnownEditModal from './LeakKnownEditModal.vue';
import { addLeakKnownAnnotation } from '../../api/monitor';
import type { CodeResult } from '../../api/monitor';

const mockAdd = vi.mocked(addLeakKnownAnnotation);

beforeEach(() => {
  vi.clearAllMocks();
  mockAdd.mockResolvedValue({ code: 0 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function openModal(props: { process?: string; reason?: string; tdId?: string } = {}) {
  const wrapper = mount(LeakKnownEditModal, {
    props: {
      show: false,
      process: 'G2H',
      reason: '已知原因',
      tdId: 'TD-1',
      ...props,
    },
  });
  await wrapper.setProps({ show: true });
  await flushPromises();
  return wrapper;
}

describe('LeakKnownEditModal · 标注编辑弹窗', () => {
  it('打开时按传入属性填充输入并渲染弹窗锚点', async () => {
    const w = await openModal();
    expect(w.find('#leak-known-edit-modal').exists()).toBe(true);
    expect(w.find('.n-modal-title').text()).toBe('标注为已知泄露');
    expect((w.find('#leak-known-edit-pattern').element as HTMLInputElement).value).toBe('G2H');
    expect((w.find('#leak-known-edit-reason').element as HTMLInputElement).value).toBe('已知原因');
    expect((w.find('#leak-known-edit-tdid').element as HTMLInputElement).value).toBe('TD-1');
  });

  it('保存成功调用接口（trim 后）并触发 saved 事件', async () => {
    const w = await openModal();
    await w.find('#leak-known-edit-pattern').setValue('  G2H  ');
    await w.find('#leak-known-edit-reason').setValue(' 新原因 ');
    await w.find('#leak-known-edit-tdid').setValue(' TD-2 ');

    const saveBtn = w.findAll('button').find((b) => b.text() === '保存');
    expect(saveBtn).toBeTruthy();
    await saveBtn!.trigger('click');
    await flushPromises();

    expect(mockAdd).toHaveBeenCalledWith('G2H', '新原因', 'TD-2');
    expect(w.emitted('saved')).toEqual([
      [{ process: 'G2H', reason: '新原因', tdId: 'TD-2' }],
    ]);
  });

  it('进程名为空时阻止保存并提示', async () => {
    const w = await openModal({ process: '   ' });
    const saveBtn = w.findAll('button').find((b) => b.text() === '保存');
    await saveBtn!.trigger('click');
    await flushPromises();

    expect(messageMock.warning).toHaveBeenCalledWith('进程名为空，无法标注');
    expect(mockAdd).not.toHaveBeenCalled();
    expect(w.emitted('saved')).toBeUndefined();
  });

  it('接口返回失败或抛异常时提示错误且不触发 saved', async () => {
    mockAdd.mockResolvedValueOnce({ code: -1, msg: '保存失败' });
    mockAdd.mockRejectedValueOnce(new Error('网络断开'));
    const w = await openModal();
    const saveBtn = w.findAll('button').find((b) => b.text() === '保存');

    await saveBtn!.trigger('click');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('标注失败: 保存失败');
    expect(w.emitted('saved')).toBeUndefined();

    await saveBtn!.trigger('click');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('标注失败: 网络断开');
    expect(w.emitted('saved')).toBeUndefined();
    expect(messageMock.warning).not.toHaveBeenCalled();
  });

  it('保存进行中重复点击只发起一次请求', async () => {
    let resolveAdd: ((value: CodeResult<Record<string, unknown>>) => void) | undefined;
    mockAdd.mockReturnValue(
      new Promise((resolve) => {
        resolveAdd = resolve;
      }),
    );
    const w = await openModal();
    const saveBtn = w.findAll('button').find((b) => b.text() === '保存');

    await saveBtn!.trigger('click');
    await saveBtn!.trigger('click');
    await flushPromises();
    expect(mockAdd).toHaveBeenCalledTimes(1);

    resolveAdd?.({ code: 0 });
    await flushPromises();
    expect(w.emitted('saved')).toEqual([
      [{ process: 'G2H', reason: '已知原因', tdId: 'TD-1' }],
    ]);
  });

  it('点击取消通过 update:show 关闭弹窗', async () => {
    const w = await openModal();
    const cancelBtn = w.findAll('button').find((b) => b.text() === '取消');
    expect(cancelBtn).toBeTruthy();
    await cancelBtn!.trigger('click');
    await flushPromises();
    expect(w.emitted('update:show')).toEqual([[false]]);
  });

  it('关闭后重新打开按最新属性重新填充', async () => {
    const w = await openModal();
    await w.setProps({ show: false });
    await w.setProps({ process: 'new-proc', reason: '新原因', tdId: 'TD-9' });
    await w.setProps({ show: true });
    await flushPromises();
    expect((w.find('#leak-known-edit-pattern').element as HTMLInputElement).value).toBe('new-proc');
    expect((w.find('#leak-known-edit-reason').element as HTMLInputElement).value).toBe('新原因');
    expect((w.find('#leak-known-edit-tdid').element as HTMLInputElement).value).toBe('TD-9');
  });
});
