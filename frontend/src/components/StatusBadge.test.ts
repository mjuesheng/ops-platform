import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import StatusBadge from './StatusBadge.vue';

/**
 * StatusBadge 的契约：
 *   - 认识的 state → 显示中文
 *   - 不认识的 state → 原样显示（不能显示空白，否则页面上一片空）
 *   - state 同时写进 class，样式靠它
 */
describe('StatusBadge', () => {
  it('已知状态显示中文标签', () => {
    const cases: Array<[string, string]> = [
      ['healthy', '健康'],
      ['firing', '触发中'],
      ['failed', '失败'],
      ['completed', '已完成'],
      ['unconfirmed', '待确认'],
    ];
    for (const [state, label] of cases) {
      const w = mount(StatusBadge, { props: { state } });
      expect(w.text()).toBe(label);
    }
  });

  it('未知状态原样显示，不能变成空白', () => {
    const w = mount(StatusBadge, { props: { state: 'brand_new_state' } });
    expect(w.text()).toBe('brand_new_state');
  });

  it('state 同时落进 class，样式才生效', () => {
    const w = mount(StatusBadge, { props: { state: 'failed' } });
    expect(w.find('span').classes()).toContain('status');
    expect(w.find('span').classes()).toContain('failed');
  });

  it('空字符串不报错', () => {
    const w = mount(StatusBadge, { props: { state: '' } });
    expect(w.html()).toContain('status');
  });
});
