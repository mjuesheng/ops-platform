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
  getLeakExcludedProcesses: vi.fn(),
  getAllPrometheusProcesses: vi.fn(),
  addLeakExcludedProcess: vi.fn(),
  removeLeakExcludedProcess: vi.fn(),
}));

import LeakExcludeModal from './LeakExcludeModal.vue';
import {
  addLeakExcludedProcess,
  getAllPrometheusProcesses,
  getLeakExcludedProcesses,
  removeLeakExcludedProcess,
} from '../../api/monitor';
import type { CodeResult, LeakExcludedItem } from '../../api/monitor';

const mockGetList = vi.mocked(getLeakExcludedProcesses);
const mockGetProcesses = vi.mocked(getAllPrometheusProcesses);
const mockAdd = vi.mocked(addLeakExcludedProcess);
const mockRemove = vi.mocked(removeLeakExcludedProcess);

const EXCLUDED: LeakExcludedItem[] = [
  { pattern: 'G2H', reason: '历史原因', excluded_at: '2026-01-02 03:04:05' },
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
  const wrapper = mount(LeakExcludeModal, { props: { show: false } });
  await wrapper.setProps({ show: true });
  await flushPromises();
  return wrapper;
}

function addButton(wrapper: Awaited<ReturnType<typeof openModal>>) {
  const btn = wrapper.findAll('button').find((b) => b.text().includes('添加排除'));
  expect(btn).toBeTruthy();
  return btn!;
}

function suggestDisplay(wrapper: Awaited<ReturnType<typeof openModal>>): string {
  return (wrapper.find('#leak-exclude-suggest').element as HTMLElement).style.display;
}

describe('LeakExcludeModal · 打开与列表', () => {
  it('打开弹窗加载列表与进程清单并渲染 e2e 锚点', async () => {
    mockGetList.mockResolvedValue({ code: 0, data: EXCLUDED });
    const w = await openModal();
    expect(mockGetList).toHaveBeenCalledTimes(1);
    expect(mockGetProcesses).toHaveBeenCalledTimes(1);
    expect(w.find('#leak-exclude-modal').exists()).toBe(true);
    expect(w.find('#leak-exclude-pattern').exists()).toBe(true);
    expect(w.find('#leak-exclude-list').exists()).toBe(true);
    expect(w.find('#leak-exclude-suggest').exists()).toBe(true);
    expect(suggestDisplay(w)).toBe('none');

    const row = w.find('.lk-list-row[data-pattern="G2H"]');
    expect(row.exists()).toBe(true);
    expect(row.find('.lk-col-pattern').text()).toBe('G2H');
    expect(row.find('.lk-col-reason').text()).toBe('历史原因');
    expect(row.find('.lk-col-time').text()).toBe('2026-01-02 03:04');
  });

  it('列表为空时显示「暂无排除进程」空态', async () => {
    const w = await openModal();
    expect(w.find('#leak-exclude-list').text()).toContain('暂无排除进程');
    expect(w.findAll('.lk-list-row')).toHaveLength(0);
  });

  it('列表加载中显示 loading，接口异常与失败码显示「加载失败」文案', async () => {
    let resolveList: ((value: CodeResult<LeakExcludedItem[]>) => void) | undefined;
    mockGetList.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    const w = mount(LeakExcludeModal, { props: { show: false } });
    await w.setProps({ show: true });
    await flushPromises();
    expect(w.find('#leak-exclude-list').text()).toContain('加载中...');
    resolveList?.({ code: 0, data: [] });
    await flushPromises();
    expect(w.find('#leak-exclude-list').text()).toContain('暂无排除进程');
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

  it('进程清单加载失败时提示错误且不缓存空结果，后续输入自动重试成功', async () => {
    mockGetProcesses.mockRejectedValueOnce(new Error('网络错误'));
    const w = await openModal();
    expect(messageMock.error).toHaveBeenCalledWith('进程清单加载失败: 网络错误');
    expect(w.findAll('.leak-suggest-item')).toHaveLength(0);
    expect(suggestDisplay(w)).toBe('none');
    expect(w.find('#leak-exclude-list').text()).toContain('暂无排除进程');

    await w.find('#leak-exclude-pattern').setValue('G2');
    await flushPromises();
    expect(mockGetProcesses).toHaveBeenCalledTimes(2);
    expect(w.findAll('.leak-suggest-item').map((item) => item.text())).toEqual(['G2H']);
    expect(suggestDisplay(w)).not.toBe('none');
    w.unmount();
  });

  it('进程清单接口返回失败码时提示错误且不缓存空结果', async () => {
    mockGetProcesses.mockResolvedValueOnce({ code: -1, msg: '采集器不可用' });
    const w = await openModal();
    expect(messageMock.error).toHaveBeenCalledWith('进程清单加载失败: 采集器不可用');

    await w.find('#leak-exclude-pattern').setValue('node');
    await flushPromises();
    expect(mockGetProcesses).toHaveBeenCalledTimes(2);
    expect(w.findAll('.leak-suggest-item').map((item) => item.text())).toEqual(['node_exporter']);
    w.unmount();
  });
});

describe('LeakExcludeModal · 建议下拉', () => {
  it('输入进程名过滤建议下拉，点击项回填输入框并收起下拉', async () => {
    const w = await openModal();
    const input = w.find('#leak-exclude-pattern');
    await input.setValue('G2');
    await flushPromises();

    expect(suggestDisplay(w)).not.toBe('none');
    const suggestItems = w.findAll('#leak-exclude-suggest .leak-suggest-item');
    expect(suggestItems.map((item) => item.text())).toEqual(['G2H']);

    await suggestItems[0].trigger('click');
    await flushPromises();
    expect((input.element as HTMLInputElement).value).toBe('G2H');
    expect(suggestDisplay(w)).toBe('none');
    expect(w.findAll('.leak-suggest-item')).toHaveLength(0);
  });

  it('过滤不区分大小写且无匹配时隐藏下拉', async () => {
    mockGetProcesses.mockResolvedValue({ code: 0, data: ['G2H', 'G2H-watch', 'node_exporter'] });
    const w = await openModal();
    const input = w.find('#leak-exclude-pattern');

    await input.setValue('g2');
    await flushPromises();
    expect(w.findAll('.leak-suggest-item').map((item) => item.text())).toEqual(['G2H', 'G2H-watch']);

    await input.setValue('不存在');
    await flushPromises();
    expect(w.findAll('.leak-suggest-item')).toHaveLength(0);
    expect(suggestDisplay(w)).toBe('none');
  });

  it('支持上下键高亮、Enter 选中与 Esc 收起下拉', async () => {
    mockGetProcesses.mockResolvedValue({ code: 0, data: ['G2H', 'G2H-watch', 'node_exporter'] });
    const w = await openModal();
    const input = w.find('#leak-exclude-pattern');
    await input.setValue('G2');
    await flushPromises();

    await input.trigger('keydown', { key: 'ArrowDown' });
    let items = w.findAll('.leak-suggest-item');
    expect(items[0].classes()).toContain('lk-suggest-active');
    await input.trigger('keydown', { key: 'ArrowDown' });
    items = w.findAll('.leak-suggest-item');
    expect(items[1].classes()).toContain('lk-suggest-active');
    await input.trigger('keydown', { key: 'ArrowUp' });
    items = w.findAll('.leak-suggest-item');
    expect(items[0].classes()).toContain('lk-suggest-active');

    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect((input.element as HTMLInputElement).value).toBe('G2H');
    expect(suggestDisplay(w)).toBe('none');

    await input.setValue('G2');
    await flushPromises();
    expect(suggestDisplay(w)).not.toBe('none');
    await input.trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(suggestDisplay(w)).toBe('none');
  });

  it('无高亮时按 Enter 触发添加校验，禁止手动输入', async () => {
    const w = await openModal();
    const input = w.find('#leak-exclude-pattern');
    await input.setValue('G2H');
    await flushPromises();
    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();

    expect(messageMock.warning).toHaveBeenCalledWith('请从下拉列表选择一个进程名，禁止手动输入');
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('清空输入后忽略过期的进程建议响应', async () => {
    let resolveProcesses: ((value: CodeResult<string[]>) => void) | undefined;
    mockGetProcesses.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveProcesses = resolve;
      }),
    );
    const w = mount(LeakExcludeModal, { props: { show: false } });
    await w.setProps({ show: true });
    await flushPromises();
    const input = w.find('#leak-exclude-pattern');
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
    const input = w.find('#leak-exclude-pattern');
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

describe('LeakExcludeModal · 添加与移除', () => {
  it('空进程名点击添加提示「请选择或输入进程名」', async () => {
    const w = await openModal();
    await addButton(w).trigger('click');
    await flushPromises();
    expect(messageMock.warning).toHaveBeenCalledWith('请选择或输入进程名');
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('未从下拉选择的手动输入不允许添加', async () => {
    const w = await openModal();
    const input = w.find('#leak-exclude-pattern');
    await input.setValue('G2H');
    await flushPromises();
    await addButton(w).trigger('click');
    await flushPromises();

    expect(messageMock.warning).toHaveBeenCalledWith('请从下拉列表选择一个进程名，禁止手动输入');
    expect(mockAdd).not.toHaveBeenCalled();
    expect((input.element as HTMLInputElement).value).toBe('G2H');
  });

  it('已在排除列表中的进程提示无需重复添加', async () => {
    mockGetList.mockResolvedValue({ code: 0, data: EXCLUDED });
    const w = await openModal();
    const input = w.find('#leak-exclude-pattern');
    await input.setValue('G2');
    await flushPromises();
    await w.find('#leak-exclude-suggest .leak-suggest-item').trigger('click');
    await flushPromises();
    await addButton(w).trigger('click');
    await flushPromises();

    expect(messageMock.warning).toHaveBeenCalledWith('进程「G2H」已在排除列表中，无需重复添加');
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('刷新列表失败时保留重复校验集合', async () => {
    mockGetList.mockResolvedValueOnce({ code: 0, data: EXCLUDED });
    mockGetList.mockResolvedValueOnce({ code: -1, msg: '服务异常' });
    const w = await openModal();
    await w.find('.lk-remove-btn').trigger('click');
    await flushPromises();
    expect(w.find('.lk-list-error').text()).toBe('加载失败: 服务异常');

    await w.find('#leak-exclude-pattern').setValue('G2');
    await flushPromises();
    await w.find('#leak-exclude-suggest .leak-suggest-item').trigger('click');
    await flushPromises();
    await addButton(w).trigger('click');
    await flushPromises();
    expect(messageMock.warning).toHaveBeenCalledWith('进程「G2H」已在排除列表中，无需重复添加');
    expect(mockAdd).not.toHaveBeenCalled();
    w.unmount();
  });

  it('从下拉选中后添加成功：调用接口、清空输入并刷新列表', async () => {
    mockGetList.mockResolvedValueOnce({ code: 0, data: [] });
    mockGetList.mockResolvedValue({
      code: 0,
      data: [{ pattern: 'G2H', reason: '测试原因', excluded_at: '2026-01-02 03:04:05' }],
    });
    const w = await openModal();
    const input = w.find('#leak-exclude-pattern');
    await input.setValue('G2');
    await flushPromises();
    await w.find('#leak-exclude-suggest .leak-suggest-item').trigger('click');
    await flushPromises();
    await w.find('#leak-exclude-reason').setValue('测试原因');
    await addButton(w).trigger('click');
    await flushPromises();

    expect(mockAdd).toHaveBeenCalledWith('G2H', '测试原因');
    expect((input.element as HTMLInputElement).value).toBe('');
    expect((w.find('#leak-exclude-reason').element as HTMLInputElement).value).toBe('');
    expect(mockGetList).toHaveBeenCalledTimes(2);
    expect(w.find('#leak-exclude-list').text()).toContain('G2H');
    expect(messageMock.error).not.toHaveBeenCalled();
    expect(messageMock.warning).not.toHaveBeenCalled();
  });

  it('添加失败提示错误且保留输入内容', async () => {
    const w = await openModal();
    const input = w.find('#leak-exclude-pattern');
    await input.setValue('G2');
    await flushPromises();
    await w.find('#leak-exclude-suggest .leak-suggest-item').trigger('click');
    await flushPromises();

    mockAdd.mockResolvedValueOnce({ code: -1, msg: '后端拒绝' });
    mockAdd.mockRejectedValueOnce(new Error('网络断开'));
    await addButton(w).trigger('click');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('添加失败: 后端拒绝');
    expect((input.element as HTMLInputElement).value).toBe('G2H');

    await addButton(w).trigger('click');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('添加失败: 网络断开');
    expect((input.element as HTMLInputElement).value).toBe('G2H');
  });

  it('移除排除进程后刷新列表，失败时提示错误', async () => {
    mockGetList.mockResolvedValueOnce({ code: 0, data: EXCLUDED });
    mockGetList.mockResolvedValue({ code: 0, data: [] });
    const w = await openModal();
    await w.find('.lk-remove-btn').trigger('click');
    await flushPromises();

    expect(mockRemove).toHaveBeenCalledWith('G2H');
    expect(mockGetList).toHaveBeenCalledTimes(2);
    expect(w.find('#leak-exclude-list').text()).toContain('暂无排除进程');
    w.unmount();

    mockGetList.mockResolvedValueOnce({ code: 0, data: EXCLUDED });
    mockRemove.mockResolvedValueOnce({ code: -1, msg: '不允许移除' });
    const w2 = await openModal();
    await w2.find('.lk-remove-btn').trigger('click');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('移除失败: 不允许移除');
    expect(w2.find('.lk-list-row[data-pattern="G2H"]').exists()).toBe(true);
  });
});

describe('LeakExcludeModal · 关闭与重置', () => {
  it('关闭弹窗触发 updated 事件，重新打开重置输入与下拉', async () => {
    const w = await openModal();
    const input = w.find('#leak-exclude-pattern');
    await input.setValue('G2');
    await flushPromises();
    expect(suggestDisplay(w)).not.toBe('none');

    await w.setProps({ show: false });
    await flushPromises();
    expect(w.emitted('updated')).toHaveLength(1);
    expect(w.find('#leak-exclude-suggest').exists()).toBe(false);

    await w.setProps({ show: true });
    await flushPromises();
    expect((w.find('#leak-exclude-pattern').element as HTMLInputElement).value).toBe('');
    expect(suggestDisplay(w)).toBe('none');
  });
});
