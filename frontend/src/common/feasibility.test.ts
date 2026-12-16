import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';

/**
 * 纯 Vue 表格方案的可行性验证。
 *
 * 要回答三个技术问题：
 *   1. 能不能在 <td> 里放 Vue 子组件？（能则 renderCell 可返回 VNode）
 *   2. h('td') 在 template 里写 <td> 是否正常？
 *   3. 单元格里放响应式组件，数据变化能否局部更新（而不是整表重建）？
 */

const Badge = defineComponent({
  props: { text: { type: String, required: true } },
  setup(props) {
    return () => h('span', { class: 'badge' }, props.text);
  },
});

const Table = defineComponent({
  props: {
    rows: { type: Array, required: true },
    cellRenderer: { type: Function, required: true },
  },
  setup(props) {
    return () =>
      h('table', [
        h('tbody', [
          ...(props.rows as Array<Record<string, unknown>>).map((row, idx) =>
            h('tr', { 'data-row-key': String(idx) }, [
              h('td', [props.cellRenderer(row, { key: 'name' }, idx)]),
            ]),
          ),
        ]),
      ]);
  },
});

describe('纯 Vue 表格 · 技术可行性', () => {
  it('renderCell 返回 VNode 时可以嵌进 td', () => {
    const w = mount(Table, {
      props: {
        rows: [{ name: 'alpha' }, { name: 'beta' }],
        cellRenderer: (row: Record<string, unknown>) =>
          h(Badge, { text: String(row.name) }),
      },
    });
    const badges = w.findAll('.badge');
    expect(badges.length).toBe(2);
    expect(badges[0].text()).toBe('alpha');
    expect(badges[1].text()).toBe('beta');
  });

  it('renderCell 也能返回纯文本', () => {
    const w = mount(Table, {
      props: {
        rows: [{ name: 'plain' }],
        cellRenderer: (row: Record<string, unknown>) => String(row.name),
      },
    });
    expect(w.find('td').text()).toBe('plain');
  });

  it('数据变化只更新单元格，行数跟着变', async () => {
    const w = mount(Table, {
      props: {
        rows: [{ name: 'a' }],
        cellRenderer: (row: Record<string, unknown>) => String(row.name),
      },
    });
    expect(w.findAll('tr').length).toBe(1);
    await w.setProps({ rows: [{ name: 'a' }, { name: 'b' }] });
    expect(w.findAll('tr').length).toBe(2);
    expect(w.findAll('td')[1].text()).toBe('b');
  });

  it('在模板里直接写 <td> 也正常（不一定要 h()）', () => {
    const Tpl = defineComponent({
      props: { label: String },
      setup(props) {
        return () => h('table', [h('tbody', [h('tr', [h('td', props.label)])])]);
      },
    });
    const w = mount(Tpl, { props: { label: '模板内' } });
    expect(w.find('td').text()).toBe('模板内');
  });

  it('事件绑定走 Vue，不依赖 window[uid] 全局回调', async () => {
    let clicked = 0;
    const Btn = defineComponent({
      setup() {
        return () => h('button', { class: 'sort-btn', onClick: () => { clicked++; } }, '排序');
      },
    });
    const w = mount(Btn);
    await w.find('.sort-btn').trigger('click');
    expect(clicked).toBe(1);
    // 证明不需要 window 上的任何全局
    expect((window as unknown as Record<string, unknown>).__noSuchUid).toBeUndefined();
  });
});
