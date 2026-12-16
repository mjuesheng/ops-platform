/**
 * codex_recovery：cs-bridge 连接断开后的平台侧自动恢复
 *
 * 背景：cs-bridge 的 stdout 读取循环遇到 >64KB 的单行会退出，此后
 * **所有**会话请求都返回 503 "codex: connection closed"。平台必须能
 * 识别这一种错误，重启 agent 后把原请求重试一次；其它错误原样返回。
 */
jest.mock('../../Service/dfx_platform/agent_baseline', () => ({
    restartAgent: jest.fn(),
}));
jest.mock('../../Service/dfx_platform/workspace_agent', () => ({
    getSshCredential: jest.fn(),
}));

const agentBaseline = require('../../Service/dfx_platform/agent_baseline');
const workspaceAgent = require('../../Service/dfx_platform/workspace_agent');
const recovery = require('../../Service/dfx_platform/codex_recovery');

const LOST = {
    status: 503,
    text: '{"error":"codex: connection closed"}',
};
const OK = { status: 200, text: '{}' };
// 探活查不存在的 thread：连接正常时设备回 503 UNAVAILABLE "thread not loaded"
const ALIVE = {
    status: 503,
    text: '{"ok":false,"error":{"code":"UNAVAILABLE","message":"thread not loaded: 00000000-0000-0000-0000-000000000000"}}',
};

function initPool(employeeId = '59032') {
    recovery.init({
        query: jest.fn().mockResolvedValue([[{ employee_id: employeeId }]]),
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    initPool();
    workspaceAgent.getSshCredential.mockResolvedValue({
        cloud_ip: '10.0.0.9',
        password: 'pw',
    });
    agentBaseline.restartAgent.mockResolvedValue({ ok: true });
});

describe('isConnectionLost', () => {
    test('识别 503 + codex connection closed', () => {
        expect(recovery.isConnectionLost(LOST)).toBe(true);
    });

    test('识别 connection closed before write completed', () => {
        expect(recovery.isConnectionLost({
            status: 503,
            text: 'codex: connection closed before write completed',
        })).toBe(true);
    });

    test('非 5xx 不触发', () => {
        expect(recovery.isConnectionLost({ status: 200, text: 'codex: connection closed' })).toBe(false);
    });

    test('其它 503 不触发（不能把真实故障都当连接断开）', () => {
        expect(recovery.isConnectionLost({ status: 503, text: '{"error":"upstream busy"}' })).toBe(false);
    });
});

describe('withCodexRecovery', () => {
    test('连接断开 → 重启一次 → 等恢复 → 重试成功', async () => {
        const call = jest.fn()
            .mockResolvedValueOnce(LOST)
            .mockResolvedValueOnce(OK);
        const probe = jest.fn().mockResolvedValue(OK);

        const res = await recovery.withCodexRecovery('daemon-a', call, probe);

        expect(res).toBe(OK);
        expect(agentBaseline.restartAgent).toHaveBeenCalledTimes(1);
        expect(agentBaseline.restartAgent).toHaveBeenCalledWith('10.0.0.9', 'pw');
        expect(call).toHaveBeenCalledTimes(2);
        // 重试成功的那次带标记，调用方可以提示用户"经历过自动恢复"
        expect(res.codexRecovered).toBe(true);
    });

    test('正常响应不重启、不重试', async () => {
        const call = jest.fn().mockResolvedValue(OK);
        const probe = jest.fn();

        const res = await recovery.withCodexRecovery('daemon-b', call, probe);

        expect(res).toBe(OK);
        expect(agentBaseline.restartAgent).not.toHaveBeenCalled();
        expect(call).toHaveBeenCalledTimes(1);
    });

    test('重启失败 → 原样返回第一次的错误', async () => {
        agentBaseline.restartAgent.mockResolvedValue({ ok: false, error: 'ssh timeout' });
        const call = jest.fn().mockResolvedValue(LOST);
        const probe = jest.fn();

        const res = await recovery.withCodexRecovery('daemon-c', call, probe);

        expect(res).toBe(LOST);
        expect(call).toHaveBeenCalledTimes(1);
    });

    test('取不到 SSH 凭据 → 不重启，原样返回', async () => {
        workspaceAgent.getSshCredential.mockResolvedValue(null);
        const call = jest.fn().mockResolvedValue(LOST);

        const res = await recovery.withCodexRecovery('daemon-d', call, jest.fn());

        expect(res).toBe(LOST);
        expect(agentBaseline.restartAgent).not.toHaveBeenCalled();
    });

    test('读循环死后的 "agent backend did not handle" + 探活断开 → 重启但不重试原请求', async () => {
        const backendDown = {
            status: 503,
            text: 'agent backend did not handle GET /api/v1/conversations/01a18297/messages',
        };
        const call = jest.fn().mockResolvedValue(backendDown);
        const probe = jest.fn()
            .mockResolvedValueOnce(LOST)
            .mockResolvedValue(ALIVE);

        const res = await recovery.withCodexRecovery('daemon-i', call, probe);

        expect(res).toBe(backendDown);
        expect(agentBaseline.restartAgent).toHaveBeenCalledTimes(1);
        // 重试会把刚恢复的桥再读挂，所以只调用一次
        expect(call).toHaveBeenCalledTimes(1);
        // 调用方据此区分"桥挂了"与"会话本来就不存在"
        expect(res.codexBridgeDown).toBe(true);
    });

    test('会话不存在（HTTP 404）但桥还活着 → 不重启、不重试', async () => {
        const notFound = {
            status: 503,
            text: 'agent backend GET /api/v1/conversations/xxx/messages: HTTP 404: '
                + '{"code":"NOT_FOUND","message":"conversation not found: xxx"}',
        };
        const call = jest.fn().mockResolvedValue(notFound);
        const probe = jest.fn().mockResolvedValue(ALIVE);

        const res = await recovery.withCodexRecovery('daemon-j', call, probe);

        expect(res).toBe(notFound);
        expect(agentBaseline.restartAgent).not.toHaveBeenCalled();
        expect(call).toHaveBeenCalledTimes(1);
    });

    test('冷却期内不重复重启', async () => {
        const call = jest.fn().mockResolvedValue(LOST);
        const probe = jest.fn().mockResolvedValue(OK);

        await recovery.withCodexRecovery('daemon-e', call, probe);
        expect(agentBaseline.restartAgent).toHaveBeenCalledTimes(1);

        await recovery.withCodexRecovery('daemon-e', call, probe);
        expect(agentBaseline.restartAgent).toHaveBeenCalledTimes(1);
    });
});

describe('isProbeAlive', () => {
    test('200 正常响应视为存活', () => {
        expect(recovery.isProbeAlive(OK)).toBe(true);
    });

    test('503 thread not loaded 视为存活（探活就是查不存在的 thread）', () => {
        expect(recovery.isProbeAlive(ALIVE)).toBe(true);
    });

    test('503 codex: connection closed 视为断开', () => {
        expect(recovery.isProbeAlive(LOST)).toBe(false);
    });

    test('无响应视为断开', () => {
        expect(recovery.isProbeAlive(null)).toBe(false);
        expect(recovery.isProbeAlive(undefined)).toBe(false);
    });
});

describe('probeState', () => {
    test('thread not loaded → alive', async () => {
        expect(await recovery.probeState('d1', jest.fn().mockResolvedValue(ALIVE))).toBe('alive');
    });

    test('connection closed → lost', async () => {
        expect(await recovery.probeState('d2', jest.fn().mockResolvedValue(LOST))).toBe('lost');
    });

    test('探活请求抛错 → unknown', async () => {
        expect(await recovery.probeState('d3', jest.fn().mockRejectedValue(new Error('network down'))))
            .toBe('unknown');
    });
});

describe('probeAndRecover', () => {
    test('探活发现连接断开 → 返回 recovering 并后台重启 agent', async () => {
        const probe = jest.fn()
            .mockResolvedValueOnce(LOST)
            .mockResolvedValue(ALIVE);

        const status = await recovery.probeAndRecover('daemon-f', probe);

        expect(status).toEqual({ alive: false, recovering: true });
        // 恢复是后台任务，等一个 tick 让 restartAgent 被调用
        await new Promise(resolve => setImmediate(resolve));
        expect(agentBaseline.restartAgent).toHaveBeenCalledTimes(1);
    });

    test('探活正常 → alive 且不重启', async () => {
        const probe = jest.fn().mockResolvedValue(ALIVE);

        const status = await recovery.probeAndRecover('daemon-g', probe);

        expect(status).toEqual({ alive: true, recovering: false });
        expect(agentBaseline.restartAgent).not.toHaveBeenCalled();
    });

    test('探活请求抛错 → 不重启', async () => {
        const probe = jest.fn().mockRejectedValue(new Error('network down'));

        const status = await recovery.probeAndRecover('daemon-h', probe);

        expect(status).toEqual({ alive: false, recovering: false });
        expect(agentBaseline.restartAgent).not.toHaveBeenCalled();
    });
});
