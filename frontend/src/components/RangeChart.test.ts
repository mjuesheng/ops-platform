import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const setOption = vi.fn();

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: vi.fn(() => ({ setOption, resize: vi.fn(), dispose: vi.fn() })),
}));
vi.mock('echarts/charts', () => ({ LineChart: {} }));
vi.mock('echarts/components', () => ({
  GridComponent: {},
  MarkLineComponent: {},
  TooltipComponent: {},
}));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));
vi.mock('../stores/console', () => ({ useConsole: () => ({ theme: 'light' }) }));

import RangeChart from './RangeChart.vue';
import type { RangePoint } from '../modules/monitoring/types';

function makeSeries(firstName: string, secondName = 'mem'): RangePoint[] {
  return [
    { labels: { name: firstName }, points: [['10:00', 1], ['10:01', 2]] },
    { labels: { name: secondName }, points: [['10:00', 3], ['10:01', 4]] },
  ];
}

function seriesNamesOfLastOption(): string[] {
  const options = setOption.mock.calls[setOption.mock.calls.length - 1][0] as {
    series: { name: string }[];
  };
  return options.series.map((item) => item.name);
}

describe('RangeChart 图例选择', () => {
  beforeEach(() => {
    setOption.mockClear();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
  });

  it('首次数据刷新不清空用户已隐藏的图例选择', async () => {
    const w = mount(RangeChart, { props: { series: makeSeries('cpu') } });
    await flushPromises();

    await w.findAll('.chart-legend button')[1].trigger('click');
    expect(w.findAll('.chart-legend button')[1].classes()).toContain('off');

    // 序列名未变的首次刷新（此前 lastSignature 未初始化会误重置）
    await w.setProps({ series: makeSeries('cpu') });
    await flushPromises();

    expect(w.findAll('.chart-legend button')[1].classes()).toContain('off');
    expect(seriesNamesOfLastOption()).toEqual(['cpu']);
    expect(w.findAll('.chart-legend button').length).toBe(2);
    w.unmount();
  });

  it('序列名变化（换环境/进程）时重置为全部显示', async () => {
    const w = mount(RangeChart, { props: { series: makeSeries('cpu') } });
    await flushPromises();

    await w.findAll('.chart-legend button')[1].trigger('click');
    expect(w.findAll('.chart-legend button')[1].classes()).toContain('off');

    await w.setProps({ series: makeSeries('net') });
    await flushPromises();

    expect(w.findAll('.chart-legend button')[1].classes()).not.toContain('off');
    expect(seriesNamesOfLastOption()).toEqual(['net', 'mem']);
    w.unmount();
  });

  it('多序列 tooltip 限制在图表内并按图表高度限高滚动', async () => {
    const w = mount(RangeChart, {
      props: { series: makeSeries('net'), height: 240 },
    });
    await flushPromises();

    const options = setOption.mock.calls[setOption.mock.calls.length - 1][0] as {
      tooltip: { confine: boolean; enterable: boolean; extraCssText: string };
    };
    expect(options.tooltip.confine).toBe(true);
    expect(options.tooltip.enterable).toBe(true);
    expect(options.tooltip.extraCssText).toContain('max-height: 192px');
    expect(options.tooltip.extraCssText).toContain('overflow-y: auto');
    w.unmount();
  });

  it('图表过矮时 tooltip 最大高度保留最小可读高度', async () => {
    const w = mount(RangeChart, {
      props: { series: makeSeries('net'), height: 100 },
    });
    await flushPromises();

    const options = setOption.mock.calls[setOption.mock.calls.length - 1][0] as {
      tooltip: { extraCssText: string };
    };
    expect(options.tooltip.extraCssText).toContain('max-height: 120px');
    w.unmount();
  });
});
