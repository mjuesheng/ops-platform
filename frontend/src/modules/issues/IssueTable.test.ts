/**
 * 问题列表表格测试（IssueTable.vue）。
 * 覆盖：展开行按需加载描述（lean 列表无 description 时）、已有 description 时不重复请求、加载中提示。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import IssueTable from './IssueTable.vue';
import type { IssueRow } from './issueModel';

function makeRow(overrides: Partial<IssueRow> = {}): IssueRow {
  return {
    key: 'HCI-issue#101',
    iid: 101,
    title: '节点状态异常',
    description: '',
    state: 'opened',
    author: 'zhangsan',
    authorName: '张三',
    labels: ['集群升级'],
    webUrl: 'https://gitlab.example.com/hci/hci-issue/-/issues/101',
    createdAt: '2026-12-22T03:00:00.000Z',
    repoName: 'HCI-issue',
    repoProject: 'HCI/hci-issue',
    team: true,
    ...overrides,
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('IssueTable 展开行描述', () => {
  it('行内没有 description 时展开触发 loadDescription 并渲染 Markdown', async () => {
    let resolveDetail: (text: string) => void = () => {};
    const loader = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveDetail = resolve;
        }),
    );
    const wrapper = mount(IssueTable, {
      props: { rows: [makeRow()], loadDescription: loader },
    });
    await nextTick();

    const trigger = wrapper.find('.n-data-table-expand-trigger');
    expect(trigger.exists()).toBe(true);
    await trigger.trigger('click');
    await nextTick();
    expect(loader).toHaveBeenCalledTimes(1);
    expect(loader).toHaveBeenCalledWith(expect.objectContaining({ iid: 101, repoName: 'HCI-issue' }));
    expect(wrapper.find('.issues-row-detail-text').text()).toContain('正在加载描述');

    resolveDetail('## 复现步骤\n\n- 升级主控');
    await flushPromises();
    await nextTick();
    const detail = wrapper.find('.issues-row-detail-text.is-md');
    expect(detail.exists()).toBe(true);
    expect(detail.find('h4').text()).toBe('复现步骤');
    expect(detail.text()).toContain('升级主控');
    wrapper.unmount();
  });

  it('行内已有 description 时直接渲染且不调用 loadDescription', async () => {
    const loader = vi.fn(async () => '不应被调用');
    const wrapper = mount(IssueTable, {
      props: { rows: [makeRow({ description: '已有描述内容' })], loadDescription: loader },
    });
    await nextTick();

    await wrapper.find('.n-data-table-expand-trigger').trigger('click');
    await flushPromises();
    expect(loader).not.toHaveBeenCalled();
    expect(wrapper.find('.issues-row-detail-text').text()).toContain('已有描述内容');
    wrapper.unmount();
  });

  it('loadDescription 失败时展示无描述而不是抛错', async () => {
    const loader = vi.fn(async () => {
      throw new Error('boom');
    });
    const wrapper = mount(IssueTable, {
      props: { rows: [makeRow()], loadDescription: loader },
    });
    await nextTick();

    await wrapper.find('.n-data-table-expand-trigger').trigger('click');
    await flushPromises();
    await nextTick();
    expect(loader).toHaveBeenCalledTimes(1);
    expect(wrapper.find('.issues-row-detail-text').text()).toContain('（无描述）');
    wrapper.unmount();
  });

  it('loadDescription 失败不写缓存，再次展开时重试加载', async () => {
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce('重试成功');
    const wrapper = mount(IssueTable, {
      props: { rows: [makeRow()], loadDescription: loader },
    });
    await nextTick();

    await wrapper.find('.n-data-table-expand-trigger').trigger('click');
    await flushPromises();
    await nextTick();
    expect(loader).toHaveBeenCalledTimes(1);
    expect(wrapper.find('.issues-row-detail-text').text()).toContain('（无描述）');

    await wrapper.find('.n-data-table-expand-trigger').trigger('click');
    await nextTick();
    await wrapper.find('.n-data-table-expand-trigger').trigger('click');
    await flushPromises();
    await nextTick();
    expect(loader).toHaveBeenCalledTimes(2);
    expect(wrapper.find('.issues-row-detail-text').text()).toContain('重试成功');
    wrapper.unmount();
  });
});
