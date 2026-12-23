import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../modules/issues/IssuePage.vue', () => ({
  default: { name: 'IssuePage', render: () => null },
}));

/**
 * 外壳路由表 / 兼容入口的回归测试。
 *
 * 锁定：
 *   - titles 覆盖所有旧页面名
 *   - 旧页面名都挂到 LegacyPage，/upgrades 走 UpgradePage
 *   - /、/ai-chat、未知路径的重定向
 *   - window.ConsoleRouter.go / replaceTab / isLocalTab 的兼容语义
 */

const LEGACY_NAMES = [
  'dashboard', 'monitor', 'environments', 'ops', 'test-suite',
  'ai-assistant', 'model-library', 'settings', 'test-plan', 'personnel',
  'monitor-detail', 'monitor-processes', 'log-detail', 'inspection-detail',
  'pipeline-inspection', 'testclaw-detail', 'experience-library',
  'special-check', 'pipeline-detail',
];

async function loadRouter() {
  vi.resetModules();
  (window as unknown as { legacyConsole: unknown }).legacyConsole = {
    names: LEGACY_NAMES,
    mount: vi.fn(),
    leave: vi.fn(),
  };
  return await import('./router');
}

beforeEach(() => {
  window.location.hash = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('router · 路由表', () => {
  it('titles 覆盖所有旧页面名，且都有对应路由', async () => {
    const { titles, router } = await loadRouter();
    for (const name of LEGACY_NAMES) {
      expect(titles[name], `${name} 缺少标题`).toBeTruthy();
      expect(router.hasRoute(name), `${name} 缺少路由`).toBe(true);
    }
    expect(router.getRoutes().find((r) => r.name === 'personnel')?.path).toBe('/personnel');
    expect(router.getRoutes().find((r) => r.name === 'settings')?.meta.title).toBe('设置');
  }, 20000);

  it('/upgrades 指向升级页，meta.title 正确', async () => {
    const { router } = await loadRouter();
    const r = router.getRoutes().find((route) => route.name === 'upgrades');
    expect(r?.path).toBe('/upgrades');
    expect(r?.meta.title).toBe('环境升级');
    expect(r?.components?.default).toBeTruthy();
  });

  it('/issues 指向问题管理页，meta.title 正确', async () => {
    const { router, titles } = await loadRouter();
    const r = router.getRoutes().find((route) => route.name === 'issues');
    expect(r?.path).toBe('/issues');
    expect(r?.meta.title).toBe('问题管理');
    expect(titles.issues).toBe('问题管理');
    expect(r?.components?.default).toBeTruthy();
  });

  it('根路径跳转到运维看板', async () => {
    const { router } = await loadRouter();
    await router.push('/');
    expect(router.currentRoute.value.name).toBe('dashboard');
    expect(router.currentRoute.value.path).toBe('/dashboard');
  });

  it('/ai-chat 重定向到 ai-assistant 的 runtime 标签并保留 query', async () => {
    const { router } = await loadRouter();
    await router.push('/ai-chat?foo=1');
    expect(router.currentRoute.value.name).toBe('ai-assistant');
    expect(router.currentRoute.value.query).toEqual({ foo: '1', tab: 'runtime' });
  });

  it('未知路径回落到运维看板', async () => {
    const { router } = await loadRouter();
    await router.push('/no-such-page');
    expect(router.currentRoute.value.name).toBe('dashboard');
  });
});

describe('router · window.ConsoleRouter 兼容入口', () => {
  it('go 按名字跳转并带 query', async () => {
    const { router } = await loadRouter();
    await router.push('/dashboard');
    window.ConsoleRouter.go('personnel', { a: '1' });
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('personnel'));
    expect(router.currentRoute.value.query).toEqual({ a: '1' });
  });

  it('go(ai-chat) 转成 ai-assistant + tab=runtime', async () => {
    const { router } = await loadRouter();
    await router.push('/dashboard');
    window.ConsoleRouter.go('ai-chat', { x: '2' });
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('ai-assistant'));
    expect(router.currentRoute.value.query).toEqual({ x: '2', tab: 'runtime' });
  });

  it('go 到不存在的页面时回到运维看板', async () => {
    const { router } = await loadRouter();
    await router.push('/personnel');
    window.ConsoleRouter.go('does-not-exist');
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('dashboard'));
  });

  it('replaceTab 替换地址，并让 isLocalTab 只命中一次', async () => {
    const { router, isLocalTab } = await loadRouter();
    await router.push('/dashboard');

    window.ConsoleRouter.replaceTab('#personnel?tab=suite');
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('personnel'));
    expect(router.currentRoute.value.fullPath).toBe('/personnel?tab=suite');

    expect(isLocalTab('/personnel?tab=suite')).toBe(true);
    expect(isLocalTab('/personnel?tab=suite')).toBe(false);
  });

  it('replaceTab 传入当前地址时不重复替换', async () => {
    const { router, isLocalTab } = await loadRouter();
    await router.push('/personnel?tab=suite');
    window.ConsoleRouter.replaceTab('#personnel?tab=suite');
    expect(isLocalTab('/personnel?tab=suite')).toBe(false);
  });
});
