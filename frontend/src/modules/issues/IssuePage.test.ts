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
      setup: () => () => h('div', { class: 'mock-stats' }),
    }),
  };
});

vi.mock('./IssueTable.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      props: ['rows', 'loading', 'emptyText', 'showRepo', 'initialState'],
      setup: (props) => () => h('div', { class: 'mock-table', 'data-rows': props.rows?.length ?? 0 }),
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
      setup: () => () => h('div', { class: 'mock-modal' }),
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
