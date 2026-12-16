'use strict';

/**
 * 后台任务访问 CSC-Codex 会话的直连通道（Service/dfx_platform/ops_session_access.js）。
 *
 * 起因：看门狗原先用 HTTP 打自己的 /api/ai/sessions/:cid/messages，那条路由第一步
 * 就要「当前登录用户」，后台进程没有 cookie → 每轮 401「未获取到用户工号」，
 * 一条记录都推不动。这里验证：身份来自巡检记录（cluster_ip → 维护人 → 执行机），
 * 全程不碰用户接口。
 */

const mockLog = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../Service/utils/logger', () => ({
    createLogger: jest.fn(() => mockLog),
    createInspectionLogger: jest.fn(() => mockLog),
}));

const sa = require('../../Service/dfx_platform/ops_session_access');

const RUNTIME_ROW = {
    employee_id: '79579',
    workspace_agent_id: 6,
    daemon_id: 'daemon-79579',
    workspace_path: '/config/data/ops',
    init_status: 'ok',
    is_builtin: 1,
};

function fakePool(runtimes = [RUNTIME_ROW]) {
    const queries = [];
    return {
        queries,
        query: jest.fn(async (sql, params) => {
            queries.push({ sql, params });
            if (/ops_workspace_agent_runtime/.test(sql)) {
                if (/WHERE daemon_id = \?/.test(sql)) {
                    return [runtimes.filter(r => r.daemon_id === params[0]
                        && (!params[1] || r.employee_id === params[1])), []];
                }
                return [runtimes.filter(r => r.employee_id === params[0]), []];
            }
            return [[], []];
        }),
    };
}

const hardwareDbOf = (map) => ({
    getBatchClusterMaintainer: jest.fn(async () => map),
});

const shenmaOf = (result) => ({
    getValidToken: jest.fn(async () => result),
});

function aiSessionOf(handler) {
    const calls = [];
    return {
        calls,
        proxyToDevice: jest.fn(async (daemonId, subPath, opts) => {
            calls.push({ daemonId, subPath, opts });
            return handler(daemonId, subPath, opts);
        }),
    };
}

beforeEach(() => jest.clearAllMocks());

describe('employeeIdOf · 从「姓名+工号」取工号', () => {
    test('正常「姓名+工号」取末尾数字', () => {
        expect(sa.employeeIdOf('罗旭79579')).toBe('79579');
    });

    test('纯工号原样返回', () => {
        expect(sa.employeeIdOf('00000')).toBe('00000');
    });

    test('没有工号返回空串', () => {
        expect(sa.employeeIdOf('罗旭')).toBe('');
        expect(sa.employeeIdOf('')).toBe('');
        expect(sa.employeeIdOf(null)).toBe('');
    });
});

describe('resolveForRecord · 会话去处取自记录本身', () => {
    const row = {
        result_id: 'task_1',
        cluster_ip: '10.103.180.40',
        codex_thread_id: 'cid-1',
        codex_daemon_id: 'daemon-79579',
        codex_employee_id: '79579',
    };

    test('记录带 daemon 时直接按 daemon 取运行时，完全不看维护人', async () => {
        const hw = { getBatchClusterMaintainer: jest.fn(async () => new Map()) };
        const pool = fakePool();
        const r = await sa.resolveForRecord(pool, row, {
            hardwareDb: hw,
            shenma: shenmaOf({ token: 'tok', baseUrl: 'https://shenma.test' }),
        });

        expect(r.error).toBeUndefined();
        expect(r.runtime.daemon_id).toBe('daemon-79579');
        // 关键：不问维护人，也不选机器
        expect(hw.getBatchClusterMaintainer).not.toHaveBeenCalled();
        expect(pool.queries[0].sql).toMatch(/WHERE daemon_id = \? AND employee_id = \?/);
    });

    test('记录带 daemon 但运行时已不存在 → 明确报错，不退回维护人猜测', async () => {
        const hw = { getBatchClusterMaintainer: jest.fn(async () => new Map([['10.103.180.40', '罗旭79579']])) };
        const r = await sa.resolveForRecord(fakePool([]), row, {
            hardwareDb: hw,
            shenma: shenmaOf({ token: 'tok', baseUrl: 'x' }),
        });
        expect(r.error).toMatch(/运行时已不存在/);
        expect(hw.getBatchClusterMaintainer).not.toHaveBeenCalled();
    });

    test('旧记录（无 daemon）才回退按环境反查维护人', async () => {
        const legacy = { ...row, codex_daemon_id: null, codex_employee_id: null };
        const hw = { getBatchClusterMaintainer: jest.fn(async () => new Map([['10.103.180.40', '罗旭79579']])) };
        const r = await sa.resolveForRecord(fakePool(), legacy, {
            hardwareDb: hw,
            shenma: shenmaOf({ token: 'tok', baseUrl: 'x' }),
        });
        expect(r.error).toBeUndefined();
        expect(hw.getBatchClusterMaintainer).toHaveBeenCalledWith(['10.103.180.40']);
    });
});

describe('resolveForEnv · 下发时按环境决定交给谁（唯一需要维护人的场景）', () => {
    test('维护人 → 就绪运行时 → token，全部命中返回 opts', async () => {
        const pool = fakePool();
        const r = await sa.resolveForEnv(pool, '10.103.180.40', {
            hardwareDb: hardwareDbOf(new Map([['10.103.180.40', '罗旭79579']])),
            shenma: shenmaOf({ token: 'tok', baseUrl: 'https://shenma.test' }),
        });

        expect(r.error).toBeUndefined();
        expect(r.maintainer).toBe('罗旭79579');
        expect(r.runtime.daemon_id).toBe('daemon-79579');
        expect(r.opts.token).toBe('tok');
    });

    test('查不到维护人 → 明确报错，不发起设备请求', async () => {
        const r = await sa.resolveForEnv(fakePool(), '1.1.1.1', {
            hardwareDb: hardwareDbOf(new Map()),
            shenma: shenmaOf({ token: 'tok', baseUrl: 'x' }),
        });
        expect(r.error).toMatch(/未找到维护人/);
        expect(r.runtime).toBeUndefined();
    });

    test('维护人没有就绪运行时 → 报错（不会退化成别的机器）', async () => {
        const r = await sa.resolveForEnv(fakePool([]), '10.103.180.40', {
            hardwareDb: hardwareDbOf(new Map([['10.103.180.40', '罗旭79579']])),
            shenma: shenmaOf({ token: 'tok', baseUrl: 'x' }),
        });
        expect(r.error).toMatch(/没有已就绪的执行机运行时/);
    });

    test('运行时没有 token → 报错', async () => {
        const r = await sa.resolveForEnv(fakePool(), '10.103.180.40', {
            hardwareDb: hardwareDbOf(new Map([['10.103.180.40', '罗旭79579']])),
            shenma: shenmaOf(null),
        });
        expect(r.error).toMatch(/无可用 token/);
    });

    test('查维护人抛错时降级为「未找到」，不冒泡中断整轮', async () => {
        const hw = { getBatchClusterMaintainer: jest.fn(async () => { throw new Error('hw down'); }) };
        const r = await sa.resolveForEnv(fakePool(), '10.103.180.40', {
            hardwareDb: hw,
            shenma: shenmaOf({ token: 'tok', baseUrl: 'x' }),
        });
        expect(r.error).toMatch(/未找到维护人/);
        expect(mockLog.warn).toHaveBeenCalled();
    });
});

describe('pickRuntime · 选择规则', () => {
    test('按工号查，只认工号精确匹配的行', async () => {
        const pool = fakePool([
            { ...RUNTIME_ROW, employee_id: '79579' },
            { ...RUNTIME_ROW, employee_id: '99999', daemon_id: 'other' },
        ]);
        const rt = await sa.pickRuntime(pool, '罗旭79579');
        expect(rt.employee_id).toBe('79579');
    });

    test('SQL 限定 init_status=ok 且 daemon 非空', async () => {
        const pool = fakePool();
        await sa.pickRuntime(pool, '罗旭79579');
        const sql = pool.queries[0].sql;
        expect(sql).toMatch(/init_status = 'ok'/);
        expect(sql).toMatch(/daemon_id IS NOT NULL/);
        expect(sql).toMatch(/ORDER BY COALESCE\(t\.is_builtin, 0\) DESC/);
    });

    test('没有工号不查库', async () => {
        const pool = fakePool();
        expect(await sa.pickRuntime(pool, '罗旭')).toBeNull();
        expect(pool.query).not.toHaveBeenCalled();
    });
});

describe('makeSessionApi · 直连设备，不走用户 HTTP 接口', () => {
    // 记录自带 daemon：这是新记录的常态，也是看门狗的真实路径
    function ctx({ runtimeRows = [RUNTIME_ROW], token = { token: 'tok', baseUrl: 'https://shenma.test' }, handler } = {}) {
        const pool = fakePool(runtimeRows);
        const aiSession = aiSessionOf(handler || (() => ({ status: 200, json: { items: [] } })));
        const hw = hardwareDbOf(new Map());
        return {
            aiSession,
            pool,
            hw,
            api: sa.makeSessionApi({
                pool,
                row: {
                    result_id: 'task_1', cluster_ip: '10.103.180.40', codex_thread_id: 'cid-1',
                    codex_daemon_id: 'daemon-79579', codex_employee_id: '79579',
                },
                hardwareDb: hw,
                shenma: shenmaOf(token),
                aiSession,
            }),
        };
    }

    test('GET 消息 → 用记录里的 daemon 直连 /messages，不查维护人', async () => {
        const { api, aiSession, hw } = ctx({ handler: () => ({ status: 200, json: { items: [{ text: 'hi' }] } }) });

        const data = await api('GET', '/api/ai/sessions/cid-1/messages');

        expect(data.items).toHaveLength(1);
        expect(hw.getBatchClusterMaintainer).not.toHaveBeenCalled();
        const [call] = aiSession.calls;
        expect(call.daemonId).toBe('daemon-79579');
        expect(call.subPath).toBe('/api/v1/conversations/cid-1/messages');
        expect(call.opts.token).toBe('tok');
    });

    test('老记录无 daemon 时，走回退路径也能直连（不再 401）', async () => {
        const pool = fakePool();
        const aiSession = aiSessionOf(() => ({ status: 200, json: { items: [] } }));
        const api = sa.makeSessionApi({
            pool,
            row: { result_id: 'old', cluster_ip: '10.103.180.40', codex_thread_id: 'cid-1' },
            hardwareDb: hardwareDbOf(new Map([['10.103.180.40', '罗旭79579']])),
            shenma: shenmaOf({ token: 'tok', baseUrl: 'x' }),
            aiSession,
        });

        await api('GET', '/api/ai/sessions/cid-1/messages');
        expect(aiSession.calls[0].daemonId).toBe('daemon-79579');
    });

    test('旧口径：用维护人执行机的 daemon 直连 /messages', async () => {
        const { api, aiSession } = ctx({ handler: () => ({ status: 200, json: { items: [{ text: 'hi' }] } }) });

        const data = await api('GET', '/api/ai/sessions/cid-1/messages');

        expect(data.items).toHaveLength(1);
        const [call] = aiSession.calls;
        expect(call.daemonId).toBe('daemon-79579');
        expect(call.subPath).toBe('/api/v1/conversations/cid-1/messages');
        expect(call.opts.token).toBe('tok');
    });

    test('POST prompt → 打到 prompt/async，agent=Default', async () => {
        const { api, aiSession } = ctx({ handler: () => ({ status: 202, json: { accepted: true } }) });

        await api('POST', '/api/ai/sessions/cid-1/prompt', { parts: [{ type: 'text', text: '继续' }] });

        const [call] = aiSession.calls;
        expect(call.subPath).toBe('/api/v1/conversations/cid-1/prompt/async');
        expect(call.opts.method).toBe('POST');
        expect(call.opts.body.parts[0].text).toBe('继续');
        expect(call.opts.body.agent).toBe('Default');
    });

    test('身份只解析一次：同一访问器多次调用复用', async () => {
        const { api, pool } = ctx();
        await api('GET', '/api/ai/sessions/cid-1/messages');
        await api('GET', '/api/ai/sessions/cid-1/messages');
        // 运行时查询只应发生一次
        expect(pool.queries.filter(q => /ops_workspace_agent_runtime/.test(q.sql))).toHaveLength(1);
    });

    test('身份解析失败时不发设备请求，抛 412', async () => {
        const { api, aiSession } = ctx({ runtimeRows: [] });
        await expect(api('GET', '/api/ai/sessions/cid-1/messages'))
            .rejects.toThrow(/运行时已不存在/);
        expect(aiSession.proxyToDevice).not.toHaveBeenCalled();
    });

    test('设备返回非 200 → 抛错（供上层记 warn 并继续）', async () => {
        const { api } = ctx({ handler: () => ({ status: 503, json: { error: { message: 'codex: connection closed' } } }) });
        await expect(api('GET', '/api/ai/sessions/cid-1/messages'))
            .rejects.toThrow(/HTTP 503/);
    });

    test('路径里拿不到 cid → 抛错，不盲发请求', async () => {
        const { api, aiSession } = ctx();
        await expect(api('GET', '/api/something/else')).rejects.toThrow(/无法从路径解析会话 cid/);
        expect(aiSession.proxyToDevice).not.toHaveBeenCalled();
    });

    test('不支持的方法/路径 → 明确报错', async () => {
        const { api } = ctx();
        await expect(api('DELETE', '/api/ai/sessions/cid-1/messages')).rejects.toThrow(/不支持的方法/);
    });
});
