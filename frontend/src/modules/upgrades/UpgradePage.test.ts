import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({
  routerPush: vi.fn(),
  acgRefresh: vi.fn(),
  route: null as unknown as Record<string, unknown>,
}));

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  if (!mocks.route) mocks.route = reactive({ name: 'upgrades', query: {}, fullPath: '/upgrades' });
  return {
    useRoute: () => mocks.route,
    useRouter: () => ({ push: mocks.routerPush, replace: vi.fn() }),
  };
});

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      props: ['type', 'loading', 'disabled'],
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () => h('button', {
          'data-type': props.type,
          disabled: props.disabled,
          onClick: () => emit('click'),
        }, [slots.icon?.(), slots.default?.()]);
      },
    }),
    NAlert: defineComponent({
      props: ['type'],
      setup(props, { slots }) {
        return () => h('div', { class: 'n-alert-stub', 'data-type': props.type }, slots.default?.());
      },
    }),
    NSelect: defineComponent({
      props: ['value', 'options'],
      emits: ['update:value'],
      setup: () => () => h('div', { class: 'n-select-stub' }),
    }),
    NInput: defineComponent({
      props: ['value', 'type'],
      emits: ['update:value'],
      setup: () => () => h('input', { class: 'n-input-stub' }),
    }),
    NEmpty: defineComponent({
      props: ['description'],
      setup: (props) => () => h('div', { class: 'n-empty-stub' }, props.description),
    }),
    NSpin: defineComponent({
      setup: () => () => h('div', { class: 'n-spin-stub' }),
    }),
    NTag: defineComponent({
      props: ['type', 'size'],
      setup(props, { slots }) {
        return () => h('span', { class: 'n-tag-stub', 'data-type': props.type }, slots.default?.());
      },
    }),
  };
});

vi.mock('./AcgUpgradePage.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      setup(_, { expose }) {
        expose({ refresh: mocks.acgRefresh });
        return () => h('div', { class: 'mock-acg-page' }, 'ACG_MOCK');
      },
    }),
  };
});

import UpgradePage from './UpgradePage.vue';

const OVERVIEW = {
  role: 'admin',
  environments: [
    { id: 1, cluster_ip: '10.0.0.1' },
    { id: 2, cluster_ip: '10.0.0.2' },
  ],
  catalog: [
    { id: 'p1', version: '7.0.0', filename: 'pkg.pkg', arch: 'x86', size_bytes: 1048576, sha256: 'abc' },
  ],
  batches: [
    {
      id: 'b1', name: '批次一', dry_run: false, created_at: '2026-01-01T00:00:00Z',
      total: 2, succeeded: 2, failed: 0, active: 0, cancelled: 0, attention: 0,
    },
  ],
  history: [],
  downloads: [],
  download_enabled: true,
};

function setProduct(product: string) {
  (window as unknown as { PlatformProduct: unknown }).PlatformProduct = {
    current: () => product,
    select: vi.fn(),
    url: (s: string) => s,
    authenticate: vi.fn(),
    catalog: vi.fn(),
  };
}

function apiResponse(data: unknown, ok = true, code = 0, error = '') {
  return Promise.resolve({ ok, status: ok ? 200 : 500, json: async () => ({ code, data, error }) });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setProduct('hci');
  Object.assign(mocks.route as Record<string, unknown>, {
    name: 'upgrades',
    query: {},
    fullPath: '/upgrades',
  });
  mocks.routerPush.mockReset();
  fetchMock = vi.fn((url: string) => {
    if (url === '/api/platform-upgrade/overview') return apiResponse(OVERVIEW);
    if (url.startsWith('/api/platform-upgrade/records')) return apiResponse([]);
    return apiResponse(null, false, 1, 'unexpected');
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('UpgradePage · 基础渲染与权限', () => {
  it('加载 overview 后显示标题、批次与成功状态', async () => {
    const w = mount(UpgradePage);
    await flushPromises();
    await flushPromises();

    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/platform-upgrade/overview')).toBe(true);
    expect(w.find('#upgrade-title').text()).toBe('环境升级');
    expect(w.text()).toContain('批次一');
    const tag = w.findAll('.n-tag-stub').find((t) => t.text().includes('已成功'));
    expect(tag?.attributes('data-type')).toBe('success');
    w.unmount();
  });

  it('点击栏目按钮会通过 router.push 切到对应 tab', async () => {
    const w = mount(UpgradePage);
    await flushPromises();
    await flushPromises();

    const tab = w.findAll('button').find((b) => b.text() === '升级包');
    expect(tab).toBeTruthy();
    await tab!.trigger('click');
    expect(mocks.routerPush).toHaveBeenCalledWith({ name: 'upgrades', query: { tab: 'packages' } });
    w.unmount();
  });

  it('接口失败时显示错误信息', async () => {
    fetchMock.mockImplementation(() => apiResponse(null, false, 1, '升级服务不可用'));
    const w = mount(UpgradePage);
    await flushPromises();
    await flushPromises();
    expect(w.text()).toContain('升级服务不可用');
    w.unmount();
  });

  it('产品为空时提示选择产品，不发起请求', async () => {
    setProduct('');
    const w = mount(UpgradePage);
    await flushPromises();
    expect(w.text()).toContain('请先在顶部产品库选择具体产品。');
    expect(fetchMock).not.toHaveBeenCalled();
    w.unmount();
  });

  it('ACG 产品同样显示统一页面标题与刷新按钮，刷新转交 ACG 升级页', async () => {
    setProduct('acg');
    mocks.acgRefresh.mockReset().mockResolvedValue(undefined);
    const w = mount(UpgradePage);
    await flushPromises();
    expect(w.find('.mock-acg-page').text()).toBe('ACG_MOCK');
    // 标题与其他页面一致：放在页面头部，位于 ACG 子页面之前
    const head = w.find('.upgrade-head');
    expect(head.exists()).toBe(true);
    expect(head.find('#upgrade-title').text()).toBe('环境升级');
    expect(head.text()).toContain('当前产品 · ACG');
    expect(head.element.compareDocumentPosition(w.find('.mock-acg-page').element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const refreshBtn = w.findAll('button').find((b) => b.text() === '刷新');
    expect(refreshBtn).toBeTruthy();
    await refreshBtn!.trigger('click');
    await flushPromises();
    expect(mocks.acgRefresh).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    w.unmount();
  });

  it('ACG 产品直接渲染 ACG 升级页', async () => {
    setProduct('acg');
    const w = mount(UpgradePage);
    await flushPromises();
    expect(w.find('.mock-acg-page').text()).toBe('ACG_MOCK');
    expect(fetchMock).not.toHaveBeenCalled();
    w.unmount();
  });
});

describe('UpgradePage · 子视图', () => {
  it('升级包视图展示已登记升级包与大小', async () => {
    Object.assign(mocks.route as Record<string, unknown>, {
      name: 'upgrades', query: { tab: 'packages' }, fullPath: '/upgrades?tab=packages',
    });
    const w = mount(UpgradePage);
    await flushPromises();
    await flushPromises();
    expect(w.text()).toContain('已登记的升级包');
    expect(w.text()).toContain('pkg.pkg');
    expect(w.text()).toContain('1.0 MB');
    w.unmount();
  });

  it('创建批次视图在管理员下显示表单标题', async () => {
    Object.assign(mocks.route as Record<string, unknown>, {
      name: 'upgrades', query: { tab: 'create' }, fullPath: '/upgrades?tab=create',
    });
    const w = mount(UpgradePage);
    await flushPromises();
    await flushPromises();
    expect(w.text()).toContain('创建升级批次');
    expect(w.text()).toContain('提交批次');
    w.unmount();
  });
});

describe('UpgradePage · 人工核对', () => {
  it('提交核对记录失败时保留核对面板与已填内容', async () => {
    const batch = { id: 'b1', name: '批次一', dry_run: false, created_at: '2026-01-01T00:00:00Z', total: 1, succeeded: 0, failed: 1, active: 0, cancelled: 0, attention: 1 };
    const detail = {
      name: '批次一',
      targets: [{ id: 't1', cluster_ip: '10.0.0.1', status: 'uncertain', message: '等待人工核对', batch_id: 'b1', name: '目标一', updated_at: '2026-01-01T00:00:00Z' }],
    };
    let reconcileOk = false;
    fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/platform-upgrade/overview') return apiResponse({ ...OVERVIEW, batches: [batch] });
      if (url === '/api/platform-upgrade/batches/b1') return apiResponse(detail);
      if (url === '/api/platform-upgrade/targets/t1/reconcile' && init?.method === 'POST') {
        return reconcileOk ? apiResponse({}) : apiResponse(null, false, 1, '保存失败');
      }
      if (url.startsWith('/api/platform-upgrade/records')) return apiResponse([]);
      return apiResponse(null, false, 1, 'unexpected');
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount(UpgradePage);
    await flushPromises();
    await flushPromises();
    Object.assign(mocks.route as Record<string, unknown>, {
      name: 'upgrades', query: { tab: 'batch', id: 'b1' }, fullPath: '/upgrades?tab=batch&id=b1',
    });
    await flushPromises();
    await flushPromises();
    expect(w.text()).toContain('等待人工核对');
    const start = w.findAll('button').find((b) => b.text() === '核对结果');
    expect(start).toBeTruthy();
    await start!.trigger('click');
    expect(w.find('select').exists()).toBe(true);
    const select = w.find('select');
    await select.setValue('failed');
    const note = w.find('input');
    await note.setValue('已人工确认');
    const save = w.findAll('button').find((b) => b.text() === '保存核对记录');
    expect(save).toBeTruthy();
    await save!.trigger('click');
    await flushPromises();
    const posted = fetchMock.mock.calls.filter((c) => c[0] === '/api/platform-upgrade/targets/t1/reconcile');
    expect(posted).toHaveLength(1);
    expect(JSON.parse(String(posted[0][1]?.body))).toEqual({ status: 'failed', evidence: '已人工确认' });
    expect(w.text()).toContain('保存失败');
    expect(w.find('select').exists()).toBe(true);
    expect((w.find('select').element as HTMLSelectElement).value).toBe('failed');
    expect((w.find('input').element as HTMLInputElement).value).toBe('已人工确认');
    reconcileOk = true;
    await w.findAll('button').find((b) => b.text() === '保存核对记录')!.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.find('select').exists()).toBe(false);
    w.unmount();
  });

});