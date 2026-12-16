'use strict';

/**
 * 巡检会话的定位与回写。
 *
 * 背景：平台下发巡检时，会话是设备侧建的，平台只拿到一个 sessionId，
 * 以前没人把它落到 `testclaw_results_new.codex_thread_id`。审核阶段找不到
 * 原会话就新建一个，还把新 id 扩散给同集群所有空行——列表的「AI 会话」
 * 于是指向空空的审核会话，AI 下发也丢了运维的原始上下文。
 *
 * 这里锁两件事：
 *   1. 新建的审核会话绝不写回 codex_thread_id（不能顶替运维会话）；
 *   2. 库里没有记录时，能回设备按目录反查到巡检会话并补写回本结果。
 */

jest.mock('../../Service/api_server/modules/auth', () => ({
    getCurrentUser: () => ({ employeeId: '59032' }),
}));

const api = require('../../Service/dfx_platform/anomaly_review_api');
const aiSession = require('../../Service/dfx_platform/ai_session');
const shenma = require('../../Service/dfx_platform/shenma');
const workspaceAgent = require('../../Service/dfx_platform/workspace_agent');

jest.mock('../../Service/dfx_platform/ai_session');
jest.mock('../../Service/dfx_platform/shenma');
jest.mock('../../Service/dfx_platform/workspace_agent');

/** 设备目录里造几条会话，messages 决定首条用户消息内容 */
function deviceWith(convs) {
    return async (daemonId, path) => {
        if (/\/conversations\?directory=/.test(path)) {
            return { status: 200, json: convs.map(c => ({
                id: c.id, title: c.title, createdAt: c.createdAt,
            })) };
        }
        const m = path.match(/\/conversations\/([^/]+)\/messages/);
        if (m) {
            const hit = convs.find(c => c.id === decodeURIComponent(m[1]));
            return { status: 200, json: (hit ? hit.messages : []).map(t => ({
                info: { role: 'user', agent: 'csc' }, parts: [{ type: 'text', text: t }],
            })) };
        }
        return { status: 404, json: {} };
    };
}

beforeEach(() => {
    jest.resetAllMocks();
    shenma.getValidToken = jest.fn(async () => ({ token: '<REDACTED>', baseUrl: 'http://dev' }));
    // resolveBuiltinAgentId 走 getBuiltinTemplate
    workspaceAgent.getBuiltinTemplate = jest.fn(async () => ({ id: 1 }));
    workspaceAgent.getMyRuntime = jest.fn(async () => ({
        daemon_id: 'd1', workspace_path: '/config/data/ops',
    }));
});

describe('findRunSessionOnDevice · 按首条消息反查巡检会话', () => {
    test('认首条用户消息里带 env-ops 的那个，不认标题', async () => {
        // 审核会话的标题被设备改写过，正是以前按标题挑错的来源
        aiSession.proxyToDevice = jest.fn(deviceWith([
            { id: 'review-new', title: '【审核结论】异常 #293…', createdAt: 300,
              messages: ['【审核结论】异常 #293 已通过，请提交 issue'] },
            { id: 'run-1103', title: '【审核结论】异常 #290…', createdAt: 200,
              messages: ['请使用env-ops下的技能根据测试类型进行巡检…巡检时间范围 11-02 ~ 11-03'] },
            { id: 'run-1102', title: '巡检', createdAt: 100,
              messages: ['请使用env-ops下的技能根据测试类型进行巡检…巡检时间范围 11-01 ~ 11-02'] },
        ]));
        const found = await api.findRunSessionOnDevice({
            daemonId: 'd1', token: '<REDACTED>', baseUrl: 'http://dev', workspacePath: '/config/data/ops',
        });
        expect(found).toBe('run-1103');   // 最新的那条巡检会话
    });

    test('没有巡检会话时返回 null，不瞎挑一条', async () => {
        aiSession.proxyToDevice = jest.fn(deviceWith([
            { id: 'review-new', title: '审核', createdAt: 300, messages: ['【审核结论】…'] },
        ]));
        const found = await api.findRunSessionOnDevice({
            daemonId: 'd1', token: '<REDACTED>', baseUrl: 'http://dev', workspacePath: '/config/data/ops',
        });
        expect(found).toBeNull();
    });

    test('没有工作目录就没有可比对的依据，直接返回 null', async () => {
        const spy = jest.fn();
        aiSession.proxyToDevice = spy;
        const found = await api.findRunSessionOnDevice({
            daemonId: 'd1', token: '<REDACTED>', baseUrl: 'http://dev', workspacePath: null,
        });
        expect(found).toBeNull();
        expect(spy).not.toHaveBeenCalled();
    });

    test('单个会话读失败不影响其它候选', async () => {
        const inner = deviceWith([
            { id: 'broken', createdAt: 300, messages: ['x'] },
            { id: 'run-ok', createdAt: 200, messages: ['请使用env-ops下的技能…巡检'] },
        ]);
        aiSession.proxyToDevice = jest.fn(async (d, p, o) => {
            if (/broken\/messages/.test(p)) throw new Error('boom');
            return inner(d, p, o);
        });
        const found = await api.findRunSessionOnDevice({
            daemonId: 'd1', token: '<REDACTED>', baseUrl: 'http://dev', workspacePath: '/config/data/ops',
        });
        expect(found).toBe('run-ok');
    });
});

describe('resolveCheckSession · 找不到记录时反查，新建时不回写', () => {
    function poolWith(row, updates) {
        return {
            async query(sql, params = []) {
                const s = sql.replace(/\s+/g, ' ').trim();
                if (/^SELECT .* FROM testclaw_results_new WHERE result_id = \?/.test(s)) return [[row]];
                if (/^UPDATE testclaw_results_new/.test(s)) {
                    updates.push({ sql: s, params });
                    return [{ affectedRows: 1 }];
                }
                return [[]];
            },
        };
    }

    test('设备上能反查到巡检会话 → 补写回本结果并复用', async () => {
        aiSession.proxyToDevice = jest.fn(deviceWith([
            { id: 'run-1103', createdAt: 200, messages: ['请使用env-ops下的技能…巡检'] },
        ]));
        const updates = [];
        const pool = poolWith({ result_id: 'task_x', cluster_ip: '198.51.100.12', run_owner_ref: '59032',
                                codex_thread_id: null }, updates);
        const r = await api.resolveCheckSessionOn(pool, 'task_x', '59032');
        expect(r.ok).toBe(true);
        expect(r.threadId).toBe('run-1103');
        expect(r.reusedFrom).toBe('device_lookup');
        // 只回写本结果，不扩散到同集群
        expect(updates.length).toBe(1);
        expect(updates[0].sql).not.toMatch(/cluster_ip = \?/);
    });

    test('设备上也没有巡检会话 → 新建，但绝不写回 codex_thread_id', async () => {
        // 这是原 bug：新建的审核会话被写进结果、还扩散到同集群所有空行，
        // 列表的「AI 会话」就指向了它，运维的原始上下文全丢。
        const inner = deviceWith([]);
        aiSession.proxyToDevice = jest.fn(async (d, path, opt) => {
            if (path === '/api/v1/conversations' && opt.method === 'POST') {
                return { status: 201, json: { id: 'brand-new' } };
            }
            return inner(d, path, opt);
        });
        const updates = [];
        const pool = poolWith({ result_id: 'task_x', cluster_ip: '198.51.100.12', run_owner_ref: '59032',
                                codex_thread_id: null }, updates);
        const r = await api.resolveCheckSessionOn(pool, 'task_x', '59032');
        expect(r.ok).toBe(true);
        expect(r.reusedFrom).toBe('created');
        expect(r.hasContext).toBe(false);
        expect(updates).toEqual([]);   // 一个 UPDATE 都不能有
    });
});
