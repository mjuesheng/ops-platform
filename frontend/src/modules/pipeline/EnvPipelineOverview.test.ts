import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import EnvPipelineOverview from './EnvPipelineOverview.vue';
import type { EnvPipelineEnvRow, EnvPipelineSummary } from './pipelineEnvModel';

const mocks = vi.hoisted(() => ({ getEnvPipelines: vi.fn() }));

vi.mock('../../api/pipeline', () => ({ getEnvPipelines: mocks.getEnvPipelines }));

interface OverviewExpose {
  load(force?: boolean): Promise<void>;
  open(): Promise<void>;
  isOpen(): boolean;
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

function mountOverview() {
  return mount(EnvPipelineOverview, { attachTo: document.body });
}

function vmOf(wrapper: ReturnType<typeof mountOverview>): OverviewExpose {
  return wrapper.vm as unknown as OverviewExpose;
}

/** 模拟用户展开 details：jsdom 在 open 状态变化后异步派发 toggle 事件。 */
async function expandDetails(wrapper: ReturnType<typeof mountOverview>) {
  const details = wrapper.find('#pipeline-overview-details');
  (details.element as HTMLDetailsElement).open = true;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flushPromises();
}

describe('EnvPipelineOverview 运行总览', () => {
  beforeEach(() => {
    mocks.getEnvPipelines.mockReset();
  });

  it('默认折叠且不请求接口', () => {
    const wrapper = mountOverview();
    const details = wrapper.find('#pipeline-overview-details');
    expect(details.exists()).toBe(true);
    expect((details.element as HTMLDetailsElement).open).toBe(false);
    expect(wrapper.find('summary').text()).toContain('运行总览');
    expect(wrapper.find('#env-pipeline-count').text()).toBe('');
    expect(mocks.getEnvPipelines).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('展开运行总览时加载数据并展示通过率、环境概览与环境时间线', async () => {
    const rows = [
      row('192.0.2.10', [build('清单流水线 A', 'failed', iso(0, 9, 30))]),
      row('192.0.2.20', [build('清单流水线 B', 'success', iso(0, 10, 0))]),
    ];
    mocks.getEnvPipelines.mockResolvedValue(response(rows));
    const wrapper = mountOverview();

    await expandDetails(wrapper);
    await flushPromises();

    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);
    expect(wrapper.find('#env-pipeline-count').text()).toBe('2 个环境');
    const overview = wrapper.find('#env-pipeline-overview');
    expect(overview.text()).toContain('通过率');
    expect(overview.findAll('.triplet-card')).toHaveLength(3);
    expect(overview.findAll('.triplet-label').map((label) => label.text().replace('当前视图', '').trim())).toEqual([
      '今天',
      '昨天',
      '最近 7 天',
    ]);
    // 今天 2 次触发：1 通过 1 失败 → 通过率 50%
    expect(overview.find('.triplet-card').text()).toContain('50%');
    expect(overview.find('.overview-bar').text()).toContain('当前时段执行 2 次');
    expect(overview.find('.overview-bar').text()).toContain('通过率 50%');
    expect(overview.find('.triplet-run-num').text()).toBe('2');

    const summary = wrapper.find('#env-pipeline-summary');
    expect(summary.text()).toContain('环境执行概览 · 今天 · 按失败数排序');
    const cards = summary.findAll('.summary-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].find('.summary-ip').text()).toBe('192.0.2.10');
    expect(cards[0].classes()).toContain('summary-card-fail');
    expect(cards[0].find('.summary-bar').findAll('.summary-seg')).toHaveLength(4);
    expect(cards[1].find('.summary-ip').text()).toBe('192.0.2.20');
    expect(cards[1].classes()).not.toContain('summary-card-fail');
    expect(cards[1].text()).toContain('触发 1');
    expect(cards[1].text()).toContain('✓ 1');

    const timeline = wrapper.find('#env-pipeline-timeline');
    expect(timeline.text()).toContain('流水线触发时间轴');
    expect(timeline.text()).toContain('今天 24h');
    expect(timeline.text()).toContain('悬停彩色点查看流水线名称、触发时间和状态');
    expect(timeline.findAll('.timeline-lane')).toHaveLength(3); // 1 行表头 + 2 个环境
    expect(timeline.text()).toContain('192.0.2.10');
    expect(timeline.findAll('.timeline-dot')).toHaveLength(2);
    expect(timeline.findAll('.timeline-tick').map((tick) => tick.text())).toEqual([
      '00:00',
      '04:00',
      '08:00',
      '12:00',
      '16:00',
      '20:00',
      '24:00',
    ]);
    wrapper.unmount();
  });

  it('重复展开与重复 load 不重复请求，force 刷新才重新请求', async () => {
    mocks.getEnvPipelines.mockResolvedValue(response([row('192.0.2.10', [])]));
    const wrapper = mountOverview();

    await expandDetails(wrapper);
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);

    await expandDetails(wrapper);
    await flushPromises();
    await vmOf(wrapper).load();
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);

    await vmOf(wrapper).load(true);
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it('load 进行中重复调用共享同一个请求', async () => {
    let resolveFetch: (value: unknown) => void = () => {};
    mocks.getEnvPipelines.mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    const wrapper = mountOverview();

    const first = vmOf(wrapper).load();
    const second = vmOf(wrapper).load(true);
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);
    resolveFetch(response([row('192.0.2.10', [])]));
    await Promise.all([first, second]);
    await flushPromises();

    expect(wrapper.find('#env-pipeline-overview').text()).toContain('通过率');
    expect(wrapper.find('#env-pipeline-count').text()).toBe('1 个环境');
    wrapper.unmount();
  });

  it('open() 展开折叠区并加载总览', async () => {
    mocks.getEnvPipelines.mockResolvedValue(response([row('192.0.2.10', [build('p', 'success', iso(0))])]));
    const wrapper = mountOverview();

    await vmOf(wrapper).open();
    await flushPromises();
    await nextTick();

    const details = wrapper.find('#pipeline-overview-details');
    expect((details.element as HTMLDetailsElement).open).toBe(true);
    expect(vmOf(wrapper).isOpen()).toBe(true);
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);
    expect(wrapper.find('#env-pipeline-count').text()).toBe('1 个环境');
    wrapper.unmount();
  });

  it('空数据时显示空状态占位且仍保留通过率概览', async () => {
    mocks.getEnvPipelines.mockResolvedValue(response([]));
    const wrapper = mountOverview();

    await expandDetails(wrapper);
    await flushPromises();

    expect(wrapper.find('#env-pipeline-count').text()).toBe('0 个环境');
    expect(wrapper.find('#env-pipeline-overview').text()).toContain('通过率');
    expect(wrapper.find('#env-pipeline-overview').text()).toContain('0%');
    expect(wrapper.find('#env-pipeline-summary').text()).toContain('暂无环境数据');
    expect(wrapper.find('#env-pipeline-timeline').text()).toContain('暂无触发记录');
    wrapper.unmount();
  });

  it('接口返回错误时显示错误文案并允许重试', async () => {
    mocks.getEnvPipelines
      .mockResolvedValueOnce({ success: false, error: '服务不可用' })
      .mockResolvedValueOnce(response([row('192.0.2.10', [build('p', 'success', iso(0))])]));
    const wrapper = mountOverview();

    await expandDetails(wrapper);
    await flushPromises();

    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);
    expect(wrapper.find('#env-pipeline-overview').text()).toContain('加载失败：服务不可用');
    expect(wrapper.find('#env-pipeline-summary').text()).toContain('加载失败：服务不可用');
    expect(wrapper.find('#env-pipeline-timeline').text()).toContain('加载失败：服务不可用');
    expect(wrapper.find('#env-pipeline-count').text()).toBe('');
    expect(wrapper.find('.triplet-card').exists()).toBe(false);

    await vmOf(wrapper).load();
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(2);
    expect(wrapper.find('#env-pipeline-overview').text()).toContain('通过率');
    expect(wrapper.find('#env-pipeline-overview').text()).not.toContain('加载失败');
    wrapper.unmount();
  });

  it('请求异常时显示错误文案', async () => {
    mocks.getEnvPipelines.mockRejectedValueOnce(new Error('网络故障'));
    const wrapper = mountOverview();

    await expandDetails(wrapper);
    await flushPromises();

    expect(wrapper.find('#env-pipeline-overview').text()).toContain('加载失败：网络故障');
    expect(wrapper.find('#env-pipeline-summary').text()).toContain('加载失败：网络故障');
    expect(wrapper.find('#env-pipeline-count').text()).toBe('');
    wrapper.unmount();
  });

  it('点击时段卡片切换为昨天并重算概览、概览卡与时间线', async () => {
    mocks.getEnvPipelines.mockResolvedValue(
      response([
        row('192.0.2.10', [
          build('p-today', 'success', iso(0, 9)),
          build('p-yesterday', 'failed', iso(-1, 9)),
        ]),
      ]),
    );
    const wrapper = mountOverview();

    await expandDetails(wrapper);
    await flushPromises();

    const cards = wrapper.findAll('.triplet-card');
    expect(cards[0].attributes('aria-pressed')).toBe('true');
    expect(cards[1].attributes('aria-pressed')).toBe('false');
    expect(wrapper.find('#env-pipeline-timeline').text()).toContain('今天 24h');
    expect(wrapper.find('.summary-card').classes()).not.toContain('summary-card-fail');

    await cards[1].trigger('click');
    await nextTick();

    const after = wrapper.findAll('.triplet-card');
    expect(after[0].attributes('aria-pressed')).toBe('false');
    expect(after[1].attributes('aria-pressed')).toBe('true');
    expect(after[1].classes()).toContain('triplet-card-active');
    expect(wrapper.find('#env-pipeline-timeline').text()).toContain('昨天 24h');
    expect(wrapper.find('#env-pipeline-summary').text()).toContain('环境执行概览 · 昨天 · 按失败数排序');
    expect(wrapper.find('#env-pipeline-summary').text()).toContain('通过率');
    expect(wrapper.find('.summary-card').classes()).toContain('summary-card-fail');
    expect(wrapper.find('.overview-bar').text()).toContain('当前时段执行 1 次');
    expect(wrapper.find('.overview-bar').text()).toContain('通过率 0%');
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);

    await after[2].trigger('click');
    await nextTick();
    expect(wrapper.find('#env-pipeline-timeline').text()).toContain('最近 7 天');
    wrapper.unmount();
  });

  it('点击概览卡中的环境 IP 文本会 emit filter-env，键盘回车同样触发', async () => {
    mocks.getEnvPipelines.mockResolvedValue(
      response([
        row('192.0.2.10', [build('p-ok', 'success', iso(0))]),
        row('192.0.2.20', [build('p-fail', 'failed', iso(0))]),
      ]),
    );
    const wrapper = mountOverview();

    await expandDetails(wrapper);
    await flushPromises();

    const cards = wrapper.findAll('.summary-card');
    // 失败数降序：192.0.2.20 在前，192.0.2.10 在后
    expect(cards.map((card) => card.find('.summary-ip').text())).toEqual(['192.0.2.20', '192.0.2.10']);
    const ip = cards[1].find('.summary-ip');
    expect(ip.element.children).toHaveLength(0);
    await ip.trigger('click');
    expect(wrapper.emitted('filter-env')).toEqual([['192.0.2.10']]);

    await cards[0].trigger('keydown', { key: 'Enter' });
    expect(wrapper.emitted('filter-env')).toEqual([['192.0.2.10'], ['192.0.2.20']]);

    await cards[0].find('.summary-bar').trigger('click');
    expect(wrapper.emitted('filter-env')).toHaveLength(3);
    expect(wrapper.emitted('filter-env')?.[2]).toEqual(['192.0.2.20']);
    wrapper.unmount();
  });

  it('环境超过 12 个时默认只显示前 12 个并可展开/收起', async () => {
    const rows = Array.from({ length: 13 }, (_, index) => row(`192.0.2.${index + 1}`, []));
    mocks.getEnvPipelines.mockResolvedValue(response(rows));
    const wrapper = mountOverview();

    await expandDetails(wrapper);
    await flushPromises();

    expect(wrapper.findAll('.summary-card')).toHaveLength(12);
    expect(wrapper.find('.summary-more').text()).toBe('展开剩余 1 个环境 ▾');

    await wrapper.find('.summary-more').trigger('click');
    await nextTick();
    expect(wrapper.findAll('.summary-card')).toHaveLength(13);
    expect(wrapper.find('.summary-more').text()).toBe('收起 ▴');

    await wrapper.find('.summary-more').trigger('click');
    await nextTick();
    expect(wrapper.findAll('.summary-card')).toHaveLength(12);
    wrapper.unmount();
  });

  it('没有触发记录的卡片通过率显示为破折号并输出完整的时段提示', async () => {
    mocks.getEnvPipelines.mockResolvedValue(response([row('192.0.2.30', [build('p-old', 'success', iso(-20))])]));
    const wrapper = mountOverview();

    await expandDetails(wrapper);
    await flushPromises();

    const card = wrapper.find('.summary-card');
    expect(card.text()).toContain('触发 0');
    expect(card.find('.summary-rate').text()).toContain('—');
    expect(card.attributes('title')).toContain('192.0.2.30 · 今天');
    expect(card.attributes('title')).toContain('关联流水线总数: 1');
    expect(card.attributes('title')).toContain('时段内已触发: 0 次');
    // 今天无触发 → 时间轴上有环境但显示「无触发」
    expect(wrapper.find('.timeline-track-empty').text()).toBe('无触发');
    wrapper.unmount();
  });

  it('最近 7 天卡片按天展示时间轴刻度并包含 7 天内的构建', async () => {
    mocks.getEnvPipelines.mockResolvedValue(
      response([row('192.0.2.10', [build('p-old', 'success', iso(-3))])]),
    );
    const wrapper = mountOverview();

    await expandDetails(wrapper);
    await flushPromises();
    const cards = wrapper.findAll('.triplet-card');
    expect(cards).toHaveLength(3);
    expect(cards[2].text()).toContain('最近 7 天');
    expect(cards[2].text()).toContain('1'); // 7 天内 1 次触发

    await cards[2].trigger('click');
    await nextTick();
    const timeline = wrapper.find('#env-pipeline-timeline');
    expect(timeline.text()).toContain('最近 7 天');
    expect(timeline.findAll('.timeline-dot')).toHaveLength(1);
    expect(timeline.findAll('.timeline-heat-bin')).toHaveLength(56);
    wrapper.unmount();
  });
});
