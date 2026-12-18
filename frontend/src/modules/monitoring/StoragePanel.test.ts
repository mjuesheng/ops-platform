import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import type { StorageOverview } from '../../api/monitor';

interface StubColumn {
  key?: string;
  title?: string;
  render?: (row: Record<string, unknown>) => unknown;
}

const api = vi.hoisted(() => ({
  getStorageOverview: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NDataTable: defineComponent({
      props: ['columns', 'data', 'rowKey', 'pagination', 'bordered', 'singleLine', 'scrollX', 'size'],
      setup(props) {
        return () => {
          const columns = (props.columns ?? []) as StubColumn[];
          const rows = (props.data ?? []) as Array<Record<string, unknown>>;
          return h('table', { class: 'n-data-table-stub' }, [
            h(
              'thead',
              {},
              columns.map((column) => h('th', { key: column.key ?? column.title ?? '' }, column.title ?? '')),
            ),
            h(
              'tbody',
              {},
              rows.map((row, rowIndex) =>
                h(
                  'tr',
                  { key: rowIndex },
                  columns.map((column) => {
                    const cell =
                      typeof column.render === 'function'
                        ? column.render(row)
                        : String(row[column.key ?? ''] ?? '-');
                    return h(
                      'td',
                      { key: `${rowIndex}-${column.key ?? ''}` },
                      typeof cell === 'string' ? cell : (cell as ReturnType<typeof h>),
                    );
                  }),
                ),
              ),
            ),
          ]);
        };
      },
    }),
  };
});

vi.mock('../../api/monitor', () => api);

import StoragePanel from './StoragePanel.vue';

const OVERVIEW: StorageOverview = {
  hci: {
    '6.12.0': {
      storages: [
        {
          ip: '10.0.0.1',
          filesystems: [
            { mount: '/', usage: 85, sizeGB: 100, availGB: 15, inode: 50 },
            { mount: '/data', usage: 65, sizeGB: 200, availGB: 70, inode: 90 },
          ],
        },
        {
          ip: '10.0.0.2',
          filesystems: [{ mount: '/var', usage: 20, sizeGB: 50, availGB: 40, inode: 70 }],
        },
      ],
    },
  },
  scp: {
    '6.11.6': {
      storages: [{ ip: '10.0.0.3', filesystems: [] }],
    },
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  api.getStorageOverview.mockResolvedValue({ code: 0, data: {} });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('StoragePanel · 存储容量诊断面板', () => {
  it('加载中显示「加载存储数据...」，空数据时显示空态', async () => {
    let resolveOverview!: (value: { code: number; data: StorageOverview }) => void;
    api.getStorageOverview.mockImplementation(
      () =>
        new Promise<{ code: number; data: StorageOverview }>((resolve) => {
          resolveOverview = resolve;
        }),
    );
    const w = mount(StoragePanel);
    await flushPromises();

    expect(w.find('#storage-table-container').exists()).toBe(true);
    expect(w.find('.storage-state').text()).toBe('加载存储数据...');
    expect(w.find('.n-data-table-stub').exists()).toBe(false);

    resolveOverview({ code: 0, data: {} });
    await flushPromises();
    expect(w.find('.storage-state').text()).toBe('暂无存储监控数据');
    expect(w.find('.n-data-table-stub').exists()).toBe(false);
    w.unmount();
  });

  it('接口返回 code 非 0 时显示「加载失败: …」', async () => {
    api.getStorageOverview.mockResolvedValue({ code: 1, msg: '存储接口失败' });
    const w = mount(StoragePanel);
    await flushPromises();

    expect(w.find('.storage-error').text()).toBe('加载失败: 存储接口失败');
    expect(w.find('.n-data-table-stub').exists()).toBe(false);
    w.unmount();
  });

  it('接口异常时显示「加载异常: …」', async () => {
    api.getStorageOverview.mockRejectedValue(new Error('网络断了'));
    const w = mount(StoragePanel);
    await flushPromises();

    expect(w.find('.storage-error').text()).toBe('加载异常: 网络断了');
    w.unmount();
  });

  it('数据展平为表格行，节点 IP 等宽着色并按 usage/inode 阈值着色', async () => {
    api.getStorageOverview.mockResolvedValue({ code: 0, data: OVERVIEW });
    const w = mount(StoragePanel);
    await flushPromises();

    expect(w.findAll('thead th').map((th) => th.text())).toEqual([
      '产品',
      '版本',
      '节点 IP',
      '挂载点',
      '使用率',
      '大小',
      '可用空间',
      'inode使用',
    ]);

    const rows = w.findAll('tbody tr');
    expect(rows).toHaveLength(3);

    const cells0 = rows[0].findAll('td');
    expect(cells0.map((cell) => cell.text())).toEqual([
      'hci',
      '6.12.0',
      '10.0.0.1',
      '/',
      '85%',
      '100 GB',
      '15 GB',
      '50%',
    ]);
    expect(cells0[2].find('.storage-cell-ip').text()).toBe('10.0.0.1');
    expect(cells0[4].find('.storage-val-red').text()).toBe('85%');
    expect(cells0[7].find('.storage-val-normal').text()).toBe('50%');

    const cells1 = rows[1].findAll('td');
    expect(cells1.map((cell) => cell.text())).toEqual([
      'hci',
      '6.12.0',
      '10.0.0.1',
      '/data',
      '65%',
      '200 GB',
      '70 GB',
      '90%',
    ]);
    expect(cells1[4].find('.storage-val-yellow').text()).toBe('65%');
    expect(cells1[7].find('.storage-val-red').text()).toBe('90%');

    const cells2 = rows[2].findAll('td');
    expect(cells2.map((cell) => cell.text())).toEqual([
      'hci',
      '6.12.0',
      '10.0.0.2',
      '/var',
      '20%',
      '50 GB',
      '40 GB',
      '70%',
    ]);
    expect(cells2[4].find('.storage-val-green').text()).toBe('20%');
    expect(cells2[7].find('.storage-val-yellow').text()).toBe('70%');
    w.unmount();
  });

  it('仅有空节点/空文件系统时不渲染表格而是显示空态', async () => {
    api.getStorageOverview.mockResolvedValue({
      code: 0,
      data: { hci: { '6.12.0': { storages: [{ ip: '10.0.0.1', filesystems: [] }] } } },
    });
    const w = mount(StoragePanel);
    await flushPromises();

    expect(w.find('.storage-state').text()).toBe('暂无存储监控数据');
    expect(w.findAll('tbody tr')).toHaveLength(0);
    w.unmount();
  });
});
