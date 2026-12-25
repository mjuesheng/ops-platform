import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import EnvPipelineMatrix from './EnvPipelineMatrix.vue';
import type { EnvPipelineEnvRow, EnvPipelineSummary, EnvPipelineTimeRange } from './pipelineEnvModel';

const mocks = vi.hoisted(() => ({ getEnvPipelines: vi.fn() }));

vi.mock('../../api/pipeline', () => ({ getEnvPipelines: mocks.getEnvPipelines }));

interface MatrixExpose {
  load(force?: boolean): Promise<void>;
  setTimeRange(range: EnvPipelineTimeRange): void;
}

function iso(offsetDays: number, hour = 9, minute = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
}

function build(name: string, status: string, time: string): EnvPipelineSummary {
  return { name, recent_builds: [{ status, last_execution_time: time }] };
}

function row(envIp: string, pipelines: EnvPipelineSummary[]): EnvPipelineEnvRow {
  return { env_ip: envIp, product: 'HCI', version: '1.0', status: 'idle', pipelines };
}

function response(rows: EnvPipelineEnvRow[]) {
  return { success: true, data: rows };
}

function mountMatrix() {
  return mount(EnvPipelineMatrix, { attachTo: document.body });
}

function vmOf(wrapper: ReturnType<typeof mountMatrix>): MatrixExpose {
  return wrapper.vm as unknown as MatrixExpose;
}

const fixtureRows = (): EnvPipelineEnvRow[] => [
  row('192.0.2.10', [build('清单流水线 A', 'fail', iso(0, 9, 10))]),
  row('192.0.2.20', [build('清单流水线 B', 'success', iso(0, 9, 20))]),
];

describe('EnvPipelineMatrix 环境流水线矩阵', () => {
  beforeEach(() => {
    mocks.getEnvPipelines.mockReset();
  });

  it('默认今天视角加载并展示环境、流水线与统计', async () => {
    mocks.getEnvPipelines.mockResolvedValue(response(fixtureRows()));
    const wrapper = mountMatrix();

    await vmOf(wrapper).load();
    await flushPromises();

    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);
    expect(wrapper.find('.pipeline-view-label').text()).toBe('环境流水线矩阵');
    const buttons = wrapper.findAll('.matrix-range-btn');
    expect(buttons.map((button) => button.text())).toEqual(['今天', '昨天', '最近7天']);
    expect(wrapper.find('#env-matrix-btn-today').attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('#env-matrix-btn-yesterday').attributes('aria-pressed')).toBe('false');
    expect(wrapper.find('#env-matrix-btn-7days').attributes('aria-pressed')).toBe('false');

    const container = wrapper.find('#env-pipeline-matrix-container');
    expect(container.text()).toContain('192.0.2.10');
    expect(container.text()).toContain('清单流水线 A');
    expect(container.text()).toContain('192.0.2.20');
    expect(container.text()).toContain('清单流水线 B');
    expect(container.text()).toContain('今天');
    expect(container.text()).toContain('流水线徽章颜色对应状态');
    expect(container.find('.matrix-overview-env').text()).toBe('2');
    expect(container.find('.matrix-overview-fail').text()).toBe('1');
    expect(container.text()).toContain('条流水线');
    expect(container.findAll('.matrix-card')).toHaveLength(2);
    // 失败卡排在前面
    const cards = container.findAll('.matrix-card');
    expect(cards[0].find('.matrix-env-ip').text()).toBe('192.0.2.10');
    expect(cards[0].classes()).toContain('matrix-card-fail');
    expect(cards[0].findAll('.matrix-badge-label').map((item) => item.text())).toEqual(['失败']);
    expect(cards[1].findAll('.matrix-badge-label').map((item) => item.text())).toEqual(['通过']);
    expect(cards[0].text()).toContain('触发 1/1');
    wrapper.unmount();
  });

  it('重复 load 不重复请求，force 刷新才重新请求', async () => {
    mocks.getEnvPipelines.mockResolvedValue(response(fixtureRows()));
    const wrapper = mountMatrix();

    await vmOf(wrapper).load();
    await flushPromises();
    await vmOf(wrapper).load();
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);

    await vmOf(wrapper).load(true);
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it('加载中重复调用共享同一个请求', async () => {
    let resolveFetch: (value: unknown) => void = () => {};
    mocks.getEnvPipelines.mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    const wrapper = mountMatrix();

    const first = vmOf(wrapper).load();
    const second = vmOf(wrapper).load(true);
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);
    await nextTick();
    expect(wrapper.find('#env-pipeline-matrix-container').text()).toContain('加载中...');
    resolveFetch(response(fixtureRows()));
    await Promise.all([first, second]);
    await flushPromises();

    expect(wrapper.find('#env-pipeline-matrix-container').text()).toContain('清单流水线 A');
    wrapper.unmount();
  });

  it('点击昨天按钮切换时间范围并 emit time-range，矩阵容器文本含昨天', async () => {
    mocks.getEnvPipelines.mockResolvedValue(response(fixtureRows()));
    const wrapper = mountMatrix();

    await vmOf(wrapper).load();
    await flushPromises();
    const container = wrapper.find('#env-pipeline-matrix-container');
    expect(container.text()).not.toContain('昨天');

    await wrapper.find('#env-matrix-btn-yesterday').trigger('click');
    await nextTick();

    expect(container.text()).toContain('昨天');
    expect(wrapper.find('#env-matrix-btn-yesterday').attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('#env-matrix-btn-today').attributes('aria-pressed')).toBe('false');
    expect(wrapper.emitted('time-range')).toEqual([['yesterday']]);
    // 今天触发过的流水线在昨天视角下都视为未触发
    expect(container.findAll('.matrix-badge-label').map((item) => item.text())).toEqual(['未触发', '未触发']);
    expect(container.find('.matrix-overview-fail').text()).toBe('0');
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);

    await wrapper.find('#env-matrix-btn-today').trigger('click');
    await nextTick();
    expect(wrapper.emitted('time-range')).toEqual([['yesterday'], ['today']]);
    expect(container.text()).not.toContain('昨天');
    expect(container.findAll('.matrix-badge-label').map((item) => item.text())).toEqual(['失败', '通过']);
    wrapper.unmount();
  });

  it('setTimeRange 转发切换范围但不触发 time-range 事件', async () => {
    mocks.getEnvPipelines.mockResolvedValue(response(fixtureRows()));
    const wrapper = mountMatrix();

    await vmOf(wrapper).load();
    await flushPromises();
    vmOf(wrapper).setTimeRange('7days');
    await nextTick();

    expect(wrapper.find('#env-matrix-btn-7days').attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('#env-pipeline-matrix-container').text()).toContain('最近7天');
    expect(wrapper.emitted('time-range')).toBeUndefined();

    vmOf(wrapper).setTimeRange('today');
    await nextTick();
    expect(wrapper.find('#env-matrix-btn-today').attributes('aria-pressed')).toBe('true');
    // 重复设置同一范围与非法范围都保持不变
    vmOf(wrapper).setTimeRange('today');
    vmOf(wrapper).setTimeRange('bogus' as EnvPipelineTimeRange);
    await nextTick();
    expect(wrapper.find('#env-matrix-btn-today').attributes('aria-pressed')).toBe('true');
    expect(wrapper.emitted('time-range')).toBeUndefined();
    wrapper.unmount();
  });

  it('空数据时显示暂无数据占位', async () => {
    mocks.getEnvPipelines.mockResolvedValue(response([]));
    const wrapper = mountMatrix();

    await vmOf(wrapper).load();
    await flushPromises();

    const container = wrapper.find('#env-pipeline-matrix-container');
    expect(container.text()).toBe('暂无数据');
    expect(container.find('.matrix-card').exists()).toBe(false);
    wrapper.unmount();
  });

  it('接口错误、请求异常与重试成功依次给出可见反馈', async () => {
    mocks.getEnvPipelines
      .mockResolvedValueOnce({ success: false, error: '数据库异常' })
      .mockRejectedValueOnce(new Error('请求超时'))
      .mockResolvedValueOnce(response(fixtureRows()));
    const wrapper = mountMatrix();
    const container = wrapper.find('#env-pipeline-matrix-container');

    await vmOf(wrapper).load();
    await flushPromises();
    expect(container.text()).toBe('加载失败：数据库异常');
    expect(container.find('.matrix-state-error').exists()).toBe(true);

    await vmOf(wrapper).load();
    await flushPromises();
    expect(container.text()).toBe('加载失败：请求超时');

    await vmOf(wrapper).load();
    await flushPromises();
    expect(container.text()).toContain('清单流水线 A');
    expect(container.find('.matrix-state-error').exists()).toBe(false);
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(3);
    wrapper.unmount();
  });

  it('展示环境状态、产品版本、使用人以及无关联流水线提示', async () => {
    mocks.getEnvPipelines.mockResolvedValue(
      response([
        {
          env_ip: '192.0.2.30',
          product: 'SCP',
          version: '2.5',
          status: 'running',
          purpose: '验收',
          pipelines: [],
        },
      ]),
    );
    const wrapper = mountMatrix();

    await vmOf(wrapper).load();
    await flushPromises();

    const card = wrapper.find('.matrix-card');
    expect(card.find('.matrix-env-ip').text()).toBe('192.0.2.30');
    expect(card.find('.matrix-status').text()).toBe('● 在跑');
    expect(card.find('.matrix-status').classes()).toContain('pm-tone-run');
    expect(card.text()).toContain('SCP');
    expect(card.text()).toContain('v2.5');
    expect(card.text()).toContain('使用人: 验收');
    expect(card.find('.matrix-no-pipeline').text()).toBe('无关联流水线');
    expect(card.findAll('.matrix-badge')).toHaveLength(0);
    expect(card.text()).toContain('触发 0/0');
    expect(wrapper.find('#env-pipeline-matrix-container').text()).toContain('今天');
    wrapper.unmount();
  });

  it('状态异常的环境显示异常状态与失败统计', async () => {
    mocks.getEnvPipelines.mockResolvedValue(
      response([
        {
          env_ip: '192.0.2.40',
          product: 'HCI',
          version: '1.0',
          status: 'mystery',
          pipelines: [build('p-unknown', 'custom', iso(0, 8))],
        },
      ]),
    );
    const wrapper = mountMatrix();

    await vmOf(wrapper).load();
    await flushPromises();

    const card = wrapper.find('.matrix-card');
    expect(card.find('.matrix-status').text()).toBe('● 未知');
    expect(card.find('.matrix-badge-label').text()).toBe('custom');
    expect(card.text()).not.toContain('使用人');
    wrapper.unmount();
  });

  it('跨过本地零点后今天窗口自动刷新', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 25, 23, 59, 50));
    try {
      mocks.getEnvPipelines.mockResolvedValue(
        response([
          row('192.0.2.50', [
            build('跨天流水线', 'fail', new Date(2026, 11, 25, 23, 0, 0).toISOString()),
          ]),
        ]),
      );
      const wrapper = mountMatrix();
      await vmOf(wrapper).load();
      await nextTick();
      expect(wrapper.find('.matrix-overview-fail').text()).toBe('1');
      expect(wrapper.find('.matrix-badge-label').text()).toBe('失败');

      await vi.advanceTimersByTimeAsync(10000);
      await nextTick();

      expect(wrapper.find('.matrix-overview-fail').text()).toBe('0');
      expect(wrapper.find('.matrix-badge-label').text()).toBe('未触发');
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
