import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import type { MysqlMonitorOverview } from '../../api/monitor';

interface StubColumn {
  key?: string;
  title?: string;
  render?: (row: Record<string, unknown>) => unknown;
}

const messageMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const api = vi.hoisted(() => ({
  getMysqlMonitorOverview: vi.fn(),
  checkMysqlMonitor: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      props: ['size', 'type', 'loading', 'disabled'],
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () =>
          h(
            'button',
            {
              type: 'button',
              disabled: Boolean(props.disabled),
              onClick: () => emit('click'),
            },
            [slots.icon?.(), slots.default?.()],
          );
      },
    }),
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
    useMessage: () => messageMock,
  };
});

vi.mock('../../api/monitor', () => api);

import MysqlProcPanel from './MysqlProcPanel.vue';

beforeEach(() => {
  vi.resetAllMocks();
  api.getMysqlMonitorOverview.mockResolvedValue({ run_at: '', envs: [], targets: [] });
  api.checkMysqlMonitor.mockResolvedValue({ summary: { total: 0, hit: 0 } });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MysqlProcPanel · MySQL 进程诊断面板', () => {
  it('加载中显示「加载中...」，完成后显示最近检查时间与工具条提示', async () => {
    let resolveOverview!: (value: MysqlMonitorOverview) => void;
    api.getMysqlMonitorOverview.mockImplementation(
      () =>
        new Promise<MysqlMonitorOverview>((resolve) => {
          resolveOverview = resolve;
        }),
    );
    const w = mount(MysqlProcPanel);
    await flushPromises();

    expect(w.find('#mp-content').text()).toBe('加载中...');
    expect(w.find('#mp-run-at').text()).toBe('尚未执行过检查');
    expect(w.text()).toContain('每天 05:00 自动检查；只检查已在「批量操作 → mysql 进程监控」中部署过的环境');

    resolveOverview({ run_at: '2026-01-01 05:00', envs: [], targets: [] });
    await flushPromises();
    expect(w.find('#mp-run-at').text()).toBe('最近检查：2026-01-01 05:00');
    w.unmount();
  });

  it('加载失败时显示「加载失败: …」错误文案', async () => {
    api.getMysqlMonitorOverview.mockRejectedValue(new Error('接口异常'));
    const w = mount(MysqlProcPanel);
    await flushPromises();

    expect(w.find('.mp-error').text()).toBe('加载失败: 接口异常');
    expect(w.find('#mp-content').text()).toBe('加载失败: 接口异常');
    w.unmount();
  });

  it('无数据时显示空态引导，已部署目标非空时追加提示', async () => {
    const w = mount(MysqlProcPanel);
    await flushPromises();
    expect(w.text()).toContain('暂无 mysql 进程监控数据');
    expect(w.text()).toContain(
      '先到「批量操作 → 🐬 mysql 进程监控」勾选环境并发起部署，探针跑起来后这里才会有数据',
    );
    expect(w.text()).not.toContain('已部署');
    w.unmount();

    api.getMysqlMonitorOverview.mockResolvedValue({
      run_at: '',
      envs: [],
      targets: [{ ip: '10.0.0.1' }, { ip: '10.0.0.2' }],
    });
    const w2 = mount(MysqlProcPanel);
    await flushPromises();
    expect(w2.text()).toContain('已部署 2 个环境，尚无检查结果');
    w2.unmount();
  });

  it('有数据时渲染统计条与表格行（状态、命中节点、样本/原因）', async () => {
    const overview: MysqlMonitorOverview = {
      run_at: '2026-01-01 05:00',
      targets: [{ ip: '10.0.0.1' }],
      envs: [
        {
          cluster_ip: '10.0.0.1',
          env_name: 'env-a',
          arch: 'x86_64',
          status: 'ok',
          hit_nodes: ['10.0.0.1', '10.0.0.2'],
          total_nodes: 3,
          sample: 'mysqld --user=mysql',
        },
        {
          cluster_ip: '10.0.0.2',
          env_name: 'env-b',
          arch: 'aarch64',
          status: 'unknown',
          unknown_nodes: ['10.0.0.9'],
          total_nodes: 3,
        },
        {
          cluster_ip: '10.0.0.3',
          status: 'absent',
          total_nodes: 2,
          error_msg: '未发现进程',
        },
      ],
    };
    api.getMysqlMonitorOverview.mockResolvedValue(overview);
    const w = mount(MysqlProcPanel);
    await flushPromises();

    const summary = w.find('.mp-summary');
    expect(summary.text()).toContain('环境 3');
    expect(summary.text()).toContain('有 mysql 进程 1');
    expect(summary.text()).toContain('无 1');
    expect(summary.text()).toContain('未就绪 1');
    expect(summary.text()).toContain('已部署目标 1');
    expect(summary.find('.mp-count-red').exists()).toBe(true);
    expect(summary.find('.mp-count-green').exists()).toBe(true);
    expect(summary.find('.mp-count-yellow').exists()).toBe(true);

    const rows = w.findAll('tbody tr');
    expect(rows).toHaveLength(3);
    expect(rows[0].find('.mp-cell-mono').text()).toBe('10.0.0.1');
    expect(rows[0].text()).toContain('env-a');
    expect(rows[0].text()).toContain('x86_64');
    expect(rows[0].find('.mp-cell-status').text()).toBe('有 mysql 进程');
    expect(rows[0].text()).toContain('10.0.0.1、10.0.0.2');
    expect(rows[0].find('.mp-cell-sample').text()).toBe('mysqld --user=mysql');
    expect(rows[1].find('.mp-cell-status').text()).toBe('未就绪');
    expect(rows[1].text()).toContain('未就绪：10.0.0.9');
    expect(rows[1].find('.mp-cell-sample').text()).toBe('-');
    expect(rows[2].find('.mp-cell-status').text()).toBe('无');
    expect(rows[2].text()).toContain('2 个节点');
    expect(rows[2].find('.mp-cell-sample').text()).toBe('未发现进程');
    w.unmount();
  });

  it('点击立即检查：按钮禁用并显示读取提示，完成后 toast 并重新加载概览', async () => {
    let resolveCheck!: (value: MysqlMonitorOverview) => void;
    api.checkMysqlMonitor.mockImplementation(
      () =>
        new Promise<MysqlMonitorOverview>((resolve) => {
          resolveCheck = resolve;
        }),
    );
    const w = mount(MysqlProcPanel);
    await flushPromises();

    const button = w.find('#mp-check-btn');
    expect(button.text()).toBe('立即检查');
    expect(button.attributes('disabled')).toBeUndefined();
    await button.trigger('click');
    await flushPromises();

    expect(api.checkMysqlMonitor).toHaveBeenCalledTimes(1);
    expect(w.find('#mp-content').text()).toBe('正在逐节点读取探针日志...');
    expect(w.find('#mp-check-btn').attributes('disabled')).toBeDefined();

    resolveCheck({ summary: { total: 2, hit: 1 } });
    await flushPromises();
    expect(messageMock.warning).toHaveBeenCalledWith('检查完成：2 个环境，有 mysql 1 个');
    expect(api.getMysqlMonitorOverview).toHaveBeenCalledTimes(2);
    expect(w.find('#mp-check-btn').attributes('disabled')).toBeUndefined();
    w.unmount();
  });

  it('检查完成但无命中时用成功 toast 提示', async () => {
    api.checkMysqlMonitor.mockResolvedValue({ summary: { total: 3, hit: 0 } });
    const w = mount(MysqlProcPanel);
    await flushPromises();

    await w.find('#mp-check-btn').trigger('click');
    await flushPromises();
    expect(messageMock.success).toHaveBeenCalledWith('检查完成：3 个环境，有 mysql 0 个');
    expect(messageMock.warning).not.toHaveBeenCalled();
    w.unmount();
  });

  it('检查失败时 toast 提示并在内容区显示「检查失败: …」', async () => {
    api.checkMysqlMonitor.mockRejectedValue(new Error('探针不可达'));
    const w = mount(MysqlProcPanel);
    await flushPromises();

    await w.find('#mp-check-btn').trigger('click');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('检查失败: 探针不可达');
    expect(w.find('.mp-error').text()).toBe('检查失败: 探针不可达');
    expect(w.find('#mp-check-btn').attributes('disabled')).toBeUndefined();
    expect(api.getMysqlMonitorOverview).toHaveBeenCalledTimes(1);
    w.unmount();
  });
});
