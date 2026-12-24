/**
 * 团队问题列表视图测试（TeamIssuesView.vue）。
 * 覆盖：分组折叠（仅展开分组挂载表格）、首组默认展开、切换分组后自动展开新首组、按创建人/仓库过滤。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { NSelect } from 'naive-ui';
import type { IssueRow } from './issueModel';

vi.mock('./IssueTable.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'IssueTable',
      props: ['rows', 'loading', 'emptyText', 'loadDescription'],
      setup(props) {
        return () =>
          h('div', {
            class: 'mock-issue-table',
            'data-rows': String((props.rows as unknown[]).length),
          });
      },
    }),
  };
});

import TeamIssuesView from './TeamIssuesView.vue';

function makeRow(overrides: Partial<IssueRow> = {}): IssueRow {
  return {
    key: 'HCI-issue#1',
    iid: 1,
    title: '标题',
    description: '',
    state: 'opened',
    author: 'zhangsan',
    authorName: '张三',
    labels: [],
    webUrl: 'https://gitlab.example.com/hci/hci-issue/-/issues/1',
    createdAt: '2026-12-22T03:00:00.000Z',
    repoName: 'HCI-issue',
    repoProject: 'HCI/hci-issue',
    team: true,
    ...overrides,
  };
}

const rows: IssueRow[] = [
  makeRow({ key: 'HCI-issue#1', iid: 1 }),
  makeRow({ key: 'HCI-issue#2', iid: 2, state: 'closed' }),
  makeRow({
    key: 'SCP-issue#3',
    iid: 3,
    author: 'lisi',
    authorName: '李四',
    repoName: 'SCP-issue',
    repoProject: 'SCP/scp-issue',
  }),
];

afterEach(() => {
  vi.clearAllMocks();
});

describe('TeamIssuesView 分组与折叠', () => {
  it('默认按创建人分组，仅首组展开并只挂载该组表格', async () => {
    const wrapper = mount(TeamIssuesView, { props: { rows } });
    await flushPromises();

    const cards = wrapper.findAll('.issues-group-card');
    expect(cards).toHaveLength(2);
    expect(wrapper.findAll('.issues-group-name').map((el) => el.text())).toEqual(['张三', '李四']);

    const heads = wrapper.findAll('.issues-group-head');
    expect(heads[0].attributes('aria-expanded')).toBe('true');
    expect(heads[1].attributes('aria-expanded')).toBe('false');

    const tables = wrapper.findAll('.mock-issue-table');
    expect(tables).toHaveLength(1);
    expect(tables[0].attributes('data-rows')).toBe('2');
    wrapper.unmount();
  });

  it('点击分组标题切换展开；点击另一组后两组表格并存，收起首组后仅剩第二组', async () => {
    const wrapper = mount(TeamIssuesView, { props: { rows } });
    await flushPromises();

    const heads = wrapper.findAll('.issues-group-head');
    await heads[1].trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.mock-issue-table')).toHaveLength(2);
    expect(wrapper.findAll('.mock-issue-table')[1].attributes('data-rows')).toBe('1');
    expect(wrapper.findAll('.issues-group-head')[1].attributes('aria-expanded')).toBe('true');

    await wrapper.findAll('.issues-group-head')[0].trigger('click');
    await flushPromises();
    const tables = wrapper.findAll('.mock-issue-table');
    expect(tables).toHaveLength(1);
    expect(tables[0].attributes('data-rows')).toBe('1');
    expect(wrapper.findAll('.issues-group-head')[0].attributes('aria-expanded')).toBe('false');
    wrapper.unmount();
  });

  it('切换分组方式后自动展开新首组，并出现对应的过滤下拉', async () => {
    const wrapper = mount(TeamIssuesView, { props: { rows } });
    await flushPromises();
    expect(wrapper.find('.issues-group-filter-select').exists()).toBe(true);

    const selects = wrapper.findAllComponents(NSelect);
    expect(selects.length).toBeGreaterThanOrEqual(2);
    selects[0].vm.$emit('update:value', 'repo');
    await flushPromises();

    expect(wrapper.findAll('.issues-group-name').map((el) => el.text())).toEqual(['HCI-issue', 'SCP-issue']);
    const tables = wrapper.findAll('.mock-issue-table');
    expect(tables).toHaveLength(1);
    expect(tables[0].attributes('data-rows')).toBe('2');
    expect(wrapper.findAll('.issues-group-filter-select').length).toBe(1);

    // 按仓库过滤：只剩 SCP-issue 分组及其表格
    const secondSelect = wrapper.findAllComponents(NSelect)[1];
    secondSelect.vm.$emit('update:value', 'SCP-issue');
    await flushPromises();
    expect(wrapper.findAll('.issues-group-name').map((el) => el.text())).toEqual(['SCP-issue']);
    expect(wrapper.find('.issues-team-count').text()).toContain('筛选后 1 / 3 条');
    expect(wrapper.find('.issues-team-count').text()).toContain('1 个分组');
    wrapper.unmount();
  });

  it('不分组时直接显示单组并隐藏人员/仓库过滤下拉', async () => {
    const wrapper = mount(TeamIssuesView, { props: { rows } });
    await flushPromises();

    wrapper.findAllComponents(NSelect)[0].vm.$emit('update:value', 'none');
    await flushPromises();

    expect(wrapper.findAll('.issues-group-card')).toHaveLength(1);
    expect(wrapper.findAll('.issues-group-name').map((el) => el.text())).toEqual(['全部']);
    expect(wrapper.find('.issues-group-filter-select').exists()).toBe(false);
    expect(wrapper.findAll('.mock-issue-table')).toHaveLength(1);
    expect(wrapper.findAll('.mock-issue-table')[0].attributes('data-rows')).toBe('3');
    wrapper.unmount();
  });

  it('空数据展示引导：可点击「先配置团队人员」抛出 open-settings', async () => {
    const wrapper = mount(TeamIssuesView, { props: { rows: [] } });
    await flushPromises();

    expect(wrapper.find('.issues-team-empty').exists()).toBe(true);
    expect(wrapper.text()).toContain('暂无团队 Issue');
    const button = wrapper.findAll('button').find((item) => item.text().includes('先配置团队人员'));
    expect(button).toBeTruthy();
    await button!.trigger('click');
    expect(wrapper.emitted('open-settings')).toHaveLength(1);
    wrapper.unmount();
  });
});
