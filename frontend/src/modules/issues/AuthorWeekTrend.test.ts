/**
 * 人员周提交趋势组件测试（AuthorWeekTrend.vue）。
 * 覆盖：时间范围为单个日期区间选择器（对齐监控中心样式，快捷档位在日历面板内）、
 * 快捷档位口径、区间变更后图表更新、无提交记录空态。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { NDatePicker, NEmpty } from 'naive-ui';
import type { TeamIssue } from '../../api/issues';
import AuthorWeekTrend from './AuthorWeekTrend.vue';
import { formatDateValue } from './issueModel';

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NCard: defineComponent({
      props: ['size', 'bordered'],
      setup(_, { slots }) {
        return () =>
          h('section', { class: 'n-card-stub' }, [
            slots.header?.(),
            slots['header-extra']?.(),
            slots.default?.(),
          ]);
      },
    }),
    NDatePicker: defineComponent({
      props: ['value', 'type', 'size', 'shortcuts', 'clearable', 'actions'],
      emits: ['update:value'],
      setup(props) {
        return () =>
          h('div', {
            class: 'n-date-picker-stub',
            'data-type': props.type,
          });
      },
    }),
    NEmpty: defineComponent({
      props: ['description'],
      setup(props) {
        return () => h('div', { class: 'n-empty-stub' }, props.description || '');
      },
    }),
  };
});

function makeIssue(partial: Partial<TeamIssue>): TeamIssue {
  return {
    iid: 1,
    title: '标题',
    description: '',
    state: 'opened',
    author: 'alice',
    author_name: 'Alice',
    created_at: '2026-12-22T10:00:00',
    web_url: 'http://gitlab/1',
    labels: [],
    repo_name: 'VT-issue',
    repo_project: 'http://gitlab/vt/issue',
    ...partial,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('AuthorWeekTrend', () => {
  it('时间范围是单个日期区间选择器，快捷档位在日历面板内', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 23, 10, 0, 0));
    const wrapper = mount(AuthorWeekTrend, { props: { issues: [makeIssue({})] } });
    const pickers = wrapper.findAllComponents(NDatePicker);
    expect(pickers).toHaveLength(1);
    const picker = pickers[0];
    expect(picker.props('type')).toBe('daterange');
    expect(picker.props('clearable')).toBe(false);
    expect(picker.props('actions')).toEqual(['confirm']);
    const shortcuts = picker.props('shortcuts') as Record<string, () => [number, number]>;
    expect(Object.keys(shortcuts)).toEqual(['最近 1 周', '最近 2 周', '最近 1 个月', '最近 3 个月']);
    const [oneWeekStart, oneWeekEnd] = shortcuts['最近 1 周']();
    expect(formatDateValue(new Date(oneWeekStart))).toBe('2026-12-21');
    expect(formatDateValue(new Date(oneWeekEnd))).toBe('2026-12-23');
    expect(new Date(oneWeekStart).getDay()).toBe(1);
    // 2 周档位：起点为上周一
    const [twoWeekStart] = shortcuts['最近 2 周']();
    expect(formatDateValue(new Date(twoWeekStart))).toBe('2026-12-14');
    // 1 个月 / 3 个月档位：起点为对应日期所在自然周的周一
    const [oneMonthStart] = shortcuts['最近 1 个月']();
    expect(formatDateValue(new Date(oneMonthStart))).toBe('2026-11-23');
    const [threeMonthsStart] = shortcuts['最近 3 个月']();
    expect(formatDateValue(new Date(threeMonthsStart))).toBe('2026-09-21');
    // 默认档位为最近 1 个月
    const value = picker.props('value') as [number, number];
    expect(formatDateValue(new Date(value[0]))).toBe('2026-11-23');
    expect(formatDateValue(new Date(value[1]))).toBe('2026-12-23');
    wrapper.unmount();
  });

  it('区间变更后重新统计自然周数', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 23, 10, 0, 0));
    const issues = [
      makeIssue({ iid: 1, created_at: '2026-12-22T10:00:00' }),
      makeIssue({ iid: 2, author_name: 'Bob', created_at: '2026-12-15T10:00:00' }),
    ];
    const wrapper = mount(AuthorWeekTrend, { props: { issues } });
    expect(wrapper.text()).toContain('5 个自然周');
    expect(wrapper.find('.issues-trend-title-sub').text()).toContain('2026-11-23 ~ 2026-12-23');
    const picker = wrapper.findComponent(NDatePicker);
    // 改为最近 2 个自然周（2026-12-14 ~ 2026-12-23）
    picker.vm.$emit(
      'update:value',
      [new Date(2026, 11, 14).getTime(), new Date(2026, 11, 23).getTime()],
    );
    await nextTick();
    expect(wrapper.find('.issues-trend-title-sub').text()).toContain('2 个自然周');
    expect(wrapper.find('.issues-trend-title-sub').text()).toContain('2026-12-14 ~ 2026-12-23');
    expect(wrapper.findAll('.issues-trend-svg polyline')).toHaveLength(2);
    wrapper.unmount();
  });

  it('区间变更后清理悬停索引，不再绘制图外竖线', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 23, 10, 0, 0));
    const issues = [
      makeIssue({ iid: 1, created_at: '2026-12-22T10:00:00' }),
      makeIssue({ iid: 2, author_name: 'Bob', created_at: '2026-12-15T10:00:00' }),
    ];
    const wrapper = mount(AuthorWeekTrend, { props: { issues } });
    const svg = wrapper.find('.issues-trend-svg');
    vi.spyOn(svg.element, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 900,
      bottom: 300,
      width: 900,
      height: 300,
      toJSON: () => ({}),
    } as DOMRect);
    await svg.trigger('mousemove', { clientX: 800 });
    expect(wrapper.find('.issues-trend-hover-line').exists()).toBe(true);

    const picker = wrapper.findComponent(NDatePicker);
    picker.vm.$emit(
      'update:value',
      [new Date(2026, 11, 14).getTime(), new Date(2026, 11, 23).getTime()],
    );
    await nextTick();
    expect(wrapper.find('.issues-trend-svg').exists()).toBe(true);
    expect(wrapper.find('.issues-trend-hover-line').exists()).toBe(false);
    expect(wrapper.find('.issues-trend-tooltip').exists()).toBe(false);
    wrapper.unmount();
  });

  it('所选区间内没有提交记录时展示空态', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 23, 10, 0, 0));
    const wrapper = mount(AuthorWeekTrend, {
      props: {
        issues: [makeIssue({ created_at: '2020-01-01T10:00:00' })],
      },
    });
    expect(wrapper.findComponent(NEmpty).exists()).toBe(true);
    expect(wrapper.findComponent(NEmpty).props('description')).toBe('所选区间内没有提交记录');
    expect(wrapper.findAll('.issues-trend-svg')).toHaveLength(0);
    wrapper.unmount();
  });
});
