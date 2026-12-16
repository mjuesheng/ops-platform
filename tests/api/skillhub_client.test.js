'use strict';

/**
 * skillhub_client：按 slug 精确查 hub 版本。
 *
 * 关键约束：hub 单个 workspace 有 4000+ 技能，全量翻页既慢又会被 maxPage 截断，
 * 所以必须靠 `search` 收敛；而 search 是模糊匹配，命中结果还要按 slug 精确比对。
 */

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

jest.mock('../../config', () => ({
    loadShenmaConfig: () => ({
        base_url: 'https://hub.example.com',
        costrict_header: '1',
        http_timeout_ms: 5000,
    }),
}));

const hub = require('../../Service/dfx_platform/skillhub_client');

/** 用一个假的 fetch 接管全局，记录请求 URL 并按 path 回应。 */
function mockFetch(handler) {
    const calls = [];
    global.fetch = jest.fn(async (url) => {
        calls.push(url);
        const body = handler(url);
        return { ok: true, status: 200, json: async () => body };
    });
    return calls;
}

const OPTS = { token: 'tk', workspaceId: 'ws-1' };

describe('skillhub_client.latestVersions', () => {
    afterEach(() => { delete global.fetch; });

    test('按 slug 用 search 查询，不翻全量', async () => {
        const calls = mockFetch(() => ({
            items: [{ slug: 'env-ops', version: '8.0.0+abc' }], hasMore: false,
        }));
        const out = await hub.latestVersions(['env-ops'], OPTS);
        expect(out).toEqual({ 'env-ops': '8.0.0+abc' });
        expect(calls.length).toBe(1);
        expect(calls[0]).toContain('search=env-ops');
        expect(calls[0]).toContain('type=skill');
        expect(calls[0]).toContain('workspace_id=ws-1');
    });

    test('search 模糊命中其他 slug 时，按精确 slug 过滤', async () => {
        mockFetch((url) => {
            // 查 env-ops 时 hub 也返回 env-ops-legacy
            if (url.includes('search=env-ops')) {
                return { items: [
                    { slug: 'env-ops-legacy', version: '1.0.0' },
                    { slug: 'env-ops', version: '8.0.0+abc' },
                ], hasMore: false };
            }
            return { items: [], hasMore: false };
        });
        const out = await hub.latestVersions(['env-ops'], OPTS);
        expect(out).toEqual({ 'env-ops': '8.0.0+abc' });
    });

    test('多个 slug 各查一次', async () => {
        const calls = mockFetch((url) => {
            if (url.includes('search=skill-a')) return { items: [{ slug: 'skill-a', version: '1.0.0' }] };
            if (url.includes('search=skill-b')) return { items: [{ slug: 'skill-b', version: '2.0.0' }] };
            return { items: [] };
        });
        const out = await hub.latestVersions(['skill-a', 'skill-b'], OPTS);
        expect(out).toEqual({ 'skill-a': '1.0.0', 'skill-b': '2.0.0' });
        expect(calls.length).toBe(2);
    });

    test('hub 上不存在的 slug 不出现在结果里', async () => {
        mockFetch(() => ({ items: [], hasMore: false }));
        const out = await hub.latestVersions(['nope'], OPTS);
        expect(out).toEqual({});
    });

    test('多页时继续翻页直到 hasMore=false', async () => {
        let n = 0;
        const calls = mockFetch(() => {
            n++;
            if (n === 1) return { items: [{ slug: 'env-ops-legacy', version: '1.0.0' }], hasMore: true };
            return { items: [{ slug: 'env-ops', version: '8.0.0+abc' }], hasMore: false };
        });
        const out = await hub.latestVersions(['env-ops'], OPTS);
        expect(out).toEqual({ 'env-ops': '8.0.0+abc' });
        expect(calls.length).toBe(2);
        expect(calls[1]).toContain('page=2');
    });

    test('缺 token / workspaceId → 抛错（不静默返回空）', async () => {
        await expect(hub.latestVersions(['env-ops'], { workspaceId: 'ws-1' }))
            .rejects.toThrow(/token/);
        await expect(hub.latestVersions(['env-ops'], { token: 'tk' }))
            .rejects.toThrow(/workspace_id/);
    });

    test('hub 返回非 2xx → 抛错', async () => {
        global.fetch = jest.fn(async () => ({ ok: false, status: 503 }));
        await expect(hub.latestVersions(['env-ops'], OPTS)).rejects.toThrow(/503/);
    });

    test('请求带 costrict 头与 Bearer token', async () => {
        let captured = null;
        global.fetch = jest.fn(async (url, init) => {
            captured = init;
            return { ok: true, status: 200, json: async () => ({ items: [] }) };
        });
        await hub.latestVersions(['env-ops'], OPTS);
        expect(captured.headers.Authorization).toBe('Bearer tk');
        expect(captured.headers['x-costrict']).toBe('1');
    });
});

describe('skillhub_client：插件与类型识别', () => {
    afterEach(() => { delete global.fetch; });

    test('插件按 type=plugin 查询，版本与技能同名也不串', async () => {
        const calls = mockFetch((url) => {
            if (url.includes('type=plugin')) {
                return { items: [{ slug: 'cosknow', version: '2.6.24+a84b169', itemType: 'plugin' }] };
            }
            return { items: [{ slug: 'cosknow', version: '0.0.1', itemType: 'skill' }] };
        });
        const out = await hub.latestVersions([{ slug: 'cosknow', type: 'plugin' }], OPTS);
        expect(out).toEqual({ cosknow: '2.6.24+a84b169' });
        expect(calls.length).toBe(1);
        expect(calls[0]).toContain('type=plugin');
        expect(calls[0]).toContain('search=cosknow');
    });

    test('probeItem：技能查不到时回落到插件', async () => {
        const calls = mockFetch((url) => {
            if (url.includes('type=plugin')) {
                return { items: [{ slug: 'cosknow', version: '2.6.24', itemType: 'plugin' }] };
            }
            return { items: [] };
        });
        const hit = await hub.probeItem('cosknow', OPTS);
        expect(hit).toEqual({ type: 'plugin', version: '2.6.24' });
        expect(calls.length).toBe(2);        // 先 skill，再 plugin
        expect(calls[0]).toContain('type=skill');
        expect(calls[1]).toContain('type=plugin');
    });

    test('probeItem：同名同 slug 时优先按技能（保持旧行为）', async () => {
        mockFetch((url) => {
            const type = url.includes('type=plugin') ? 'plugin' : 'skill';
            return { items: [{ slug: 'dup', version: '1.0', itemType: type }] };
        });
        expect(await hub.probeItem('dup', OPTS)).toEqual({ type: 'skill', version: '1.0' });
    });
});

describe('skillhub_client.findItem：git 兜底取仓库地址', () => {
    afterEach(() => { delete global.fetch; });

    test('列表条目直接带 sourceRepoUrl 时不再查详情', async () => {
        const calls = mockFetch(() => ({
            items: [{
                id: 'it-1', slug: 'cloud-dfx-ops', version: '2.0.0+abc', itemType: 'plugin',
                sourceRepoUrl: 'https://git.example/group/cloud-dfx-ops',
                sourceRepoRef: 'main', gitSha: 'abc1234abcd',
            }],
            hasMore: false,
        }));
        const it = await hub.findItem('cloud-dfx-ops', { ...OPTS, type: 'plugin' });
        expect(it.sourceRepoUrl).toBe('https://git.example/group/cloud-dfx-ops');
        expect(it.sourceRepoRef).toBe('main');
        expect(calls.length).toBe(1);
        expect(calls[0]).toContain('search=cloud-dfx-ops');
        expect(calls[0]).toContain('type=plugin');
    });

    test('列表不带仓库地址时用详情接口补（/workflow-backend/api/items/{id}）', async () => {
        const calls = mockFetch((url) => {
            if (url.includes('/workflow-backend/api/items/it-9')) {
                return {
                    id: 'it-9', slug: 'ops-all-check',
                    sourceRepoUrl: 'https://git.example/group/ops-all-check',
                    sourceRepoRef: 'release', gitSha: 'beef1234',
                };
            }
            return {
                items: [{ id: 'it-9', slug: 'ops-all-check', version: '1.0.0', itemType: 'plugin' }],
                hasMore: false,
            };
        });
        const it = await hub.findItem('ops-all-check', { ...OPTS, type: 'plugin' });
        expect(it.sourceRepoUrl).toBe('https://git.example/group/ops-all-check');
        expect(it.sourceRepoRef).toBe('release');
        expect(calls.some(u => u.includes('/workflow-backend/api/items/it-9'))).toBe(true);
    });

    test('精确匹配 slug 与类型，不拿同名技能/模糊命中凑数', async () => {
        mockFetch(() => ({
            items: [
                { slug: 'ops-all-check-legacy', version: '1.0', itemType: 'plugin' },
                { slug: 'ops-all-check', version: '2.0', itemType: 'skill' },
            ],
            hasMore: false,
        }));
        expect(await hub.findItem('ops-all-check', { ...OPTS, type: 'plugin' })).toBeNull();
    });

    test('条目接口是公开读：不带 token/workspaceId 也能查到', async () => {
        const calls = mockFetch(() => ({
            items: [{
                slug: 'ops-all-check', version: '1.0', itemType: 'plugin',
                sourceRepoUrl: 'https://git.example/group/ops-all-check',
            }],
            hasMore: false,
        }));
        const it = await hub.findItem('ops-all-check', { type: 'plugin' });
        expect(it.sourceRepoUrl).toBe('https://git.example/group/ops-all-check');
        expect(calls[0]).not.toContain('workspace_id=');
    });
});
