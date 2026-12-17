import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import StorageTab from './StorageTab.vue';
import { fetchStorageList } from '../../api/environments';
import type { StorageRow } from '../../api/environments';

vi.mock('../../api/environments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/environments')>();
  return { ...actual, fetchStorageList: vi.fn() };
});

const fetchStorageMock = vi.mocked(fetchStorageList);

const ROWS: StorageRow[] = [
  {
    asset_code: 'ST-02',
    storage_type: 'EDS',
    manage_ip: '10.0.0.2',
    asset_owner: '张三',
    resource_group: 'RG1',
    location: '3F-A',
    status: 'ONLINE',
    remark: '正常',
  },
  {
    asset_code: 'ST-01',
    storage_type: 'HUAWEI_STORAGE',
    manage_ip: '10.0.0.1',
    asset_owner: '李四',
    resource_group: 'RG2',
    location: '3F-B',
    status: 'MAINTENANCE',
    remark: '',
  },
];

function rowsText(): string[] {
  return [...document.querySelectorAll('.env-storage-table tbody tr')].map((tr) => tr.textContent || '');
}

function findHeader(title: string): HTMLElement {
  const header = [...document.querySelectorAll('.env-storage-table thead th')]
    .find((th) => (th.textContent || '').trim().startsWith(title));
  if (!header) throw new Error(`header not found: ${title}`);
  return header as HTMLElement;
}

async function mountTab() {
  const wrapper = mount(StorageTab, { attachTo: document.body });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  fetchStorageMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('StorageTab', () => {
  it('加载中显示占位，成功后按列展示存储数据', async () => {
    let resolveFetch: (rows: StorageRow[]) => void = () => undefined;
    fetchStorageMock.mockImplementation(() => new Promise<StorageRow[]>((resolve) => {
      resolveFetch = resolve;
    }));
    const wrapper = mount(StorageTab, { attachTo: document.body });
    await flushPromises();
    expect(document.body.textContent).toContain('加载中...');

    resolveFetch(ROWS);
    await flushPromises();
    await flushPromises();

    expect(document.body.textContent).not.toContain('加载中...');
    expect(document.querySelector('.env-storage-table')).not.toBeNull();
    const headers = [...document.querySelectorAll('.env-storage-table thead th')]
      .map((th) => (th.textContent || '').trim());
    for (const title of ['资产编号', '类型', '管理IP', '资产所有者', '资源组', '位置', '状态', '备注']) {
      expect(headers.some((h) => h.startsWith(title))).toBe(true);
    }
    const rows = rowsText();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('ST-02');
    expect(rows[0]).toContain('EDS');
    expect(rows[0]).toContain('10.0.0.2');
    expect(rows[0]).toContain('张三');
    expect(rows[0]).toContain('RG1');
    expect(rows[0]).toContain('3F-A');
    expect(rows[0]).toContain('ONLINE');
    expect(rows[0]).toContain('正常');
    expect(rows[1]).toContain('HUAWEI_STORAGE');
    expect(rows[1]).toContain('MAINTENANCE');
    wrapper.unmount();
  });

  it('状态与类型用 CSS 变量上色', async () => {
    fetchStorageMock.mockResolvedValue(ROWS);
    const wrapper = await mountTab();
    const statusCells = [...document.querySelectorAll('.env-storage-status')] as HTMLElement[];
    const typeCells = [...document.querySelectorAll('.env-storage-type')] as HTMLElement[];
    expect(statusCells).toHaveLength(2);
    expect(statusCells[0].style.color || statusCells[0].getAttribute('style') || '').toContain('var(--g)');
    expect(statusCells[1].style.color || statusCells[1].getAttribute('style') || '').toContain('var(--y)');
    expect(typeCells[0].style.color || typeCells[0].getAttribute('style') || '').toContain('var(--c)');
    expect(typeCells[1].style.color || typeCells[1].getAttribute('style') || '').toContain('var(--y)');
    wrapper.unmount();
  });

  it('加载失败展示错误文案', async () => {
    fetchStorageMock.mockRejectedValue(new Error('HTTP 500'));
    const wrapper = await mountTab();
    expect(document.body.textContent).toContain('存储数据加载失败：HTTP 500');
    expect(document.querySelector('.env-storage-table')).toBeNull();
    wrapper.unmount();
  });

  it('空数据展示空态', async () => {
    fetchStorageMock.mockResolvedValue([]);
    const wrapper = await mountTab();
    expect(document.body.textContent).toContain('暂无存储数据');
    expect(document.querySelector('.env-storage-table')).toBeNull();
    wrapper.unmount();
  });

  it('关键字搜索按全字段过滤，无结果时展示共 0 条', async () => {
    fetchStorageMock.mockResolvedValue(ROWS);
    const wrapper = await mountTab();
    const input = document.querySelector('input[placeholder="搜索存储"]') as HTMLInputElement;
    expect(input).not.toBeNull();

    await wrapper.find('input[placeholder="搜索存储"]').setValue('10.0.0.1');
    await flushPromises();
    let rows = rowsText();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('ST-01');

    await wrapper.find('input[placeholder="搜索存储"]').setValue('张三');
    await flushPromises();
    rows = rowsText();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('ST-02');

    await wrapper.find('input[placeholder="搜索存储"]').setValue('no-such-keyword');
    await flushPromises();
    expect(rowsText()).toHaveLength(0);
    expect(document.querySelector('.n-data-table__pagination')?.textContent || '').toContain('共 0 条');
    wrapper.unmount();
  });

  it('点击列头排序：首次升序，之后升序/降序切换', async () => {
    fetchStorageMock.mockResolvedValue(ROWS);
    const wrapper = await mountTab();
    const assetHeader = findHeader('资产编号');
    const rows = () => rowsText();

    assetHeader.querySelector('.n-data-table-sorter')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    expect(rows()[0]).toContain('ST-01');
    expect(rows()[1]).toContain('ST-02');

    findHeader('资产编号').querySelector('.n-data-table-sorter')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    expect(rows()[0]).toContain('ST-02');
    expect(rows()[1]).toContain('ST-01');

    findHeader('资产编号').querySelector('.n-data-table-sorter')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    expect(rows()[0]).toContain('ST-01');
    wrapper.unmount();
  });

  it('每页 50 条，可切到第 2 页，搜索后回到第 1 页', async () => {
    const manyRows: StorageRow[] = Array.from({ length: 51 }, (_, index) => ({
      asset_code: `ST-${String(index + 1).padStart(3, '0')}`,
      storage_type: 'EDS',
      manage_ip: `10.0.0.${index + 1}`,
      asset_owner: '张三',
      resource_group: 'RG1',
      location: '3F-A',
      status: 'ONLINE',
      remark: '',
    }));
    fetchStorageMock.mockResolvedValue(manyRows);
    const wrapper = await mountTab();

    expect(rowsText()).toHaveLength(50);
    expect(rowsText()[0]).toContain('ST-001');
    expect(document.querySelector('.n-data-table__pagination')?.textContent || '').toContain('第 1–50 条，共 51 条');

    const pageTwo = [...document.querySelectorAll('.n-pagination-item')]
      .find((item) => (item.textContent || '').trim() === '2') as HTMLElement | undefined;
    expect(pageTwo).toBeTruthy();
    pageTwo!.click();
    await flushPromises();
    await flushPromises();

    const pageTwoRows = rowsText();
    expect(pageTwoRows).toHaveLength(1);
    expect(pageTwoRows[0]).toContain('ST-051');
    expect(document.querySelector('.n-data-table__pagination')?.textContent || '').toContain('第 51–51 条，共 51 条');

    await wrapper.find('input[placeholder="搜索存储"]').setValue('ST-051');
    await flushPromises();
    const filteredRows = rowsText();
    expect(filteredRows).toHaveLength(1);
    expect(filteredRows[0]).toContain('ST-051');
    expect(document.querySelector('.n-data-table__pagination')?.textContent || '').toContain('共 1 条');
    expect(document.querySelector('.n-data-table__pagination')?.textContent || '').toContain('第 1–1 条');
    wrapper.unmount();
  });

  it('卸载后忽略仍返回的请求结果', async () => {
    let resolveFetch: (rows: StorageRow[]) => void = () => undefined;
    fetchStorageMock.mockImplementation(() => new Promise<StorageRow[]>((resolve) => {
      resolveFetch = resolve;
    }));
    const wrapper = mount(StorageTab, { attachTo: document.body });
    await flushPromises();
    wrapper.unmount();
    resolveFetch(ROWS);
    await flushPromises();
    expect(document.querySelector('.env-storage-table')).toBeNull();
    expect(document.body.textContent).not.toContain('ST-02');
  });
});
