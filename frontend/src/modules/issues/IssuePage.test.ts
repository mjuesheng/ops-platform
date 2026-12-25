/**
 * 问题管理页面测试（IssuePage.vue）。
 * 覆盖：仅 HCI&SCP 产品可用、首屏优先渲染人员周提交趋势、加载失败重试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({
  getTeamIssues: vi.fn(),
  getTeamSettings: vi.fn(),
  getIssueSyncConfig: vi.fn(),
  getTeamIssueDetail: vi.fn(),
  messageError: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NAlert: defineComponent({
      props: ['type', 'title'],
      setup(props, { slots }) {
        return () => h('div', { class: 'n-alert-stub', 'data-type': props.type }, [
          props.title ? h('span', { class: 'n-alert-title' }, props.title) : null,
          slots.default?.(),
        ]);
      },
    }),
    NButton: defineComponent({
      props: ['type', 'loading', 'size'],
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () => h('button', {
          class: 'n-button-stub',
          'data-type': props.type,
          onClick: () => emit('click'),
        }, [slots.icon?.(), slots.default?.()]);
      },
    }),
    NCard: defineComponent({
      props: ['title', 'size'],
      setup(props, { slots }) {
        return () => h('section', { class: 'n-card-stub' }, [
          h('span', { class: 'n-card-title' }, props.title || ''),
          slots.default?.(),
        ]);
      },
    }),
    NFlex: defineComponent({
      setup(_, { slots }) {
        return () => h('div', { class: 'n-flex-stub' }, slots.default?.());
      },
    }),
    NSpin: defineComponent({
      setup: () => () => h('div', { class: 'n-spin-stub' }),
    }),
    NTabs: defineComponent({
      props: ['value', 'type'],
      emits: ['update:value'],
      setup(_, { slots }) {
        return () => h('div', { class: 'n-tabs-stub' }, slots.default?.());
      },
    }),
    NTabPane: defineComponent({
      props: ['name', 'tab', 'displayDirective'],
      setup(props, { slots }) {
        return () => h('div', {
          class: 'n-tab-pane-stub',
          'data-name': props.name,
          'data-display-directive': props.displayDirective || '',
        }, [
          h('span', { class: 'n-tab-title' }, props.tab || ''),
          slots.default?.(),
        ]);
      },
    }),
    useMessage: () => ({ error: mocks.messageError, success: vi.fn(), warning: vi.fn() }),
  };
});

vi.mock('./AuthorWeekTrend.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['issues'],
      setup: () => () => h('div', { class: 'mock-trend' }),
    }),
  };
});

vi.mock('./IssueStatsCards.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['issues', 'memberCount', 'repoCount', 'lastSyncAt', 'lastSyncStatus'],
      setup: (props) => () =>
        h('div', {
          class: 'mock-stats',
          'data-last-sync-at': props.lastSyncAt || '',
          'data-last-sync-status': props.lastSyncStatus || '',
        }),
    }),
  };
});

vi.mock('./IssueTable.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['rows', 'loading', 'emptyText', 'showRepo', 'initialState'],
      emits: ['view', 'sync'],
      setup: (props, { emit }) => () =>
        h(
          'div',
          { class: 'mock-table', 'data-rows': props.rows?.length ?? 0 },
          (props.rows || []).map((row: { iid: number }) =>
            h(
              'button',
              {
                class: 'mock-sync',
                'data-iid': String(row.iid),
                onClick: () => emit('sync', row),
              },
              `sync-${row.iid}`,
            ),
          ),
        ),
    }),
  };
});

vi.mock('./TeamIssuesView.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['rows', 'loading', 'source', 'warning'],
      setup: () => () => h('div', { class: 'mock-team' }),
    }),
  };
});

vi.mock('./RepoIssuesView.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['repos', 'baseUrl'],
      setup: () => () => h('div', { class: 'mock-repo' }),
    }),
  };
});

vi.mock('./IssueSettingsModal.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['show', 'settings'],
      emits: ['update:show', 'saved'],
      setup: () => () => h('div', { class: 'mock-modal' }),
    }),
  };
});
vi.mock('./IssueSyncModal.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['show', 'syncConfig'],
      emits: ['update:show', 'synced'],
      setup: () => () => h('div', { class: 'mock-modal' }),
    }),
  };
});
vi.mock('./IssueCreateModal.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['show'],
      emits: ['update:show', 'created'],
      setup: () => () => h('div', { class: 'mock-modal' }),
    }),
  };
});
vi.mock('./IssueSyncToRepoModal.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['show', 'source'],
      emits: ['update:show', 'synced'],
      setup: (props) => () =>
        h('div', {
          class: 'mock-sync-to-repo',
          'data-show': String(props.show),
          'data-description': props.source?.description || '',
          'data-iid': String(props.source?.iid ?? ''),
        }),
    }),
  };
});

vi.mock('../../api/issues', () => ({
  getTeamIssues: mocks.getTeamIssues,
  getTeamSettings: mocks.getTeamSettings,
  getIssueSyncConfig: mocks.getIssueSyncConfig,
  getTeamIssueDetail: mocks.getTeamIssueDetail,
}));

import IssuePage from './IssuePage.vue';

function setProduct(code: string) {
  (window as unknown as { PlatformProduct: Record<string, unknown> }).PlatformProduct = {
    current: () => code,
    select: vi.fn(),
    catalog: vi.fn(),
    authenticate: vi.fn(),
  };
}

const ISSUES = {
  data: [
    {
      iid: 1,
      title: '问题一',
      description: '',
      state: 'opened',
      author: 'alice',
      author_name: 'Alice',
      created_at: '2026-12-23T10:00:00',
      web_url: 'http://gitlab/vt/issue/1',
      labels: [],
      repo_name: 'VT-issue',
      repo_project: 'http://gitlab/vt/issue',
    },
  ],
  source: 'db',
  count: 1,
};

beforeEach(() => {
  mocks.getTeamIssues.mockReset().mockResolvedValue(ISSUES);
  mocks.getTeamSettings.mockReset().mockResolvedValue({
    success: true,
    canEdit: true,
    members: [{ code: '1', name: '张三', gitlab_username: 'zs' }],
    repos: [{ name: 'VT-issue', project: 'http://gitlab/vt/issue', description: '' }],
    responsibility: [],
  });
  mocks.getIssueSyncConfig.mockReset().mockResolvedValue({ last_sync_status: 'success', last_sync_at: '2026-12-23T09:00:00' });
  mocks.getTeamIssueDetail.mockReset().mockResolvedValue({ description: '' });
  mocks.messageError.mockReset();
  setProduct('hci');
});

afterEach(() => {
  vi.clearAllMocks();
  delete (window as unknown as { PlatformProduct?: unknown }).PlatformProduct;
});

describe('IssuePage 产品范围', () => {
  it('非 HCI&SCP 产品显示不支持提示且不请求问题数据', async () => {
    setProduct('acg');
    const wrapper = mount(IssuePage, { shallow: false });
    await flushPromises();

    expect(wrapper.find('#page-issues').exists()).toBe(true);
    expect(wrapper.find('#issues-title').text()).toBe('问题管理');
    expect(wrapper.text()).toContain('问题管理仅支持 HCI&SCP 产品');
    expect(wrapper.find('.n-tabs-stub').exists()).toBe(false);
    expect(mocks.getTeamIssues).not.toHaveBeenCalled();
    expect(mocks.getTeamSettings).not.toHaveBeenCalled();
    expect(mocks.getIssueSyncConfig).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('HCI&SCP 产品加载数据并首屏优先渲染人员周提交趋势', async () => {
    const wrapper = mount(IssuePage);
    await flushPromises();

    expect(mocks.getTeamIssues).toHaveBeenCalledTimes(1);
    expect(mocks.getTeamSettings).toHaveBeenCalledTimes(1);
    expect(mocks.getIssueSyncConfig).toHaveBeenCalledTimes(1);

    const blocks = wrapper.findAll('.issues-overview-block');
    expect(blocks).toHaveLength(2);
    expect(blocks[0].find('.mock-trend').exists()).toBe(true);
    expect(blocks[1].find('.mock-stats').exists()).toBe(true);
    expect(wrapper.find('.mock-table').attributes('data-rows')).toBe('1');
    // 三个页签都使用 show:lazy，首次显示后保留实例（切换页签不重建、不重复请求）
    const panes = wrapper.findAll('.n-tab-pane-stub');
    expect(panes).toHaveLength(3);
    expect(panes.map((pane) => pane.attributes('data-display-directive'))).toEqual([
      'show:lazy',
      'show:lazy',
      'show:lazy',
    ]);
    wrapper.unmount();
  });

  it('加载问题列表失败时展示错误与重试按钮，重试后恢复', async () => {
    mocks.getTeamIssues.mockRejectedValueOnce(new Error('数据库不可用'));
    const wrapper = mount(IssuePage);
    await flushPromises();

    const alerts = wrapper.findAll('.n-alert-stub');
    const errorAlert = alerts.find((item) => item.attributes('data-type') === 'error');
    expect(errorAlert?.text()).toContain('数据库不可用');
    expect(errorAlert?.text()).toContain('加载问题列表失败');

    const retry = errorAlert?.findAll('.n-button-stub').find((item) => item.text() === '重试');
    await retry?.trigger('click');
    await flushPromises();

    expect(mocks.getTeamIssues).toHaveBeenCalledTimes(2);
    expect(wrapper.findAll('.n-alert-stub').some((item) => item.attributes('data-type') === 'error')).toBe(false);
    wrapper.unmount();
  });
});

describe('IssuePage 同步到其它仓库的正文补齐', () => {
  it('列表行无正文时先拉取详情再打开同步弹窗', async () => {
    mocks.getTeamIssueDetail.mockResolvedValueOnce({ description: '源 Issue 正文' });
    const wrapper = mount(IssuePage);
    await flushPromises();

    await wrapper.find('.mock-sync[data-iid="1"]').trigger('click');
    await flushPromises();

    expect(mocks.getTeamIssueDetail).toHaveBeenCalledWith('VT-issue', 1);
    const modal = wrapper.find('.mock-sync-to-repo');
    expect(modal.attributes('data-show')).toBe('true');
    expect(modal.attributes('data-description')).toBe('源 Issue 正文');
    expect(modal.attributes('data-iid')).toBe('1');
    wrapper.unmount();
  });

  it('列表行已有正文时直接打开弹窗，不重复拉取详情', async () => {
    mocks.getTeamIssues.mockResolvedValue({
      ...ISSUES,
      data: [{ ...ISSUES.data[0], description: '已有正文' }],
    });
    const wrapper = mount(IssuePage);
    await flushPromises();

    await wrapper.find('.mock-sync[data-iid="1"]').trigger('click');
    await flushPromises();

    expect(mocks.getTeamIssueDetail).not.toHaveBeenCalled();
    const modal = wrapper.find('.mock-sync-to-repo');
    expect(modal.attributes('data-show')).toBe('true');
    expect(modal.attributes('data-description')).toBe('已有正文');
    wrapper.unmount();
  });

  it('连续点击不同行时只保留最后一次同步的详情', async () => {
    let resolveFirst: (value: unknown) => void = () => undefined;
    mocks.getTeamIssues.mockResolvedValue({
      ...ISSUES,
      data: [
        { ...ISSUES.data[0], iid: 1, created_at: '2026-12-23T10:00:00' },
        { ...ISSUES.data[0], iid: 2, created_at: '2026-12-24T10:00:00' },
      ],
      count: 2,
    });
    mocks.getTeamIssueDetail
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ description: '第二条正文' });
    const wrapper = mount(IssuePage);
    await flushPromises();

    await wrapper.find('.mock-sync[data-iid="1"]').trigger('click');
    await wrapper.find('.mock-sync[data-iid="2"]').trigger('click');
    await flushPromises();
    resolveFirst({ description: '第一条正文' });
    await flushPromises();

    const modal = wrapper.find('.mock-sync-to-repo');
    expect(modal.attributes('data-description')).toBe('第二条正文');
    expect(modal.attributes('data-iid')).toBe('2');
    wrapper.unmount();
  });

  it('拉取详情失败时仍打开弹窗且正文为空', async () => {
    mocks.getTeamIssueDetail.mockRejectedValueOnce(new Error('详情不可用'));
    const wrapper = mount(IssuePage);
    await flushPromises();

    await wrapper.find('.mock-sync[data-iid="1"]').trigger('click');
    await flushPromises();

    const modal = wrapper.find('.mock-sync-to-repo');
    expect(modal.attributes('data-show')).toBe('true');
    expect(modal.attributes('data-description')).toBe('');
    expect(modal.attributes('data-iid')).toBe('1');
    wrapper.unmount();
  });
});

describe('IssuePage 同步配置竞态', () => {
  it('并发加载同步配置时丢弃过期响应，保留最新状态', async () => {
    let resolveFirst: (value: unknown) => void = () => undefined;
    let resolveSecond: (value: unknown) => void = () => undefined;
    mocks.getIssueSyncConfig
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );
    const wrapper = mount(IssuePage);
    await flushPromises();
    expect(wrapper.find('.mock-stats').attributes('data-last-sync-at')).toBe('');

    const refresh = wrapper.findAll('.n-button-stub').find((item) => item.text().includes('刷新'));
    await refresh!.trigger('click');
    await flushPromises();

    resolveSecond({ last_sync_status: 'success', last_sync_at: '2026-12-24T12:00:00' });
    await flushPromises();
    expect(wrapper.find('.mock-stats').attributes('data-last-sync-at')).toBe('2026-12-24T12:00:00');
    expect(wrapper.find('.mock-stats').attributes('data-last-sync-status')).toBe('success');

    resolveFirst({ last_sync_status: 'failed', last_sync_at: '2026-12-23T09:00:00' });
    await flushPromises();
    expect(wrapper.find('.mock-stats').attributes('data-last-sync-at')).toBe('2026-12-24T12:00:00');
    expect(wrapper.find('.mock-stats').attributes('data-last-sync-status')).toBe('success');
    wrapper.unmount();
  });
});
