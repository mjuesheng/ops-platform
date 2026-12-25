import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import TestPlanGridSheet from './TestPlanGridSheet.vue';
import { createDefaultGridDoc, type GridDoc } from './planGridModel';

const messageMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('naive-ui')>();
  return { ...actual, useMessage: () => messageMocks };
});

const CURRENT_YEAR = new Date().getFullYear();

let fetchMock: ReturnType<typeof vi.fn>;
let serverGrid: GridDoc | null;
let failGet = false;
let failPut = false;

function response(data: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: async () => data });
}

beforeEach(() => {
  (HTMLElement.prototype as unknown as { scrollTo?: () => void }).scrollTo = () => undefined;
  messageMocks.success.mockClear();
  messageMocks.error.mockClear();
  serverGrid = null;
  failGet = false;
  failPut = false;
  fetchMock = vi.fn((input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/test-plan/grid') && (!init || !init.method || init.method === 'GET')) {
      if (failGet) return response({ success: false, detail: '读取失败' }, false, 500);
      return response({
        success: true,
        year: CURRENT_YEAR,
        grid: serverGrid,
        updated_at: serverGrid ? '2026-12-16T10:00:00.000Z' : null,
      });
    }
    if (url === '/api/test-plan/grid' && init?.method === 'PUT') {
      if (failPut) return response({ success: false, detail: '保存失败' }, false, 500);
      const body = JSON.parse(String(init.body));
      serverGrid = body.grid;
      return response({ success: true, year: body.year, updated_at: '2026-12-16T11:00:00.000Z', grid: body.grid });
    }
    return response({ success: false, error: 'unexpected' }, false, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  localStorage.clear();
});

async function mountSheet() {
  const wrapper = mount(TestPlanGridSheet, { attachTo: document.body });
  await flushPromises();
  await flushPromises();
  await flushPromises();
  return wrapper;
}

function cell(wrapper: VueWrapper, r: number, c: number) {
  return wrapper.find(`td[data-r="${r}"][data-c="${c}"]`);
}

function action(wrapper: VueWrapper, name: string) {
  return wrapper.find(`[data-action="${name}"]`);
}

function headers(wrapper: VueWrapper) {
  return wrapper.findAll('thead th').map((th) => th.text());
}

describe('TestPlanGridSheet · 加载与编辑', () => {
  it('挂载后按年份加载，未保存过时显示默认 10 列表格与 6 行', async () => {
    const wrapper = await mountSheet();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/test-plan/grid?year=${CURRENT_YEAR}`,
      expect.objectContaining({ headers: expect.objectContaining({ Accept: 'application/json' }) }),
    );
    expect(headers(wrapper)).toEqual([
      '专项', '目标', '事项', '具体事项', '当前阶段', '预计完成时间', '进度说明', '优先级', '责任人', '备注',
    ]);
    expect(wrapper.findAll('tbody tr')).toHaveLength(6);
    expect(wrapper.findAll('tbody tr')[0].findAll('td')).toHaveLength(10);
    expect(wrapper.find('colgroup col').attributes('style')).toContain('width: 96px');
    // 默认选区在左上角
    expect(cell(wrapper, 0, 0).classes()).toContain('is-selected');
    expect(wrapper.text()).toContain('6 行 × 10 列');
    expect(wrapper.text()).toContain('选区 R1C1');
    expect(wrapper.find('[data-testid="dirty-tag"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('双击单元格编辑：回车提交、更新内容并标记未保存；保存后 PUT 正确载荷并清除未保存', async () => {
    const wrapper = await mountSheet();
    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    const textarea = wrapper.find('textarea');
    expect(textarea.exists()).toBe(true);
    expect(cell(wrapper, 0, 0).classes()).toContain('is-editing');
    await textarea.setValue('性能专项');
    await textarea.trigger('keydown', { key: 'Enter', shiftKey: false, isComposing: false });
    await flushPromises();
    expect(wrapper.find('textarea').exists()).toBe(false);
    expect(cell(wrapper, 0, 0).text()).toBe('性能专项');
    expect(wrapper.find('[data-testid="dirty-tag"]').exists()).toBe(true);
    expect(action(wrapper, 'undo').attributes('disabled')).toBeUndefined();

    await action(wrapper, 'save').trigger('click');
    await flushPromises();
    await flushPromises();
    const putCall = fetchMock.mock.calls.find((call) => call[1]?.method === 'PUT')!;
    expect(putCall).toBeTruthy();
    const body = JSON.parse(String(putCall[1].body));
    expect(body.year).toBe(CURRENT_YEAR);
    expect(body.grid.cells['0:0']).toBe('性能专项');
    expect(wrapper.find('[data-testid="dirty-tag"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="saved-tag"]').exists()).toBe(true);
    expect(messageMocks.success).toHaveBeenCalledWith('保存成功');
    expect(messageMocks.error).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('Escape 取消编辑不修改文档；Shift+Enter 在编辑中不提交', async () => {
    const wrapper = await mountSheet();
    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    let textarea = wrapper.find('textarea');
    await textarea.setValue('不要保存');
    await textarea.trigger('keydown', { key: 'Enter', shiftKey: true, isComposing: false });
    await flushPromises();
    expect(wrapper.find('textarea').exists()).toBe(true);
    await textarea.trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(wrapper.find('textarea').exists()).toBe(false);
    expect(cell(wrapper, 0, 0).text()).toBe('');
    expect(wrapper.find('[data-testid="dirty-tag"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('输入法组合态按 Enter 不提交编辑', async () => {
    const wrapper = await mountSheet();
    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    const textarea = wrapper.find('textarea');
    await textarea.setValue('性能');
    await textarea.trigger('keydown', { key: 'Enter', shiftKey: false, isComposing: true });
    await flushPromises();
    expect(wrapper.find('textarea').exists()).toBe(true);
    expect(cell(wrapper, 0, 0).text()).toBe('');
    await textarea.trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(wrapper.find('textarea').exists()).toBe(false);
    wrapper.unmount();
  });

  it('编辑中点击其它单元格：先提交已输入内容再切换选中，不丢字', async () => {
    const wrapper = await mountSheet();
    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    await wrapper.find('textarea').setValue('AAA');
    await cell(wrapper, 1, 1).trigger('mousedown', { button: 0 });
    await flushPromises();
    expect(cell(wrapper, 0, 0).text()).toBe('AAA');
    expect(wrapper.find('textarea').exists()).toBe(false);
    expect(cell(wrapper, 1, 1).classes()).toContain('is-selected');
    expect(cell(wrapper, 0, 0).classes()).not.toContain('is-selected');
    expect(wrapper.find('[data-testid="dirty-tag"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('编辑中双击其它单元格：先提交旧内容再进入新单元格编辑', async () => {
    const wrapper = await mountSheet();
    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    await wrapper.find('textarea').setValue('CCC');
    await cell(wrapper, 2, 2).trigger('dblclick');
    await flushPromises();
    expect(cell(wrapper, 0, 0).text()).toBe('CCC');
    expect(cell(wrapper, 2, 2).classes()).toContain('is-editing');
    expect(wrapper.findAll('textarea')).toHaveLength(1);
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('');
    await wrapper.find('textarea').setValue('NEW');
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter', shiftKey: false, isComposing: false });
    await flushPromises();
    expect(cell(wrapper, 0, 0).text()).toBe('CCC');
    expect(cell(wrapper, 2, 2).text()).toBe('NEW');
    wrapper.unmount();
  });

  it('编辑中 Shift+点击其它单元格：同样先提交内容再扩展选区', async () => {
    const wrapper = await mountSheet();
    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    await wrapper.find('textarea').setValue('SHIFT');
    await cell(wrapper, 1, 1).trigger('mousedown', { button: 0, shiftKey: true });
    await flushPromises();
    expect(cell(wrapper, 0, 0).text()).toBe('SHIFT');
    expect(wrapper.find('textarea').exists()).toBe(false);
    expect(wrapper.text()).toContain('选区 R1C1–R2C2');
    wrapper.unmount();
  });

  it('有未保存修改时刷新先确认：取消则不重新加载，确认才加载', async () => {
    const wrapper = await mountSheet();
    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    await wrapper.find('textarea').setValue('未保存');
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter', shiftKey: false, isComposing: false });
    await flushPromises();
    fetchMock.mockClear();

    const originalConfirm = window.confirm;
    const confirmMock = vi.fn(() => false);
    (window as unknown as { confirm: () => boolean }).confirm = confirmMock;
    const refresh = (wrapper.vm as unknown as { refresh: () => Promise<void> }).refresh;
    try {
      await refresh();
      await flushPromises();
      expect(confirmMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(cell(wrapper, 0, 0).text()).toBe('未保存');

      confirmMock.mockReturnValue(true);
      await refresh();
      await flushPromises();
      expect(confirmMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(cell(wrapper, 0, 0).text()).toBe('');
    } finally {
      (window as unknown as { confirm: typeof window.confirm }).confirm = originalConfirm;
    }
    wrapper.unmount();
  });

  it('保存失败显示错误并保留未保存状态，同时提示失败消息', async () => {
    failPut = true;
    const wrapper = await mountSheet();
    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    const textarea = wrapper.find('textarea');
    await textarea.setValue('x');
    await textarea.trigger('blur');
    await flushPromises();
    await action(wrapper, 'save').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="grid-error"]').text()).toContain('保存整体表格失败：保存失败');
    expect(wrapper.find('[data-testid="dirty-tag"]').exists()).toBe(true);
    expect(messageMocks.error).toHaveBeenCalledWith('保存整体表格失败：保存失败');
    expect(messageMocks.success).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('加载失败显示错误提示', async () => {
    failGet = true;
    const wrapper = await mountSheet();
    expect(wrapper.find('[data-testid="grid-error"]').text()).toContain('加载整体表格失败：读取失败');
    wrapper.unmount();
  });

  it('记忆年份：加载成功后写入 localStorage，重新挂载时按记忆年份请求', async () => {
    const first = await mountSheet();
    expect(localStorage.getItem('tp-grid-year')).toBe(String(CURRENT_YEAR));
    first.unmount();

    localStorage.setItem('tp-grid-year', '2028');
    fetchMock.mockClear();
    const second = await mountSheet();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/test-plan/grid?year=2028',
      expect.anything(),
    );
    second.unmount();
  });

  it('有未保存修改时 beforeunload 会拦截离开，保存后不再拦截', async () => {
    const wrapper = await mountSheet();
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    await wrapper.find('textarea').setValue('脏数据');
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter', isComposing: false, shiftKey: false });
    await flushPromises();
    const dirtyEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyEvent);
    expect(dirtyEvent.defaultPrevented).toBe(true);

    await action(wrapper, 'save').trigger('click');
    await flushPromises();
    const cleanAgain = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanAgain);
    expect(cleanAgain.defaultPrevented).toBe(false);
    wrapper.unmount();
  });

  it('暴露的刷新方法：按当前年份重新加载；卸载后不再响应 beforeunload', async () => {
    const wrapper = await mountSheet();
    fetchMock.mockClear();
    const refresh = (wrapper.vm as unknown as { refresh: () => Promise<void> }).refresh;
    await refresh();
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/test-plan/grid?year=${CURRENT_YEAR}`,
      expect.anything(),
    );
    wrapper.unmount();
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('加载已保存数据：恢复内容、合并区域与选中列宽', async () => {
    serverGrid = {
      ...createDefaultGridDoc(),
      rowCount: 2,
      columns: [
        { label: '专项', width: 96 },
        { label: '目标', width: 180 },
        { label: '事项', width: 150 },
        { label: '具体事项', width: 280 },
        { label: '当前阶段', width: 110 },
        { label: '预计完成时间', width: 130 },
        { label: '进度说明', width: 280 },
        { label: '优先级', width: 90 },
        { label: '责任人', width: 120 },
        { label: '备注', width: 180 },
      ],
      cells: { '0:0': '专项A' },
      merges: [{ r1: 0, c1: 0, r2: 1, c2: 1 }],
    };
    const wrapper = await mountSheet();
    const merged = cell(wrapper, 0, 0);
    expect(merged.attributes('rowspan')).toBe('2');
    expect(merged.attributes('colspan')).toBe('2');
    expect(merged.text()).toBe('专项A');
    expect(cell(wrapper, 0, 1).exists()).toBe(false);
    expect(cell(wrapper, 1, 1).exists()).toBe(false);
    expect(wrapper.findAll('tbody tr')).toHaveLength(2);
    expect(wrapper.find('[data-testid="saved-tag"]').text()).toContain('已保存');
    wrapper.unmount();
  });
});

describe('TestPlanGridSheet · 合并/拆分与行列操作', () => {
  it('框选合并：合并后 rowspan/colspan 正确，按钮状态随选区变化；拆分后恢复网格', async () => {
    const wrapper = await mountSheet();
    // 单格时合并禁用
    expect(action(wrapper, 'merge').attributes('disabled')).toBeDefined();
    expect(action(wrapper, 'split').attributes('disabled')).toBeDefined();

    await cell(wrapper, 0, 0).trigger('mousedown', { button: 0 });
    window.dispatchEvent(new MouseEvent('mouseup'));
    await cell(wrapper, 1, 1).trigger('mousedown', { button: 0, shiftKey: true });
    window.dispatchEvent(new MouseEvent('mouseup'));
    await flushPromises();
    expect(wrapper.text()).toContain('选区 R1C1–R2C2');
    expect(action(wrapper, 'merge').attributes('disabled')).toBeUndefined();
    expect(action(wrapper, 'split').attributes('disabled')).toBeDefined();

    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    const textarea = wrapper.find('textarea');
    await textarea.setValue('合并内容');
    await textarea.trigger('keydown', { key: 'Enter', isComposing: false, shiftKey: false });
    await flushPromises();

    await cell(wrapper, 0, 0).trigger('mousedown', { button: 0 });
    window.dispatchEvent(new MouseEvent('mouseup'));
    await cell(wrapper, 1, 1).trigger('mousedown', { button: 0, shiftKey: true });
    window.dispatchEvent(new MouseEvent('mouseup'));
    await flushPromises();
    await action(wrapper, 'merge').trigger('click');
    await flushPromises();
    const merged = cell(wrapper, 0, 0);
    expect(merged.attributes('rowspan')).toBe('2');
    expect(merged.attributes('colspan')).toBe('2');
    expect(merged.text()).toBe('合并内容');
    expect(cell(wrapper, 0, 1).exists()).toBe(false);
    expect(cell(wrapper, 1, 1).exists()).toBe(false);
    // 已完全等于现有合并区域时合并按钮禁用，拆分可用
    expect(action(wrapper, 'merge').attributes('disabled')).toBeDefined();
    expect(action(wrapper, 'split').attributes('disabled')).toBeUndefined();

    await action(wrapper, 'split').trigger('click');
    await flushPromises();
    expect(cell(wrapper, 0, 0).attributes('rowspan')).toBeUndefined();
    expect(cell(wrapper, 0, 0).attributes('colspan')).toBeUndefined();
    expect(cell(wrapper, 0, 0).text()).toBe('合并内容');
    expect(cell(wrapper, 0, 1).exists()).toBe(true);
    expect(cell(wrapper, 1, 1).exists()).toBe(true);
    wrapper.unmount();
  });

  it('插入/删除行列：行数、列数、表头与选区随之更新', async () => {
    const wrapper = await mountSheet();
    await cell(wrapper, 1, 1).trigger('mousedown', { button: 0 });
    window.dispatchEvent(new MouseEvent('mouseup'));
    await flushPromises();

    await action(wrapper, 'insert-row-above').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('tbody tr')).toHaveLength(7);
    expect(wrapper.text()).toContain('7 行 × 10 列');
    expect(wrapper.text()).toContain('选区 R2C2');

    await action(wrapper, 'insert-row-below').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('tbody tr')).toHaveLength(8);

    await action(wrapper, 'delete-row').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('tbody tr')).toHaveLength(7);

    await action(wrapper, 'insert-col-left').trigger('click');
    await flushPromises();
    expect(headers(wrapper)).toHaveLength(11);
    expect(headers(wrapper)[1]).toMatch(/^新列\d+$/);
    expect(wrapper.text()).toContain('7 行 × 11 列');

    await action(wrapper, 'insert-col-right').trigger('click');
    await flushPromises();
    expect(headers(wrapper)).toHaveLength(12);

    await action(wrapper, 'delete-col').trigger('click');
    await flushPromises();
    expect(headers(wrapper)).toHaveLength(11);
    wrapper.unmount();
  });

  it('撤销/重做：恢复插入/删除与编辑前的文档', async () => {
    const wrapper = await mountSheet();
    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    const textarea = wrapper.find('textarea');
    await textarea.setValue('第一次');
    await textarea.trigger('keydown', { key: 'Enter', isComposing: false, shiftKey: false });
    await flushPromises();
    expect(cell(wrapper, 0, 0).text()).toBe('第一次');

    await action(wrapper, 'insert-row-above').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('tbody tr')).toHaveLength(7);
    expect(action(wrapper, 'redo').attributes('disabled')).toBeDefined();

    await action(wrapper, 'undo').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('tbody tr')).toHaveLength(6);
    expect(action(wrapper, 'redo').attributes('disabled')).toBeUndefined();

    await action(wrapper, 'redo').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('tbody tr')).toHaveLength(7);

    // 回到编辑前：undo 两次
    await action(wrapper, 'undo').trigger('click');
    await action(wrapper, 'undo').trigger('click');
    await flushPromises();
    expect(cell(wrapper, 0, 0).text()).toBe('');
    expect(wrapper.findAll('tbody tr')).toHaveLength(6);
    wrapper.unmount();
  });

  it('拖拽选区：mousedown 后经过的单元格扩展选区', async () => {
    const wrapper = await mountSheet();
    await cell(wrapper, 0, 0).trigger('mousedown', { button: 0 });
    await cell(wrapper, 0, 2).trigger('mouseenter');
    await flushPromises();
    expect(wrapper.text()).toContain('选区 R1C1–R1C3');
    window.dispatchEvent(new MouseEvent('mouseup'));
    await cell(wrapper, 2, 2).trigger('mouseenter');
    await flushPromises();
    // 释放后移动不再扩展
    expect(wrapper.text()).toContain('选区 R1C1–R1C3');
    expect(wrapper.text()).not.toContain('R3C3');
    wrapper.unmount();
  });

  it('合并单元格单击选中整个区域，并高亮对应列头', async () => {
    serverGrid = {
      ...createDefaultGridDoc(),
      rowCount: 3,
      cells: { '0:0': '专项A' },
      merges: [{ r1: 0, c1: 0, r2: 1, c2: 1 }],
    };
    const wrapper = await mountSheet();
    const merged = cell(wrapper, 0, 0);
    expect(merged.attributes('rowspan')).toBe('2');
    expect(merged.attributes('colspan')).toBe('2');
    // 初始默认选区 R1C1
    expect(wrapper.text()).toContain('选区 R1C1');
    const ths = wrapper.findAll('thead th');
    expect(ths[0].classes()).toContain('is-col-selected');
    expect(ths[1].classes()).not.toContain('is-col-selected');

    await merged.trigger('mousedown', { button: 0 });
    window.dispatchEvent(new MouseEvent('mouseup'));
    await flushPromises();
    expect(wrapper.text()).toContain('选区 R1C1–R2C2');
    const thsAfter = wrapper.findAll('thead th');
    expect(thsAfter[0].classes()).toContain('is-col-selected');
    expect(thsAfter[1].classes()).toContain('is-col-selected');
    expect(thsAfter[2].classes()).not.toContain('is-col-selected');
    expect(merged.classes()).toContain('is-selected');
    expect(action(wrapper, 'split').attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('保存请求未返回时继续编辑：返回后保留新编辑内容并保持未保存标记', async () => {
    const wrapper = await mountSheet();
    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    let textarea = wrapper.find('textarea');
    await textarea.setValue('a');
    await textarea.trigger('keydown', { key: 'Enter', shiftKey: false, isComposing: false });
    await flushPromises();

    let releasePut: () => void = () => {};
    const putGate = new Promise<void>((resolve) => { releasePut = resolve; });
    const baseFetch = fetchMock;
    const gatedFetch = vi.fn(async (input: string, init?: RequestInit) => {
      if (init?.method === 'PUT') await putGate;
      return baseFetch(input, init);
    });
    vi.stubGlobal('fetch', gatedFetch);

    await action(wrapper, 'save').trigger('click');
    await flushPromises();
    expect(gatedFetch.mock.calls.some((call) => call[1]?.method === 'PUT')).toBe(true);

    await cell(wrapper, 0, 0).trigger('dblclick');
    await flushPromises();
    textarea = wrapper.find('textarea');
    expect(textarea.exists()).toBe(true);
    await textarea.setValue('b');
    await textarea.trigger('keydown', { key: 'Enter', shiftKey: false, isComposing: false });
    await flushPromises();

    releasePut();
    await flushPromises();
    await flushPromises();
    expect(cell(wrapper, 0, 0).text()).toBe('b');
    expect(wrapper.find('[data-testid="dirty-tag"]').exists()).toBe(true);
    expect(messageMocks.success).toHaveBeenCalledWith('保存成功');
    wrapper.unmount();
  });
});


describe('TestPlanGridSheet · 首次加载失败', () => {
  it('加载失败显示告警与重试提示，不渲染空表格；刷新成功后恢复表格', async () => {
    failGet = true;
    const wrapper = await mountSheet();
    const alert = wrapper.find('.tp-grid-loading[role="alert"]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('表格加载失败，请点击右上角「刷新」重试。');
    expect(cell(wrapper, 0, 0).exists()).toBe(false);
    failGet = false;
    await (wrapper.vm as unknown as { refresh: () => Promise<void> }).refresh();
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('.tp-grid-loading[role="alert"]').exists()).toBe(false);
    expect(wrapper.findAll('tbody tr')).toHaveLength(6);
    wrapper.unmount();
  });
});
