import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick, reactive } from 'vue';

const route = reactive({
  name: 'dashboard',
  fullPath: '/dashboard',
  query: {} as Record<string, unknown>,
  meta: { title: '运维看板' } as Record<string, unknown>,
});
let localTab = false;

vi.mock('vue-router', () => ({
  useRoute: () => route,
}));
vi.mock('./router', () => ({
  isLocalTab: () => localTab,
}));

import LegacyPage from './LegacyPage.vue';

function setRoute(patch: {
  name: string;
  fullPath?: string;
  query?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}) {
  route.name = patch.name;
  route.fullPath = patch.fullPath ?? '/' + patch.name;
  route.query = patch.query ?? {};
  route.meta = patch.meta ?? { title: patch.name };
}

describe('LegacyPage · 旧页面挂载/卸载桥', () => {
  beforeEach(() => {
    localTab = false;
    setRoute({ name: 'dashboard', fullPath: '/dashboard', query: {}, meta: { title: '运维看板' } });
    (window as unknown as { legacyConsole: unknown }).legacyConsole = {
      names: ['dashboard', 'personnel'],
      mount: vi.fn(),
      leave: vi.fn(),
    };
  });

  it('挂载时把页面名、字符串化后的 query 和宿主元素交给 legacyConsole.mount', () => {
    setRoute({
      name: 'dashboard',
      fullPath: '/dashboard?env=10.0.0.1&tab=suite',
      query: { env: '10.0.0.1', tab: 'suite' },
      meta: { title: '运维看板' },
    });
    const w = mount(LegacyPage);
    const legacy = (window as unknown as { legacyConsole: { mount: ReturnType<typeof vi.fn>; leave: ReturnType<typeof vi.fn> } }).legacyConsole;
    expect(legacy.mount).toHaveBeenCalledTimes(1);
    expect(legacy.mount).toHaveBeenCalledWith('dashboard', { env: '10.0.0.1', tab: 'suite' }, w.find('section').element);
    expect(w.find('section').attributes('aria-label')).toBe('运维看板');
    w.unmount();
  });

  it('路由变化时先 leave 旧页面，再 mount 新页面', async () => {
    const w = mount(LegacyPage);
    const legacy = (window as unknown as { legacyConsole: { mount: ReturnType<typeof vi.fn>; leave: ReturnType<typeof vi.fn> } }).legacyConsole;

    setRoute({ name: 'personnel', fullPath: '/personnel', query: {}, meta: { title: '人员' } });
    await nextTick();
    await nextTick();

    expect(legacy.leave).toHaveBeenCalledWith('dashboard');
    expect(legacy.mount).toHaveBeenLastCalledWith('personnel', {}, w.find('section').element);
    w.unmount();
  });

  it('卸载时 leave 当前页面', () => {
    const w = mount(LegacyPage);
    const legacy = (window as unknown as { legacyConsole: { mount: ReturnType<typeof vi.fn>; leave: ReturnType<typeof vi.fn> } }).legacyConsole;
    w.unmount();
    expect(legacy.leave).toHaveBeenCalledWith('dashboard');
  });

  it('query 多值参数取第一个非空值，不拼接成逗号串', () => {
    setRoute({
      name: 'dashboard',
      fullPath: '/dashboard?env=10.0.0.1&env=10.0.0.2&tab&tab=suite&empty',
      query: { env: ['10.0.0.1', '10.0.0.2'], tab: [null, 'suite'], empty: [] },
      meta: { title: '运维看板' },
    });
    const w = mount(LegacyPage);
    const legacy = (window as unknown as { legacyConsole: { mount: ReturnType<typeof vi.fn> } }).legacyConsole;
    expect(legacy.mount).toHaveBeenCalledWith(
      'dashboard',
      { env: '10.0.0.1', tab: 'suite' },
      w.find('section').element,
    );
    w.unmount();
  });

  it('本地 tab 命中时跳过 mount/leave', async () => {
    localTab = true;
    setRoute({ name: 'dashboard', fullPath: '/dashboard', query: {}, meta: { title: '运维看板' } });
    const w = mount(LegacyPage);
    const legacy = (window as unknown as { legacyConsole: { mount: ReturnType<typeof vi.fn>; leave: ReturnType<typeof vi.fn> } }).legacyConsole;
    expect(legacy.mount).not.toHaveBeenCalled();

    localTab = false;
    setRoute({ name: 'personnel', fullPath: '/personnel', query: {}, meta: { title: '人员' } });
    await nextTick();
    await nextTick();
    expect(legacy.mount).toHaveBeenCalledWith('personnel', {}, w.find('section').element);
    w.unmount();
  });
});
