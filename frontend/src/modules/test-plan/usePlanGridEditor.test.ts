import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getPlanGrid: vi.fn(),
  savePlanGrid: vi.fn(),
}));
vi.mock('../../api/testPlan', () => api);

import { createDefaultGridDoc, getCellText, setCellText } from './planGridModel';
import { usePlanGridEditor } from './usePlanGridEditor';

const YEAR = new Date().getFullYear();

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('usePlanGridEditor · 加载与保存门控', () => {
  it('首次加载失败后禁止保存；成功加载后允许保存', async () => {
    api.getPlanGrid.mockRejectedValueOnce(new Error('boom'));
    const grid = usePlanGridEditor(YEAR);
    expect(await grid.load(YEAR)).toBe(false);
    expect(grid.error.value).toContain('加载整体表格失败：boom');
    expect(await grid.save()).toBe(false);
    expect(api.savePlanGrid).not.toHaveBeenCalled();

    api.getPlanGrid.mockResolvedValueOnce({ grid: null, updated_at: null });
    api.savePlanGrid.mockResolvedValueOnce({ updated_at: '2026-12-25T10:00:00.000Z' });
    expect(await grid.load(YEAR)).toBe(true);
    expect(await grid.save()).toBe(true);
    expect(api.savePlanGrid).toHaveBeenCalledTimes(1);
  });

  it('并发加载：先发后到的旧响应不覆盖新文档', async () => {
    const old = deferred<{ grid: unknown; updated_at: string | null }>();
    let docA = createDefaultGridDoc();
    docA = setCellText(docA, 0, 0, 'A');
    let docB = createDefaultGridDoc();
    docB = setCellText(docB, 0, 0, 'B');
    api.getPlanGrid
      .mockImplementationOnce(() => old.promise)
      .mockResolvedValueOnce({ grid: docB, updated_at: null });
    const grid = usePlanGridEditor(YEAR);
    const pOld = grid.load(YEAR);
    const pNew = grid.load(YEAR);
    expect(await pNew).toBe(true);
    old.resolve({ grid: docA, updated_at: null });
    expect(await pOld).toBe(false);
    expect(grid.loading.value).toBe(false);
    expect(grid.year.value).toBe(YEAR);
    expect(getCellText(grid.doc.value, 0, 0)).toBe('B');
  });

  it('并发加载：旧请求迟到的失败不覆盖新加载的错误态', async () => {
    const old = deferred<{ grid: unknown; updated_at: string | null }>();
    let docB = createDefaultGridDoc();
    docB = setCellText(docB, 0, 0, 'B');
    api.getPlanGrid
      .mockImplementationOnce(() => old.promise)
      .mockResolvedValueOnce({ grid: docB, updated_at: null });
    const grid = usePlanGridEditor(YEAR);
    const pOld = grid.load(YEAR);
    const pNew = grid.load(YEAR);
    expect(await pNew).toBe(true);
    old.reject(new Error('late-error'));
    expect(await pOld).toBe(false);
    expect(grid.error.value).toBe('');
    expect(grid.loading.value).toBe(false);
    expect(getCellText(grid.doc.value, 0, 0)).toBe('B');
  });

  it('加载到 corrupt 标记时给出覆盖原内容的明确提示', async () => {
    api.getPlanGrid.mockResolvedValueOnce({ grid: null, corrupt: true, updated_at: null });
    const grid = usePlanGridEditor(YEAR);
    expect(await grid.load(YEAR)).toBe(true);
    expect(grid.error.value).toContain('损坏');
    expect(grid.error.value).toContain('覆盖');
    expect(grid.doc.value).toEqual(createDefaultGridDoc());
  });
});
