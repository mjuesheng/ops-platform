import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import type { OpsOverviewEnvItem, OpsOverviewRangeStat, OpsOverviewStatsResponse, OpsOverviewSummary } from '../../api/ops';

interface StubColumn {
  key?: string;
  title?: string;
  render?: (row: Record<string, unknown>) => unknown;
}

const api = vi.hoisted(() => ({
  getOpsOverviewStats: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      name: 'NButton',
      props: ['size', 'secondary', 'text', 'quaternary', 'tertiary', 'disabled'],
      emits: ['click'],
      setup(_props, { slots, emit }) {
        return () => h(
          'button',
          {
            class: 'n-button-stub',
            type: 'button',
            onClick: (event: MouseEvent) => emit('click', event),
          },
          slots.default?.(),
        );
      },
    }),
    NDataTable: defineComponent({
      name: 'NDataTable',
      props: ['columns', 'data', 'rowKey', 'bordered', 'size', 'singleLine', 'pagination'],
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
              rows.map((row, rowIndex) => h(
                'tr',
                { key: rowIndex },
                columns.map((column) => {
                  const cell = typeof column.render === 'function'
                    ? column.render(row)
                    : String(row[column.key ?? ''] ?? '-');
                  return h(
                    'td',
                    { key: `${rowIndex}-${column.key ?? ''}`, class: column.key ?? '' },
                    typeof cell === 'string' ? cell : (cell as ReturnType<typeof h>),
                  );
                }),
              )),
            ),
          ]);
        };
      },
    }),
  };
});

vi.mock('../../api/ops', () => api);

import OpsOverviewTab from './OpsOverviewTab.vue';

const BASE_RANGES: OpsOverviewRangeStat[] = [
  { key: 'today', label: '今日', runs: 12, pass: 10, fail: 2, rate: 83 },
  { key: 'yesterday', label: '昨日', runs: 8, pass: 4, fail: 4, rate: 50 },
  { key: '7days', label: '近7天', runs: 60, pass: 55, fail: 5, rate: 92 },
];

const BASE_SUMMARY: OpsOverviewSummary = {
  envCount: 9,
  runs: 12,
  pass: 10,
  fail: 2,
  rate: 83,
  aiRuns: 4,
  expectedEnvs: 20,
  inspectedEnvs: 15,
  uninspectedCount: 6,
  problemCount: 6,
  unconfirmedCount: 6,
};

const EMPTY_SUMMARY: OpsOverviewSummary = {
  envCount: 0,
  runs: 0,
  pass: 0,
  fail: 0,
  rate: 0,
  aiRuns: 0,
  expectedEnvs: 0,
  inspectedEnvs: 0,
  uninspectedCount: 0,
  problemCount: 0,
  unconfirmedCount: 0,
};

function makeEnvs(prefix: string, count: number, maintainer: string): OpsOverviewEnvItem[] {
  return Array.from({ length: count }, (_, index) => ({
    env_ip: `${prefix}.${index + 1}`,
    maintainer,
  }));
}

function makeOverview(overrides: Partial<OpsOverviewStatsResponse> = {}): OpsOverviewStatsResponse {
  return {
    ranges: BASE_RANGES.map((item) => ({ ...item })),
    summary: { ...BASE_SUMMARY },
    failTops: [
      { env_ip: '10.0.0.1', runs: 7, fail_ulog_total: 8, total_ulog_total: 10, last_time: '2026-12-28 10:00:00' },
      { env_ip: '10.0.0.2', runs: 2, fail_ulog_total: 4, total_ulog_total: 9 },
    ],
    recentEvents: [
      {
        id: 101,
        env_ip: '10.0.0.1',
        test_type: 'AI 巡检',
        status: 'failed',
        total: 10,
        suspected_bug: 2,
        pending: 1,
        create_time: '2026-12-28T10:00:00',
      },
      {
        id: 102,
        env_ip: '10.0.0.2',
        test_type: '',
        status: 'ai_processing',
        total: 5,
        suspected_bug: 0,
        pending: 3,
        create_time: '',
      },
      {
        id: 103,
        env_ip: '',
        test_type: '手动巡检',
        status: 'success',
        total: 8,
        suspected_bug: 0,
        pending: 0,
        create_time: '2026-12-27T09:00:00',
      },
    ],
    maintainerCoverage: [
      { maintainer: '张三', expected: 10, inspected: 10, problem: 0, unconfirmed: 0, rate: 100, problemRate: 0 },
      { maintainer: '李四', expected: 10, inspected: 5, problem: 3, unconfirmed: 2, rate: 50, problemRate: 30 },
    ],
    uninspectedEnvs: makeEnvs('10.1.0', 6, '张三'),
    problemEnvs: makeEnvs('10.2.0', 6, '李四'),
    unconfirmedEnvs: makeEnvs('10.3.0', 6, '王五'),
    ...overrides,
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('OpsOverviewTab 运维总览', () => {
  beforeEach(() => {
    api.getOpsOverviewStats.mockReset();
  });

  it('挂载（active）时加载并渲染范围卡、summary、巡检完成度、覆盖卡、失败 Top8 与最近事件', async () => {
    api.getOpsOverviewStats.mockResolvedValue(makeOverview());
    const wrapper = mount(OpsOverviewTab, { props: { active: true } });
    expect(wrapper.find('#ops-overview-root').exists()).toBe(true);
    await flushPromises();
    expect(api.getOpsOverviewStats).toHaveBeenCalledTimes(1);
    expect(api.getOpsOverviewStats).toHaveBeenCalledWith('today', expect.any(AbortSignal));

    const rangeCards = wrapper.findAll('.overview-range-card');
    expect(rangeCards).toHaveLength(3);
    const activeCard = wrapper.find('.overview-range-card.active');
    expect(activeCard.text()).toContain('今日');
    expect(activeCard.text()).toContain('当前视图');
    expect(activeCard.text()).toContain('巡检次数');
    expect(activeCard.text()).toContain('✓ 通过');
    expect(activeCard.text()).toContain('✕ 失败');
    expect(activeCard.text()).toContain('通过率');
    expect(activeCard.find('.range-rate-value').text()).toBe('83%');
    expect(activeCard.find('.range-rate-value').attributes('style')).toContain('var(--g)');
    expect(rangeCards[1].text()).not.toContain('当前视图');
    expect(rangeCards[1].find('.range-rate-value').text()).toBe('50%');
    expect(rangeCards[1].find('.range-rate-value').attributes('style')).toContain('var(--o)');

    const summaryText = wrapper.find('.overview-summary-bar').text();
    expect(summaryText).toContain('环境数 9');
    expect(summaryText).toContain('当前时段巡检 12 次');
    expect(summaryText).toContain('通过 10');
    expect(summaryText).toContain('失败 2');
    expect(summaryText).toContain('AI 运维 4 次');

    const coveragePanel = wrapper.find('.overview-coverage-panel');
    expect(coveragePanel.text()).toContain('巡检完成度（按使用人）');
    expect(coveragePanel.text()).toContain('应巡 20 · 已巡 15 · 有问题 6 · 待确认 6（今天）');
    expect(wrapper.findAll('.n-data-table-stub th').map((th) => th.text())).toEqual([
      '使用人',
      '应巡',
      '已巡',
      '有问题',
      '待确认',
      '完成率',
      '问题率',
    ]);
    const coverageRows = wrapper.findAll('.n-data-table-stub tbody tr');
    expect(coverageRows).toHaveLength(2);
    expect(coverageRows[0].text()).toContain('张三');
    expect(coverageRows[0].find('.coverage-progress-value').text()).toBe('100%');
    expect(coverageRows[1].text()).toContain('李四');
    expect(coverageRows[1].findAll('.coverage-progress-value').map((node) => node.text())).toEqual(['50%', '30%']);
    expect(coverageRows[1].findAll('.coverage-cell--danger')).toHaveLength(1);
    expect(coverageRows[1].findAll('.coverage-cell--warn')).toHaveLength(1);

    const coverageCards = wrapper.findAll('.overview-coverage-card');
    expect(coverageCards).toHaveLength(3);
    expect(coverageCards[0].text()).toContain('未巡检环境');
    expect(coverageCards[0].text()).toContain('查看全部 6 个 →');
    expect(coverageCards[0].findAll('.coverage-env-row')).toHaveLength(5);
    expect(coverageCards[0].find('.coverage-env-ip').attributes('title')).toBe('10.1.0.1');
    expect(coverageCards[0].find('.coverage-env-maintainer').text()).toBe('张三');
    expect(coverageCards[1].text()).toContain('巡检有问题');
    expect(coverageCards[2].text()).toContain('待人工确认');

    expect(wrapper.text()).toContain('按当前时段 今日 聚合');
    const failRows = wrapper.findAll('.fail-top-row');
    expect(failRows).toHaveLength(2);
    expect(failRows[0].text()).toContain('10.0.0.1');
    expect(failRows[0].text()).toContain('7 次巡检');
    expect(failRows[0].text()).toContain('8 失败');
    expect(failRows[0].text()).toContain('/10 操作');
    expect(failRows[0].find('.fail-top-fill').attributes('style')).toContain('width: 100%');
    expect(failRows[1].find('.fail-top-fill').attributes('style')).toContain('width: 50%');

    const eventRows = wrapper.findAll('.recent-event-row');
    expect(eventRows).toHaveLength(3);
    expect(eventRows[0].find('.event-status').text()).toBe('失败');
    expect(eventRows[0].find('.event-status').classes()).toContain('event-status--fail');
    expect(eventRows[0].find('.event-summary').text()).toBe('共 10 项 / 疑似BUG 2 / 待确认 1');
    expect(eventRows[0].find('.event-dot').attributes('style')).toContain('var(--r)');
    expect(eventRows[1].find('.event-status').text()).toBe('进行中');
    expect(eventRows[1].find('.event-status').classes()).toContain('event-status--running');
    expect(eventRows[1].find('.event-type').text()).toBe('AI 巡检');
    expect(eventRows[1].find('.event-time').text()).toBe('-');
    expect(eventRows[1].find('.event-dot').attributes('style')).toContain('var(--c)');
    expect(eventRows[2].find('.event-ip').text()).toBe('-');
    expect(eventRows[2].find('.event-status').text()).toBe('完成');
    expect(eventRows[2].find('.event-status').classes()).toContain('event-status--done');
    wrapper.unmount();
  });

  it('切换 range 重新请求并更新当前视图与覆盖区范围文案', async () => {
    api.getOpsOverviewStats.mockImplementation((range: string) => Promise.resolve(makeOverview({
      summary: { ...BASE_SUMMARY, envCount: range === '7days' ? 70 : 9 },
    })));
    const wrapper = mount(OpsOverviewTab, { props: { active: true } });
    await flushPromises();
    expect(api.getOpsOverviewStats).toHaveBeenLastCalledWith('today', expect.any(AbortSignal));

    await wrapper.findAll('.overview-range-card')[2].trigger('click');
    await flushPromises();
    expect(api.getOpsOverviewStats).toHaveBeenCalledTimes(2);
    expect(api.getOpsOverviewStats).toHaveBeenLastCalledWith('7days', expect.any(AbortSignal));

    const activeCards = wrapper.findAll('.overview-range-card.active');
    expect(activeCards).toHaveLength(1);
    expect(activeCards[0].text()).toContain('近7天');
    expect(wrapper.find('.overview-summary-bar').text()).toContain('环境数 70');
    expect(wrapper.find('.overview-coverage-panel').text()).toContain('（近 7 天）');
    expect(wrapper.text()).toContain('按当前时段 近7天 聚合');
    wrapper.unmount();
  });

  it('空数据展示旧空态文案', async () => {
    api.getOpsOverviewStats.mockResolvedValue(makeOverview({
      summary: { ...EMPTY_SUMMARY },
      failTops: [],
      recentEvents: [],
      maintainerCoverage: [],
      uninspectedEnvs: [],
      problemEnvs: [],
      unconfirmedEnvs: [],
    }));
    const wrapper = mount(OpsOverviewTab, { props: { active: true } });
    await flushPromises();

    expect(wrapper.find('.overview-coverage-panel').text()).toContain('暂无使用人数据');
    expect(wrapper.find('.n-data-table-stub').exists()).toBe(false);
    const coverageCards = wrapper.findAll('.overview-coverage-card');
    expect(coverageCards).toHaveLength(3);
    expect(coverageCards[0].text()).toContain('所有应巡环境已巡检');
    expect(coverageCards[1].text()).toContain('当前时段巡检均正常');
    expect(coverageCards[2].text()).toContain('当前时段已全部确认');
    expect(wrapper.find('.coverage-more').exists()).toBe(false);
    expect(wrapper.text()).toContain('暂无失败数据');
    expect(wrapper.text()).toContain('暂无巡检记录');
    expect(wrapper.find('.overview-summary-bar').text()).toContain('环境数 0');
    wrapper.unmount();
  });

  it('请求失败显示可见错误态，refresh 可恢复', async () => {
    api.getOpsOverviewStats.mockRejectedValueOnce(new Error('HTTP 500'));
    const wrapper = mount(OpsOverviewTab, { props: { active: true } });
    await flushPromises();

    const errorBox = wrapper.find('.overview-state--error');
    expect(errorBox.exists()).toBe(true);
    expect(errorBox.text()).toBe('加载失败: HTTP 500');
    expect(wrapper.find('.overview-triplet').exists()).toBe(false);

    api.getOpsOverviewStats.mockResolvedValueOnce(makeOverview());
    const vm = wrapper.vm as unknown as { refresh: () => Promise<void> };
    await vm.refresh();
    await flushPromises();
    expect(api.getOpsOverviewStats).toHaveBeenCalledTimes(2);
    expect(wrapper.find('.overview-state--error').exists()).toBe(false);
    expect(wrapper.find('.overview-summary-bar').exists()).toBe(true);
    wrapper.unmount();
  });

  it('点击三张覆盖卡「查看全部」分别 emit view-envs', async () => {
    api.getOpsOverviewStats.mockResolvedValue(makeOverview());
    const wrapper = mount(OpsOverviewTab, { props: { active: true } });
    await flushPromises();

    const moreButtons = wrapper.findAll('.coverage-more');
    expect(moreButtons).toHaveLength(3);
    expect(moreButtons.map((button) => button.text())).toEqual([
      '查看全部 6 个 →',
      '查看全部 6 个 →',
      '查看全部 6 个 →',
    ]);
    await moreButtons[0].trigger('click');
    await moreButtons[1].trigger('click');
    await moreButtons[2].trigger('click');
    expect(wrapper.emitted('view-envs')).toEqual([['uninspected'], ['problem'], ['unconfirmed']]);
    wrapper.unmount();
  });

  it('点击最近巡检事件「详情」emit view-detail', async () => {
    api.getOpsOverviewStats.mockResolvedValue(makeOverview());
    const wrapper = mount(OpsOverviewTab, { props: { active: true } });
    await flushPromises();

    const eventRows = wrapper.findAll('.recent-event-row');
    expect(eventRows[0].find('.n-button-stub').text()).toBe('详情 →');
    await eventRows[1].find('.n-button-stub').trigger('click');
    expect(wrapper.emitted('view-detail')).toEqual([[102]]);
    wrapper.unmount();
  });

  it('active=false 时不加载，active 变 true 才请求并再次激活可重新加载', async () => {
    api.getOpsOverviewStats.mockResolvedValue(makeOverview());
    const wrapper = mount(OpsOverviewTab, { props: { active: false } });
    await flushPromises();
    expect(api.getOpsOverviewStats).not.toHaveBeenCalled();
    expect(wrapper.find('#ops-overview-root').exists()).toBe(true);

    await wrapper.setProps({ active: true });
    await flushPromises();
    expect(api.getOpsOverviewStats).toHaveBeenCalledTimes(1);
    expect(api.getOpsOverviewStats).toHaveBeenCalledWith('today', expect.any(AbortSignal));
    expect(wrapper.find('.overview-summary-bar').exists()).toBe(true);

    await wrapper.setProps({ active: false });
    await wrapper.setProps({ active: true });
    await flushPromises();
    expect(api.getOpsOverviewStats).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it('加载中显示占位；重新激活产生竞态时旧响应不覆盖新结果', async () => {
    const first = createDeferred<OpsOverviewStatsResponse>();
    const second = createDeferred<OpsOverviewStatsResponse>();
    const signals: AbortSignal[] = [];
    api.getOpsOverviewStats
      .mockImplementationOnce((_range: string, signal?: AbortSignal) => {
        if (signal) signals.push(signal);
        return first.promise;
      })
      .mockImplementationOnce((_range: string, signal?: AbortSignal) => {
        if (signal) signals.push(signal);
        return second.promise;
      });

    const wrapper = mount(OpsOverviewTab, { props: { active: true } });
    await nextTick();
    expect(wrapper.find('.overview-state').text()).toBe('加载中...');
    expect(wrapper.find('.overview-triplet').exists()).toBe(false);

    await wrapper.setProps({ active: false });
    await wrapper.setProps({ active: true });
    expect(api.getOpsOverviewStats).toHaveBeenCalledTimes(2);
    expect(signals[0].aborted).toBe(true);
    expect(wrapper.find('.overview-state').text()).toBe('加载中...');

    second.resolve(makeOverview({ summary: { ...BASE_SUMMARY, envCount: 77 } }));
    await flushPromises();
    expect(wrapper.find('.overview-summary-bar').text()).toContain('环境数 77');

    first.resolve(makeOverview({ summary: { ...BASE_SUMMARY, envCount: 11 } }));
    await flushPromises();
    expect(wrapper.find('.overview-summary-bar').text()).toContain('环境数 77');
    expect(wrapper.text()).not.toContain('环境数 11');
    expect(wrapper.find('.overview-state--error').exists()).toBe(false);
    wrapper.unmount();
  });

  it('卸载时中止在途请求并忽略迟到响应', async () => {
    const pending = createDeferred<OpsOverviewStatsResponse>();
    let capturedSignal: AbortSignal | undefined;
    api.getOpsOverviewStats.mockImplementation((_range: string, signal?: AbortSignal) => {
      capturedSignal = signal;
      return pending.promise;
    });
    const wrapper = mount(OpsOverviewTab, { props: { active: true } });
    await nextTick();
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal?.aborted).toBe(false);

    wrapper.unmount();
    expect(capturedSignal?.aborted).toBe(true);
    pending.resolve(makeOverview());
    await flushPromises();
    expect(api.getOpsOverviewStats).toHaveBeenCalledTimes(1);
  });
});
