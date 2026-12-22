import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import RuntimeSessionRow from './RuntimeSessionRow.vue';
import type { SessionRowInfo } from './useRuntimeChat';

function info(over: Partial<SessionRowInfo> = {}): SessionRowInfo {
  return {
    cid: 'p1',
    fullTitle: '198.51.100.12 巡检',
    title: '198.51.100.12 巡检',
    state: '',
    liveBusy: false,
    active: false,
    isChild: false,
    hasKids: false,
    isExpanded: false,
    kidCount: 0,
    locked: false,
    checked: false,
    selectable: false,
    ...over,
  };
}

describe('运行时左栏会话行', () => {
  it('有子会话时显示折叠按钮，默认收起并未显示折叠态子行', () => {
    const wrapper = mount(RuntimeSessionRow, {
      props: { info: info({ hasKids: true, kidCount: 2 }) },
    });
    const fold = wrapper.get('.rt-session-fold');
    expect(fold.classes()).toContain('is-collapsed');
    expect(fold.attributes('title')).toBe('展开子会话');
    expect(wrapper.get('.rt-session-meta-kids').text()).toBe('2 个子会话');
    expect(wrapper.find('.rt-session-spacer').exists()).toBe(false);
  });

  it('展开后折叠按钮不再带 is-collapsed，也不再显示子会话数量', () => {
    const wrapper = mount(RuntimeSessionRow, {
      props: { info: info({ hasKids: true, kidCount: 2, isExpanded: true }) },
    });
    const fold = wrapper.get('.rt-session-fold');
    expect(fold.classes()).not.toContain('is-collapsed');
    expect(fold.attributes('title')).toBe('收起子会话');
    expect(wrapper.find('.rt-session-meta-kids').exists()).toBe(false);
  });

  it('子会话行带缩进占位与「子会话」标签，标题截断、悬停显示全称', () => {
    const wrapper = mount(RuntimeSessionRow, {
      props: {
        info: info({
          cid: 'c1',
          isChild: true,
          title: '【子 Session 1】请分析稳定性问题，输出报告…',
          fullTitle: '【子 Session 1】请分析稳定性问题，输出报告 "含引号"',
        }),
      },
    });
    expect(wrapper.classes()).toContain('is-child');
    expect(wrapper.find('.rt-session-fold').exists()).toBe(false);
    expect(wrapper.find('.rt-session-spacer').exists()).toBe(true);
    expect(wrapper.find('.rt-session-tag').text()).toBe('子会话');
    const title = wrapper.get('.rt-session-title');
    expect(title.text()).toContain('请分析稳定性问题，输出报告…');
    expect(title.attributes('title')).toBe('【子 Session 1】请分析稳定性问题，输出报告 "含引号"');
  });

  it('既无子会话也非子会话的主会话不显示折叠按钮与占位', () => {
    const wrapper = mount(RuntimeSessionRow, { props: { info: info() } });
    expect(wrapper.find('.rt-session-fold').exists()).toBe(false);
    expect(wrapper.find('.rt-session-spacer').exists()).toBe(false);
    expect(wrapper.find('.rt-session-meta-kids').exists()).toBe(false);
  });

  it('当前会话高亮；运行中的状态行带 is-live', () => {
    const wrapper = mount(RuntimeSessionRow, {
      props: { info: info({ active: true, state: '执行中', liveBusy: true }) },
    });
    expect(wrapper.classes()).toContain('is-active');
    const meta = wrapper.get('.rt-session-meta');
    expect(meta.text()).toBe('执行中');
    expect(meta.classes()).toContain('is-live');
  });
});

describe('运行时左栏勾选与删除入口', () => {
  it('非批量态：不显示勾选框，hover 有删除按钮', () => {
    const wrapper = mount(RuntimeSessionRow, { props: { info: info() } });
    expect(wrapper.find('.rt-session-pick').exists()).toBe(false);
    expect(wrapper.get('.rt-session-del').attributes('title')).toBe('删除会话');
  });

  it('批量态：显示勾选框并隐藏删除按钮', () => {
    const wrapper = mount(RuntimeSessionRow, {
      props: { info: info({ selectable: true }) },
    });
    const pick = wrapper.get('.rt-session-pick');
    expect(pick.attributes('type')).toBe('checkbox');
    expect(pick.attributes('title')).toBe('选择此会话');
    expect(pick.attributes('disabled')).toBeUndefined();
    expect(wrapper.find('.rt-session-del').exists()).toBe(false);
  });

  it('父会话已选中时子会话锁定并显示「已随父会话选中」', () => {
    const wrapper = mount(RuntimeSessionRow, {
      props: {
        info: info({ cid: 'c1', isChild: true, selectable: true, checked: true, locked: true }),
      },
    });
    const pick = wrapper.get('.rt-session-pick');
    expect((pick.element as HTMLInputElement).checked).toBe(true);
    expect(pick.attributes('disabled')).toBeDefined();
    expect(pick.attributes('title')).toBe('已随父会话选中');
  });
});

describe('运行时左栏交互事件', () => {
  it('点行选中、点折叠切换子会话、点删除按钮不触发行选中', async () => {
    const wrapper = mount(RuntimeSessionRow, {
      props: { info: info({ hasKids: true, kidCount: 1 }) },
    });
    await wrapper.trigger('click');
    expect(wrapper.emitted('select')).toEqual([['p1']]);

    await wrapper.get('.rt-session-fold').trigger('click');
    expect(wrapper.emitted('toggle-children')).toEqual([['p1']]);
    expect(wrapper.emitted('select')?.length).toBe(1);

    await wrapper.get('.rt-session-del').trigger('click');
    expect(wrapper.emitted('delete')).toEqual([['p1']]);
    expect(wrapper.emitted('select')?.length).toBe(1);
  });

  it('批量态勾选：点击勾选框不选中行，change 发出 toggle-pick', async () => {
    const wrapper = mount(RuntimeSessionRow, {
      props: { info: info({ selectable: true }) },
    });
    const pick = wrapper.get('.rt-session-pick');
    await pick.trigger('click');
    expect(wrapper.emitted('select')).toBeUndefined();
    (pick.element as HTMLInputElement).checked = true;
    await pick.trigger('change');
    expect(wrapper.emitted('toggle-pick')).toEqual([['p1', true]]);
  });
});
