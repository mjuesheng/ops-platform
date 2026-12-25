import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useConsole } from './console';

const win = window as unknown as Record<string, unknown>;

beforeEach(() => {
  setActivePinia(createPinia());
});

describe('console store 产品目录加载', () => {
  it('加载失败后带入重试会清除错误并填充产品', async () => {
    const catalog = vi.fn()
      .mockRejectedValueOnce(new Error('网络错误'))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ items: [{ code: 'hci', name: 'HCI' }] }) });
    win.PlatformProduct = { current: () => 'hci', catalog };
    const store = useConsole();
    await store.load();
    expect(store.error).toBe('产品目录暂时不可用');
    await store.load();
    expect(store.error).toBe('');
    expect(store.products).toEqual([{ id: 'hci', name: 'HCI' }]);
    expect(catalog).toHaveBeenCalledTimes(2);
  });
});
