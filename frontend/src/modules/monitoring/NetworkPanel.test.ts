import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import type { NetworkOverview } from '../../api/monitor';

interface StubColumn {
  key?: string;
  title?: string;
  render?: (row: Record<string, unknown>) => unknown;
}

const api = vi.hoisted(() => ({
  getNetworkOverview: vi.fn(),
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

import NetworkPanel from './NetworkPanel.vue';

const OVERVIEW: NetworkOverview = {
  hci: {
    '6.12.0': {
      networks: [
        {
          ip: '10.0.0.1',
          totalRxMBps: 12.5,
          totalTxMBps: 3.2,
          rxErr: 0,
          txErr: 2,
          tcpConn: 15,
          interfaces: [
            { device: 'eth0', rx: 10, tx: 5 },
            { device: 'eth1', rx: 2, tx: 1 },
          ],
        },
        {
          ip: '10.0.0.2',
          totalRxMBps: 0,
          totalTxMBps: 0,
          tcpConn: 3,
          interfaces: [],
        },
      ],
    },
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  api.getNetworkOverview.mockResolvedValue({ code: 0, data: {} });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NetworkPanel · 网卡诊断面板', () => {
  it('加载中显示「加载网络数据...」，空数据时显示空态', async () => {
    let resolveOverview!: (value: { code: number; data: NetworkOverview }) => void;
    api.getNetworkOverview.mockImplementation(
      () =>
        new Promise<{ code: number; data: NetworkOverview }>((resolve) => {
          resolveOverview = resolve;
        }),
    );
    const w = mount(NetworkPanel);
    await flushPromises();

    expect(w.find('#network-table-container').exists()).toBe(true);
    expect(w.find('.network-state').text()).toBe('加载网络数据...');
    expect(w.find('.n-data-table-stub').exists()).toBe(false);

    resolveOverview({ code: 0, data: {} });
    await flushPromises();
    expect(w.find('.network-state').text()).toBe('暂无网络监控数据');
    expect(w.find('.n-data-table-stub').exists()).toBe(false);
    w.unmount();
  });

  it('接口返回 code 非 0 时显示「加载失败: …」', async () => {
    api.getNetworkOverview.mockResolvedValue({ code: 1, msg: '网络接口失败' });
    const w = mount(NetworkPanel);
    await flushPromises();

    expect(w.find('.network-error').text()).toBe('加载失败: 网络接口失败');
    expect(w.find('.n-data-table-stub').exists()).toBe(false);
    w.unmount();
  });

  it('接口异常时显示「加载异常: …」', async () => {
    api.getNetworkOverview.mockRejectedValue(new Error('超时了'));
    const w = mount(NetworkPanel);
    await flushPromises();

    expect(w.find('.network-error').text()).toBe('加载异常: 超时了');
    w.unmount();
  });

  it('数据展平为默认列行，渲染节点 IP、错误标记与接口 device: rx/tx 多行', async () => {
    api.getNetworkOverview.mockResolvedValue({ code: 0, data: OVERVIEW });
    const w = mount(NetworkPanel);
    await flushPromises();

    expect(w.findAll('thead th').map((th) => th.text())).toEqual([
      '产品',
      '版本',
      '节点 IP',
      '入错误',
      '出错误',
      '主要接口',
    ]);

    const rows = w.findAll('tbody tr');
    expect(rows).toHaveLength(2);

    const cells0 = rows[0].findAll('td');
    expect(cells0.map((cell) => cell.text()).slice(0, 5)).toEqual(['hci', '6.12.0', '10.0.0.1', '0', '2']);
    expect(cells0[2].find('.network-cell-ip').text()).toBe('10.0.0.1');
    expect(cells0[3].find('.network-cell-plain').text()).toBe('0');
    expect(cells0[4].find('.network-cell-err').text()).toBe('2');
    expect(
      cells0[5].findAll('.network-cell-interfaces div').map((line) => line.text()),
    ).toEqual(['eth0: 10/5', 'eth1: 2/1']);

    const cells1 = rows[1].findAll('td');
    expect(cells1.map((cell) => cell.text()).slice(0, 5)).toEqual(['hci', '6.12.0', '10.0.0.2', '-', '-']);
    expect(cells1[3].find('.network-cell-plain').text()).toBe('-');
    expect(cells1[4].find('.network-cell-plain').text()).toBe('-');
    expect(cells1[5].findAll('.network-cell-interfaces div')).toHaveLength(0);
    w.unmount();
  });
});
