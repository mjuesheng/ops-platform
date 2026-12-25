/**
 * 仓库问题视图测试（RepoIssuesView.vue）。
 * 覆盖：首次挂载即拉取首个仓库（不额外请求凭据）、切换仓库重新拉取、错误/跳过提示、空仓库配置、竞态丢弃过期响应。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { NSelect } from 'naive-ui';
import type { RepoIssue, RepoIssuesResult } from '../../api/issues';

vi.mock('./IssueTable.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'IssueTable',
      props: ['rows', 'loading', 'emptyText', 'showRepo', 'loadDescription'],
      setup(props) {
        return () =>
          h('div', {
            class: 'mock-issue-table',
            'data-rows': String((props.rows as unknown[]).length),
            'data-empty': props.emptyText,
          });
      },
    }),
  };
});

const mocks = vi.hoisted(() => ({
  getRepoIssues: vi.fn(),
  resolveIssueGitlabToken: vi.fn(),
}));

vi.mock('../../api/issues', () => ({
  getRepoIssues: mocks.getRepoIssues,
  resolveIssueGitlabToken: mocks.resolveIssueGitlabToken,
}));

import RepoIssuesView from './RepoIssuesView.vue';

function makeIssue(iid: number): RepoIssue {
  return {
    iid,
    title: `问题 ${iid}`,
    state: 'opened',
    author: 'zhangsan',
    author_name: '张三',
    labels: ['bug'],
    web_url: `https://gitlab.example.com/hci/hci-issue/-/issues/${iid}`,
    created_at: '2026-12-22T03:00:00.000Z',
  };
}

function result(issues: RepoIssue[], extra: Partial<RepoIssuesResult> = {}): RepoIssuesResult {
  return { data: issues, total: issues.length, skipped: '', ...extra };
}

const repos = [
  { name: 'HCI-issue', project: 'HCI/hci-issue', description: 'HCI 问题仓库' },
  { name: 'SCP-issue', project: 'SCP/scp-issue', description: '' },
];

afterEach(() => {
  vi.clearAllMocks();
});

describe('RepoIssuesView 仓库拉取', () => {
  it('首次挂载立即拉取首个仓库，且不额外请求凭据解析接口', async () => {
    mocks.getRepoIssues.mockResolvedValue(result([makeIssue(5), makeIssue(6)]));
    const wrapper = mount(RepoIssuesView, { props: { repos } });
    await flushPromises();

    expect(mocks.getRepoIssues).toHaveBeenCalledTimes(1);
    expect(mocks.getRepoIssues).toHaveBeenCalledWith('HCI/hci-issue');
    expect(mocks.resolveIssueGitlabToken).not.toHaveBeenCalled();
    expect(wrapper.find('.issues-repo-count').text()).toBe('HCI 问题仓库');
    expect(wrapper.text()).toContain('共 2 条');
    const table = wrapper.find('.mock-issue-table');
    expect(table.exists()).toBe(true);
    expect(table.attributes('data-rows')).toBe('2');
    wrapper.unmount();
  });

  it('切换仓库重新拉取并替换列表', async () => {
    mocks.getRepoIssues
      .mockResolvedValueOnce(result([makeIssue(5)]))
      .mockResolvedValueOnce(result([makeIssue(7), makeIssue(8), makeIssue(9)]));
    const wrapper = mount(RepoIssuesView, { props: { repos } });
    await flushPromises();
    expect(wrapper.find('.mock-issue-table').attributes('data-rows')).toBe('1');

    wrapper.findComponent(NSelect).vm.$emit('update:value', 'SCP/scp-issue');
    await flushPromises();
    expect(mocks.getRepoIssues).toHaveBeenCalledTimes(2);
    expect(mocks.getRepoIssues).toHaveBeenLastCalledWith('SCP/scp-issue');
    expect(wrapper.find('.mock-issue-table').attributes('data-rows')).toBe('3');
    expect(wrapper.text()).toContain('共 3 条');
    wrapper.unmount();
  });

  it('拉取失败展示错误提示，列表区域不渲染表格', async () => {
    mocks.getRepoIssues.mockRejectedValue(new Error('需要GitLab Token认证'));
    const wrapper = mount(RepoIssuesView, { props: { repos } });
    await flushPromises();

    expect(wrapper.find('.issues-repo-alert').text()).toContain('需要GitLab Token认证');
    expect(wrapper.find('.mock-issue-table').exists()).toBe(false);
    wrapper.unmount();
  });

  it('后端返回 skipped 时展示警告提示', async () => {
    mocks.getRepoIssues.mockResolvedValue(result([], { skipped: '需要Token认证' }));
    const wrapper = mount(RepoIssuesView, { props: { repos } });
    await flushPromises();

    expect(wrapper.find('.issues-repo-alert').text()).toContain('当前仓库拉取被跳过：需要Token认证');
    wrapper.unmount();
  });

  it('没有配置仓库时展示引导空态且不请求接口', async () => {
    const wrapper = mount(RepoIssuesView, { props: { repos: [] } });
    await flushPromises();

    expect(mocks.getRepoIssues).not.toHaveBeenCalled();
    expect(wrapper.find('.issues-repo-empty').text()).toContain('还没有配置 issue 仓库');
    expect(wrapper.find('.mock-issue-table').exists()).toBe(false);
    wrapper.unmount();
  });

  it('快速切换仓库时丢弃过期响应', async () => {
    let resolveFirst: (value: RepoIssuesResult) => void = () => {};
    let resolveSecond: (value: RepoIssuesResult) => void = () => {};
    mocks.getRepoIssues
      .mockImplementationOnce(
        () =>
          new Promise<RepoIssuesResult>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<RepoIssuesResult>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    const wrapper = mount(RepoIssuesView, { props: { repos } });
    await flushPromises();

    wrapper.findComponent(NSelect).vm.$emit('update:value', 'SCP/scp-issue');
    await flushPromises();

    resolveSecond(result([makeIssue(7), makeIssue(8)]));
    await flushPromises();
    expect(wrapper.find('.mock-issue-table').attributes('data-rows')).toBe('2');

    resolveFirst(result([makeIssue(1)]));
    await flushPromises();
    expect(wrapper.find('.mock-issue-table').attributes('data-rows')).toBe('2');
    wrapper.unmount();
  });

  it('仓库列表清空时作废在途请求，过期响应不再写回列表', async () => {
    let resolveFirst: (value: RepoIssuesResult) => void = () => {};
    mocks.getRepoIssues.mockImplementationOnce(
      () =>
        new Promise<RepoIssuesResult>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    const wrapper = mount(RepoIssuesView, { props: { repos } });
    await flushPromises();

    await wrapper.setProps({ repos: [] });
    await flushPromises();
    expect(wrapper.find('.issues-repo-empty').exists()).toBe(true);

    resolveFirst(result([makeIssue(1)]));
    await flushPromises();
    expect(wrapper.find('.issues-repo-empty').exists()).toBe(true);
    expect(wrapper.find('.mock-issue-table').exists()).toBe(false);
    expect(wrapper.find('.issues-repo-alert').exists()).toBe(false);
    wrapper.unmount();
  });

  it('仓库列表清空时作废在途请求，过期错误不再展示告警', async () => {
    let rejectFirst: (reason?: unknown) => void = () => {};
    mocks.getRepoIssues.mockImplementationOnce(
      () =>
        new Promise<RepoIssuesResult>((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );
    const wrapper = mount(RepoIssuesView, { props: { repos } });
    await flushPromises();

    await wrapper.setProps({ repos: [] });
    await flushPromises();
    rejectFirst(new Error('旧仓库拉取失败'));
    await flushPromises();

    expect(wrapper.find('.issues-repo-alert').exists()).toBe(false);
    expect(wrapper.find('.issues-repo-empty').exists()).toBe(true);
    wrapper.unmount();
  });
});
