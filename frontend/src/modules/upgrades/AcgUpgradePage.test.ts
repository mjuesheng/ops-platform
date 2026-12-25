import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const api = vi.hoisted(() => ({
  acgUpgradeApi: vi.fn(),
}));
vi.mock('../../api/upgrades', () => api);

const messageMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
const dialogMock = vi.hoisted(() => ({
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { defineComponent: d, h: hh } = await import('vue');
  return {
    NButton: d({
      props: ['type', 'loading', 'disabled', 'size'],
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () => hh('button', { disabled: props.disabled, onClick: () => emit('click') }, [slots.icon?.(), slots.default?.()]);
      },
    }),
    NDrawer: d({
      props: ['show'],
      setup(props, { slots }) {
        return () => (props.show ? hh('div', { class: 'n-drawer-stub' }, slots.default?.()) : null);
      },
    }),
    NDrawerContent: d({
      props: ['title', 'closable'],
      setup(props, { slots }) {
        return () => hh('div', { class: 'n-drawer-content-stub' }, [
          hh('div', { class: 'drawer-title' }, props.title),
          slots.default?.(),
        ]);
      },
    }),
    NInput: d({
      props: ['value', 'type', 'placeholder'],
      emits: ['update:value'],
      setup: () => () => hh('input', { class: 'n-input-stub' }),
    }),
    NModal: d({
      props: ['show', 'title', 'preset'],
      setup(props, { slots }) {
        return () => (props.show ? hh('div', { class: 'n-modal-stub' }, slots.default?.()) : null);
      },
    }),
    NPagination: d({
      props: ['page', 'pageSize', 'itemCount', 'pageSizes', 'showSizePicker'],
      setup: () => () => hh('div', { class: 'n-pagination-stub' }),
    }),
    NSelect: d({
      props: ['value', 'options', 'multiple', 'filterable', 'clearable', 'placeholder'],
      setup: () => () => hh('div', { class: 'n-select-stub' }),
    }),
    NSwitch: d({
      props: ['value'],
      setup: () => () => hh('span', { class: 'n-switch-stub' }),
    }),
    useDialog: () => dialogMock,
    useMessage: () => messageMock,
  };
});

import AcgUpgradePage from './AcgUpgradePage.vue';

const OVERVIEW = { role: 'admin', environments: [], downloads: [], download_enabled: true };

function batch(id: string, name: string) {
  return {
    id,
    name,
    file_name: `${id}.bin`,
    package_version: '1.0',
    arch: 'x86',
    dry_run: false,
    status: 'succeeded',
    total: 1,
    succeeded: 1,
    failed: 0,
    cancelled: 0,
    running: 0,
    uncertain: 0,
    created_by: 'admin',
    created_at: '2026-01-01T00:00:00Z',
    started_at: null,
    finished_at: null,
  };
}

function record(id: string, env: string) {
  return {
    id,
    batch_id: `batch-${id}`,
    env_key: env,
    cluster_ip: '10.0.0.1',
    file_name: 'pkg.bin',
    package_version: '1.0',
    dry_run: false,
    status: 'succeeded',
    error: null,
    exit_code: 0,
    batch_name: env,
    created_by: 'admin',
    created_at: '2026-01-01T00:00:00Z',
    started_at: null,
    finished_at: null,
  };
}

function job(id: string, log: string, status = 'succeeded') {
  return {
    id,
    env_key: 'env1',
    cluster_ip: '10.0.0.1',
    file_name: 'pkg.bin',
    package_version: '1.0',
    arch: 'x86',
    dry_run: false,
    status,
    log,
    error: null,
    exit_code: 0,
    batch_id: 'batch-a',
    batch_name: '批次 A',
    created_by: 'admin',
    created_at: '2026-01-01T00:00:00Z',
    started_at: null,
    finished_at: null,
  };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

async function flushMicrotasks(times = 8) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.clearAllMocks();
  (window as unknown as { PlatformProduct: unknown }).PlatformProduct = {
    current: () => 'acg',
    select: vi.fn(),
    url: (s: string) => s,
    authenticate: vi.fn(),
    catalog: vi.fn(),
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('AcgUpgradePage · 请求竞态', () => {
  it('批次详情先后打开：先发的迟到响应不覆盖后打开的详情', async () => {
    const detailA = deferred<unknown>();
    const detailB = deferred<unknown>();
    const A = batch('batch-a', '批次 A');
    const B = batch('batch-b', '批次 B');
    api.acgUpgradeApi.mockImplementation((_product: string, path: string) => {
      if (path === '/overview') return Promise.resolve(OVERVIEW);
      if (path.startsWith('/acg-upgrade/batches?')) return Promise.resolve({ items: [A, B], total: 2 });
      if (path === '/acg-upgrade/batches/batch-a') return detailA.promise;
      if (path === '/acg-upgrade/batches/batch-b') return detailB.promise;
      return Promise.resolve({ items: [], total: 0 });
    });
    const wrapper = mount(AcgUpgradePage);
    await flushPromises();
    await flushPromises();
    const names = wrapper.findAll('button.acg-name');
    expect(names).toHaveLength(2);
    await names[0].trigger('click');
    await names[1].trigger('click');
    await flushPromises();
    detailB.resolve({ ...B, targets: [] });
    await flushPromises();
    expect(wrapper.find('.drawer-title').text()).toContain('批次 B');
    detailA.resolve({ ...A, targets: [] });
    await flushPromises();
    expect(wrapper.find('.drawer-title').text()).toContain('批次 B');
    expect(wrapper.find('.drawer-title').text()).not.toContain('批次 A');
    wrapper.unmount();
  });

  it('切换升级记录日志：先发的迟到响应不覆盖后选中的日志', async () => {
    const jobA = deferred<unknown>();
    const jobB = deferred<unknown>();
    const recA = record('job-a', 'env1');
    const recB = record('job-b', 'env2');
    api.acgUpgradeApi.mockImplementation((_product: string, path: string) => {
      if (path === '/overview') return Promise.resolve(OVERVIEW);
      if (path.startsWith('/acg-upgrade/batches?')) return Promise.resolve({ items: [], total: 0 });
      if (path.startsWith('/acg-upgrade/records?')) return Promise.resolve({ items: [recA, recB], total: 2 });
      if (path === '/acg-upgrade/jobs/job-a') return jobA.promise;
      if (path === '/acg-upgrade/jobs/job-b') return jobB.promise;
      return Promise.resolve({});
    });
    const wrapper = mount(AcgUpgradePage);
    await flushPromises();
    await flushPromises();
    await wrapper.findAll('.acg-tabs button')[2].trigger('click');
    await flushPromises();
    const rows = wrapper.findAll('.acg-record-row');
    expect(rows).toHaveLength(2);
    await rows[0].trigger('click');
    await rows[1].trigger('click');
    await flushPromises();
    jobB.resolve(job('job-b', 'B-log'));
    await flushPromises();
    expect(wrapper.find('.acg-log').text()).toBe('B-log');
    expect(wrapper.find('.acg-log').attributes('data-job-id')).toBe('job-b');
    jobA.resolve(job('job-a', 'A-stale'));
    await flushPromises();
    expect(wrapper.find('.acg-log').text()).toBe('B-log');
    expect(wrapper.find('.acg-log').attributes('data-job-id')).toBe('job-b');
    wrapper.unmount();
  });

  it('刷新日志的迟到响应不覆盖已切换的新日志', async () => {
    vi.useFakeTimers();
    const jobAInitial = deferred<unknown>();
    const jobARefresh = deferred<unknown>();
    const recA = record('job-a', 'env1');
    const recB = record('job-b', 'env2');
    let jobACalls = 0;
    api.acgUpgradeApi.mockImplementation((_product: string, path: string) => {
      if (path === '/overview') return Promise.resolve(OVERVIEW);
      if (path.startsWith('/acg-upgrade/batches?')) return Promise.resolve({ items: [], total: 0 });
      if (path.startsWith('/acg-upgrade/records?')) return Promise.resolve({ items: [recA, recB], total: 2 });
      if (path === '/acg-upgrade/jobs/job-a') {
        jobACalls += 1;
        return jobACalls === 1 ? jobAInitial.promise : jobARefresh.promise;
      }
      if (path === '/acg-upgrade/jobs/job-b') return Promise.resolve(job('job-b', 'B-log'));
      return Promise.resolve({});
    });
    const wrapper = mount(AcgUpgradePage);
    await flushMicrotasks();
    await wrapper.findAll('.acg-tabs button')[2].trigger('click');
    await flushMicrotasks();
    const rows = wrapper.findAll('.acg-record-row');
    await rows[0].trigger('click');
    await flushMicrotasks();
    jobAInitial.resolve(job('job-a', 'A-initial', 'running'));
    await flushMicrotasks();
    expect(wrapper.find('.acg-log').text()).toBe('A-initial');

    await vi.advanceTimersByTimeAsync(2000);
    await flushMicrotasks();
    expect(api.acgUpgradeApi.mock.calls.filter((call) => call[1] === '/acg-upgrade/jobs/job-a')).toHaveLength(2);

    await rows[1].trigger('click');
    await flushMicrotasks();
    expect(wrapper.find('.acg-log').text()).toBe('B-log');
    expect(wrapper.find('.acg-log').attributes('data-job-id')).toBe('job-b');

    jobARefresh.resolve(job('job-a', 'A-stale'));
    await flushMicrotasks();
    expect(wrapper.find('.acg-log').text()).toBe('B-log');
    expect(wrapper.find('.acg-log').attributes('data-job-id')).toBe('job-b');
    wrapper.unmount();
  });
});

describe('AcgUpgradePage · 轮询保护与列表序号', () => {
  it('批次列表慢响应不覆盖后发起的刷新结果', async () => {
    const first = deferred<unknown>();
    let calls = 0;
    api.acgUpgradeApi.mockImplementation((_product: string, path: string) => {
      if (path === '/overview') return Promise.resolve(OVERVIEW);
      if (path.startsWith('/acg-upgrade/batches?')) {
        calls += 1;
        return calls === 1
          ? first.promise
          : Promise.resolve({ items: [batch('batch-new', '新批次')], total: 1 });
      }
      return Promise.resolve({});
    });
    const wrapper = mount(AcgUpgradePage);
    await flushPromises();
    await flushPromises();
    expect(wrapper.text()).toContain('正在加载批次');
    await (wrapper.vm as unknown as { refresh: () => Promise<void> }).refresh();
    await flushPromises();
    await flushPromises();
    expect(wrapper.text()).toContain('新批次');
    first.resolve({ items: [batch('batch-old', '旧批次')], total: 1 });
    await flushPromises();
    expect(wrapper.text()).toContain('新批次');
    expect(wrapper.text()).not.toContain('旧批次');
    wrapper.unmount();
  });

  it('升级记录慢响应不覆盖后发起的刷新结果', async () => {
    const first = deferred<unknown>();
    let calls = 0;
    api.acgUpgradeApi.mockImplementation((_product: string, path: string) => {
      if (path === '/overview') return Promise.resolve(OVERVIEW);
      if (path.startsWith('/acg-upgrade/batches?')) return Promise.resolve({ items: [], total: 0 });
      if (path.startsWith('/acg-upgrade/records?')) {
        calls += 1;
        return calls === 1
          ? first.promise
          : Promise.resolve({ items: [record('job-new', 'env-new')], total: 1 });
      }
      return Promise.resolve({});
    });
    const wrapper = mount(AcgUpgradePage);
    await flushPromises();
    await flushPromises();
    await wrapper.findAll('.acg-tabs button')[2].trigger('click');
    await flushPromises();
    await (wrapper.vm as unknown as { refresh: () => Promise<void> }).refresh();
    await flushPromises();
    await flushPromises();
    expect(wrapper.text()).toContain('env-new');
    first.resolve({ items: [record('job-old', 'env-old')], total: 1 });
    await flushPromises();
    expect(wrapper.text()).toContain('env-new');
    expect(wrapper.text()).not.toContain('env-old');
    wrapper.unmount();
  });

  it('轮询请求在途时不会并发发起下一轮详情刷新', async () => {
    vi.useFakeTimers();
    let detailCalls = 0;
    const pending = deferred<unknown>();
    api.acgUpgradeApi.mockImplementation((_product: string, path: string) => {
      if (path === '/overview') return Promise.resolve(OVERVIEW);
      if (path.startsWith('/acg-upgrade/batches?')) {
        return Promise.resolve({ items: [batch('batch-a', '批次 A')], total: 1 });
      }
      if (path === '/acg-upgrade/batches/batch-a') {
        detailCalls += 1;
        if (detailCalls === 1) {
          return Promise.resolve({ ...batch('batch-a', '批次 A'), status: 'running', targets: [] });
        }
        if (detailCalls === 2) return pending.promise;
        return Promise.resolve({ ...batch('batch-a', '批次 A'), status: 'succeeded', targets: [] });
      }
      return Promise.resolve({});
    });
    const wrapper = mount(AcgUpgradePage);
    await flushMicrotasks();
    await flushMicrotasks();
    await wrapper.find('button.acg-name').trigger('click');
    await flushMicrotasks();
    expect(detailCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(2000);
    await flushMicrotasks();
    expect(detailCalls).toBe(2);

    await vi.advanceTimersByTimeAsync(4000);
    await flushMicrotasks();
    expect(detailCalls).toBe(2);

    pending.resolve({ ...batch('batch-a', '批次 A'), status: 'running', targets: [] });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(2000);
    await flushMicrotasks();
    expect(detailCalls).toBe(3);

    wrapper.unmount();
    await vi.advanceTimersByTimeAsync(4000);
    expect(detailCalls).toBe(3);
  });
});