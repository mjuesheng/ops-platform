import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { fromLocalInput } from './timeRange';

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NDatePicker: defineComponent({
      name: 'NDatePicker',
      props: { value: { type: Array, default: null } },
      emits: ['update:value'],
      setup() {
        return () => h('div', { class: 'mock-date-picker' });
      },
    }),
  };
});

import OpsTimeRange from './OpsTimeRange.vue';

describe('OpsTimeRange 时间范围选择器', () => {
  it('宿主 props 变化时同步内部区间，且不回发 change', async () => {
    const w = mount(OpsTimeRange, { props: { start: '', end: '', preset: 'last24h' } });
    await nextTick();
    await w.setProps({ start: '2026-12-24T00:00', end: '2026-12-25T00:00', preset: 'custom' });
    await nextTick();
    await nextTick();

    const picker = w.findComponent({ name: 'NDatePicker' });
    expect(picker.props('value')).toEqual([
      fromLocalInput('2026-12-24T00:00'),
      fromLocalInput('2026-12-25T00:00'),
    ]);
    expect(w.emitted('change')).toBeUndefined();
    w.unmount();
  });

  it('用户选择新时间后派发 change，并按区间反推 preset', async () => {
    const w = mount(OpsTimeRange, {
      props: { start: '2026-12-24T00:00', end: '2026-12-25T00:00', preset: 'custom' },
    });
    await nextTick();
    const picker = w.findComponent({ name: 'NDatePicker' });
    const start = fromLocalInput('2026-12-23T10:00') as number;
    const end = fromLocalInput('2026-12-23T11:00') as number;
    picker.vm.$emit('update:value', [start, end]);
    await nextTick();

    const events = w.emitted('change');
    expect(events?.length).toBe(1);
    expect(events![0][0]).toEqual({
      start: '2026-12-23T10:00',
      end: '2026-12-23T11:00',
      preset: 'last1h',
    });
    w.unmount();
  });
});
