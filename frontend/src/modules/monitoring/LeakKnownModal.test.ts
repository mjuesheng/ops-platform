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
  getLeakKnownAnnotations: vi.fn(),
  getAllPrometheusProcesses: vi.fn(),
  addLeakKnownAnnotation: vi.fn(),
  removeLeakKnownAnnotation: vi.fn(),
}));

import LeakKnownModal from './LeakKnownModal.vue';
import {
  addLeakKnownAnnotation,
  getAllPrometheusProcesses,
  getLeakKnownAnnotations,
  removeLeakKnownAnnotation,
} from '../../api/monitor';
import type { CodeResult, LeakKnownItem } from '../../api/monitor';

const mockGetList = vi.mocked(getLeakKnownAnnotations);
const mockGetProcesses = vi.mocked(getAllPrometheusProcesses);
const mockAdd = vi.mocked(addLeakKnownAnnotation);
const mockRemove = vi.mocked(removeLeakKnownAnnotation);

const KNOWN_ITEMS: LeakKnownItem[] = [
  { pattern: 'G2H', reason: '已知原因', td_id: 'TD-1', updated_at: '2026-01-02 03:04:05' },
  { pattern: 'node_exporter', updated_at: '2026-02-03 04:05:06' },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockGetList.mockResolvedValue({ code: 0, data: [] });
  mockGetProcesses.mockResolvedValue({ code: 0, data: ['G2H', 'node_exporter'] });
  mockAdd.mockResolvedValue({ code: 0 });
  mockRemove.mockResolvedValue({ code: 0 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function openModal() {
  const wrapper = mount(LeakKnownModal, { props: { show: false } });
  await wrapper.setProps({ show: true });
  await flushPromises();
  return wrapper;
}

function addButton(wrapper: Awaited<ReturnType<typeof openModal>>) {
  const btn = wrapper.findAll('button').find((b) => b.text().includes('添加标注'));
  expect(btn).toBeTruthy();
  return btn!;
}

function suggestDisplay(wrapper: Awaited<ReturnType<typeof openModal>>): string {
  return (wrapper.find('#leak-known-suggest').element as HTMLElement).style.display;
}

describe('LeakKnownModal · 打开与列表', () => {
  it('打开弹窗加载已知标注列表与进程清单并渲染锚点', async () => {
    mockGetList.mockResolvedValue({ code: 0, data: KNOWN_ITEMS });
    const w = await openModal();
    expect(mockGetList).toHaveBeenCalledTimes(1);
    expect(mockGetProcesses).toHaveBeenCalledTimes(1);
    expect(w.find('#leak-known-modal').exists()).toBe(true);
    expect(w.find('#leak-known-pattern').exists()).toBe(true);
    expect(w.find('#leak-known-reason').exists()).toBe(true);
    expect(w.find('#leak-known-tdid').exists()).toBe(true);
    expect(w.find('#leak-known-list').exists()).toBe(true);
    expect(w.find('#leak-known-suggest').exists()).toBe(true);
    expect(suggestDisplay(w)).toBe('none');

    const rows = w.findAll('.lk-list-row');
    expect(rows).toHaveLength(2);
    const first = w.find('.lk-list-row[data-pattern="G2H"]');
    expect(first.find('.lk-col-pattern').text()).toBe('G2H');
    expect(first.find('.lk-col-reason').text()).toBe('已知原因');
    expect(first.find('.lk-col-tdid').text()).toBe('TD-1');
    expect(first.find('.lk-col-time').text()).toBe('2026-01-02 03:04');
    const second = w.find('.lk-list-row[data-pattern="node_exporter"]');
    expect(second.find('.lk-col-reason').text()).toBe('-');
    expect(second.find('.lk-col-tdid').text()).toBe('-');
  });

  it('列表为空时显示「暂无已知标注」空态', async () => {
    const w = await openModal();
    expect(w.find('#leak-known-list').text()).toContain('暂无已知标注');
    expect(w.findAll('.lk-list-row')).toHaveLength(0);
  });

  it('列表加载中显示 loading，接口异常与失败码显示「加载失败」文案', async () => {
    let resolveList: ((value: CodeResult<LeakKnownItem[]>) => void) | undefined;
    mockGetList.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    const w = mount(LeakKnownModal, { props: { show: false } });
    await w.setProps({ show: true });
    await flushPromises();
    expect(w.find('#leak-known-list').text()).toContain('加载中...');
    resolveList?.({ code: 0, data: [] });
    await flushPromises();
    expect(w.find('#leak-known-list').text()).toContain('暂无已知标注');
    w.unmount();

    mockGetList.mockRejectedValueOnce(new Error('boom'));
    const w2 = await openModal();
    expect(w2.find('.lk-list-error').text()).toBe('加载失败: boom');
    w2.unmount();

    mockGetList.mockResolvedValueOnce({ code: -1, msg: '服务异常' });
    const w3 = await openModal();
    expect(w3.find('.lk-list-error').text()).toBe('加载失败: 服务异常');
    w3.unmount();
  });
});

describe('LeakKnownModal · 建议下拉', () => {
  it('输入进程名过滤建议，点击项回填输入框并收起下拉', async () => {
    mockGetProcesses.mockResolvedValue({ code: 0, data: ['G2H', 'G2H-watch', 'node_exporter'] });
    const w = await openModal();
    const input = w.find('#leak-known-pattern');
    await input.setValue('g2');
    await flushPromises();

    expect(suggestDisplay(w)).not.toBe('none');
    const items = w.findAll('#leak-known-suggest .leak-suggest-item');
    expect(items.map((item) => item.text())).toEqual(['G2H', 'G2H-watch']);

    await items[0].trigger('click');
    await flushPromises();
    expect((input.element as HTMLInputElement).value).toBe('G2H');
    expect(suggestDisplay(w)).toBe('none');
    expect(w.findAll('.leak-suggest-item')).toHaveLength(0);
  });

  it('无匹配时隐藏下拉，空输入不触发建议', async () => {
    const w = await openModal();
    const input = w.find('#leak-known-pattern');
    await input.setValue('不存在');
    await flushPromises();
    expect(suggestDisplay(w)).toBe('none');
    expect(w.findAll('.leak-suggest-item')).toHaveLength(0);

    await input.setValue('');
    await flushPromises();
    expect(suggestDisplay(w)).toBe('none');
  });

  it('支持上下键高亮、Enter 选中与 Esc 收起下拉', async () => {
    mockGetProcesses.mockResolvedValue({ code: 0, data: ['G2H', 'G2H-watch', 'node_exporter'] });
    const w = await openModal();
    const input = w.find('#leak-known-pattern');
    await input.setValue('G2');
    await flushPromises();

    await input.trigger('keydown', { key: 'ArrowDown' });
    expect(w.findAll('.leak-suggest-item')[0].classes()).toContain('lk-suggest-active');
    await input.trigger('keydown', { key: 'ArrowDown' });
    expect(w.findAll('.leak-suggest-item')[1].classes()).toContain('lk-suggest-active');
    await input.trigger('keydown', { key: 'ArrowUp' });
    expect(w.findAll('.leak-suggest-item')[0].classes()).toContain('lk-suggest-active');

    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect((input.element as HTMLInputElement).value).toBe('G2H');
    expect(suggestDisplay(w)).toBe('none');
    expect(mockAdd).not.toHaveBeenCalled();

    await input.setValue('G2');
    await flushPromises();
    expect(suggestDisplay(w)).not.toBe('none');
    await input.trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(suggestDisplay(w)).toBe('none');
  });

  it('进程建议接口失败时下拉为空且不报错', async () => {
    mockGetProcesses.mockRejectedValue(new Error('网络错误'));
    const w = await openModal();
    await w.find('#leak-known-pattern').setValue('G2');
    await flushPromises();
    expect(w.findAll('.leak-suggest-item')).toHaveLength(0);
    expect(suggestDisplay(w)).toBe('none');
  });

  it('进程清单失败后再次输入自动重试且不缓存空结果', async () => {
    mockGetProcesses.mockRejectedValueOnce(new Error('网络错误'));
    const w = await openModal();
    expect(messageMock.error).toHaveBeenCalledWith('进程清单加载失败: 网络错误');
    await w.find('#leak-known-pattern').setValue('G2');
    await flushPromises();
    expect(mockGetProcesses).toHaveBeenCalledTimes(2);
    expect(w.findAll('.leak-suggest-item').map((item) => item.text())).toEqual(['G2H']);
    expect(suggestDisplay(w)).not.toBe('none');
    w.unmount();
  });

  it('清空输入后忽略过期的进程建议响应', async () => {
    let resolveProcesses: ((value: CodeResult<string[]>) => void) | undefined;
    mockGetProcesses.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveProcesses = resolve;
      }),
    );
    const w = mount(LeakKnownModal, { props: { show: false } });
    await w.setProps({ show: true });
    await flushPromises();
    const input = w.find('#leak-known-pattern');
    await input.setValue('G2');
    await input.setValue('');
    resolveProcesses?.({ code: 0, data: ['G2H'] });
    await flushPromises();
    expect(w.findAll('.leak-suggest-item')).toHaveLength(0);
    expect(suggestDisplay(w)).toBe('none');
    w.unmount();
  });

  it('匹配超过 50 条时键盘高亮只在可见项内循环', async () => {
    const names = Array.from({ length: 60 }, (_, i) => `proc-${String(i).padStart(2, '0')}`);
    mockGetProcesses.mockResolvedValue({ code: 0, data: names });
    const w = await openModal();
    const input = w.find('#leak-known-pattern');
    await input.setValue('proc');
    await flushPromises();
    const items = w.findAll('.leak-suggest-item');
    expect(items).toHaveLength(50);
    await input.trigger('keydown', { key: 'ArrowUp' });
    expect(items[48].classes()).toContain('lk-suggest-active');
    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect((input.element as HTMLInputElement).value).toBe(names[48]);
    w.unmount();
  });
});

describe('LeakKnownModal · 添加与移除', () => {
  it('进程名为空时点击添加提示「请输入或选择进程名」', async () => {
    const w = await openModal();
    await addButton(w).trigger('click');
    await flushPromises();
    expect(messageMock.warning).toHaveBeenCalledWith('请输入或选择进程名');
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('手动输入进程名可添加成功：调用接口、清空输入并刷新列表', async () => {
    mockGetList.mockResolvedValueOnce({ code: 0, data: [] });
    mockGetList.mockResolvedValue({
      code: 0,
      data: [{ pattern: 'G2H-manual', reason: '新原因', td_id: 'TD-9', updated_at: '2026-01-02 03:04:05' }],
    });
    const w = await openModal();
    await w.find('#leak-known-pattern').setValue(' G2H-manual ');
    await w.find('#leak-known-reason').setValue(' 新原因 ');
    await w.find('#leak-known-tdid').setValue(' TD-9 ');
    await addButton(w).trigger('click');
    await flushPromises();

    expect(mockAdd).toHaveBeenCalledWith('G2H-manual', '新原因', 'TD-9');
    expect((w.find('#leak-known-pattern').element as HTMLInputElement).value).toBe('');
    expect((w.find('#leak-known-reason').element as HTMLInputElement).value).toBe('');
    expect((w.find('#leak-known-tdid').element as HTMLInputElement).value).toBe('');
    expect(mockGetList).toHaveBeenCalledTimes(2);
    expect(w.find('#leak-known-list').text()).toContain('G2H-manual');
    expect(messageMock.error).not.toHaveBeenCalled();
  });

  it('添加失败提示错误且保留输入内容', async () => {
    const w = await openModal();
    await w.find('#leak-known-pattern').setValue('G2H');

    mockAdd.mockResolvedValueOnce({ code: -1, msg: '保存失败' });
    mockAdd.mockRejectedValueOnce(new Error('网络断开'));
    await addButton(w).trigger('click');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('添加失败: 保存失败');

    await addButton(w).trigger('click');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('添加失败: 网络断开');
    expect((w.find('#leak-known-pattern').element as HTMLInputElement).value).toBe('G2H');
    expect(mockGetList).toHaveBeenCalledTimes(1);
  });

  it('移除已知标注前需确认，确认后调用接口并刷新列表', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    mockGetList.mockResolvedValue({ code: 0, data: KNOWN_ITEMS });
    const w = await openModal();
    await w.find('.lk-list-row[data-pattern="G2H"] .lk-remove-btn').trigger('click');
    await flushPromises();
    expect(confirmSpy).toHaveBeenCalledWith('确认移除「G2H」的已知标注？');
    expect(mockRemove).not.toHaveBeenCalled();

    confirmSpy.mockReturnValue(true);
    mockGetList.mockResolvedValue({ code: 0, data: [KNOWN_ITEMS[1]] });
    await w.find('.lk-list-row[data-pattern="G2H"] .lk-remove-btn').trigger('click');
    await flushPromises();
    expect(mockRemove).toHaveBeenCalledWith('G2H');
    expect(mockGetList).toHaveBeenCalledTimes(2);
    expect(w.find('.lk-list-row[data-pattern="G2H"]').exists()).toBe(false);
    expect(w.find('.lk-list-row[data-pattern="node_exporter"]').exists()).toBe(true);
  });

  it('移除失败提示错误且不刷新列表', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mockGetList.mockResolvedValue({ code: 0, data: KNOWN_ITEMS });
    mockRemove.mockResolvedValueOnce({ code: -1, msg: '不允许移除' });
    mockRemove.mockRejectedValueOnce(new Error('网络断开'));
    const w = await openModal();
    await w.find('.lk-list-row[data-pattern="G2H"] .lk-remove-btn').trigger('click');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('移除失败: 不允许移除');

    await w.find('.lk-list-row[data-pattern="G2H"] .lk-remove-btn').trigger('click');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('移除失败: 网络断开');
    expect(mockGetList).toHaveBeenCalledTimes(1);
  });
});

describe('LeakKnownModal · 关闭与重置', () => {
  it('关闭弹窗触发 updated 事件，重新打开重置输入与下拉', async () => {
    const w = await openModal();
    await w.find('#leak-known-pattern').setValue('G2');
    await flushPromises();
    expect(suggestDisplay(w)).not.toBe('none');

    await w.setProps({ show: false });
    await flushPromises();
    expect(w.emitted('updated')).toHaveLength(1);
    expect(w.find('#leak-known-suggest').exists()).toBe(false);

    await w.setProps({ show: true });
    await flushPromises();
    expect((w.find('#leak-known-pattern').element as HTMLInputElement).value).toBe('');
    expect((w.find('#leak-known-reason').element as HTMLInputElement).value).toBe('');
    expect((w.find('#leak-known-tdid').element as HTMLInputElement).value).toBe('');
    expect(suggestDisplay(w)).toBe('none');
  });
});
