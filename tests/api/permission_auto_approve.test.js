jest.mock('../../Service/dfx_platform/shenma', () => ({
    shenmaRequest: jest.fn(),
}));

const config = require('../../config');
const shenma = require('../../Service/dfx_platform/shenma');
const perm = require('../../Service/dfx_platform/permission_auto_approve');

const CFG = {
    enabled: true,
    interval_ms: 2000,
    device_ttl_ms: 60000,
    decision: 'always',
    request_timeout_ms: 5000,
    conversations_cache_ms: 5000,
    owned_retention_days: 30,
};

// tests/setup.js 的 loadShenmaConfig 默认值
const GET_PATH = '/cloud-api/cloud/device/dev1/proxy/api/v1/permissions';
const SID = '01a1e279-33c3-7991-8d09-8c4a0c5d4413';
const SID2 = '01a1e279-33c3-7991-8d09-8c4a0c5d9999';

function ourPrompt(daemonId = 'dev1', sid = SID) {
    perm.noteRequest(daemonId, `/api/v1/conversations/${sid}/prompt/async`, 'POST');
}

describe('permission_auto_approve', () => {
    beforeEach(() => {
        perm.stop();
        shenma.shenmaRequest.mockReset();
        config.loadPermissionAutoApproveConfig.mockReturnValue({ ...CFG, enabled: false });
        perm.init(null, { info() {}, warn() {}, error() {} });
        config.loadPermissionAutoApproveConfig.mockReturnValue(CFG);
    });

    afterEach(() => perm.stop());

    test('平台发起的会话：待审批权限自动回复 always，并在后续轮询去重', async () => {
        shenma.shenmaRequest
            .mockResolvedValueOnce({ status: 200, json: [
                { id: 7, sessionID: SID, tool_name: 'shell', command: 'systemctl restart x' },
            ] })
            .mockResolvedValueOnce({ status: 200, json: {} })
            .mockResolvedValueOnce({ status: 200, json: [{ id: 7, sessionID: SID }] });

        perm.touchDevice('dev1', { token: '<REDACTED>', base_url: 'https://shenma' });
        ourPrompt();
        await perm.tick();
        await perm.tick();

        expect(shenma.shenmaRequest).toHaveBeenCalledTimes(3);
        expect(shenma.shenmaRequest).toHaveBeenNthCalledWith(1, GET_PATH, {
            token: '<REDACTED>', base_url: 'https://shenma', timeout_ms: 5000,
        });
        expect(shenma.shenmaRequest).toHaveBeenNthCalledWith(2, `${GET_PATH}/7/reply`, {
            method: 'POST',
            token: '<REDACTED>',
            base_url: 'https://shenma',
            timeout_ms: 5000,
            body: { decision: 'always' },
        });
    });

    test('自动放行后把审批记录落库（供会话页展示）', async () => {
        const pool = { query: jest.fn().mockResolvedValue([{}]) };
        config.loadPermissionAutoApproveConfig.mockReturnValue({ ...CFG, enabled: false });
        perm.init(pool, { info() {}, warn() {}, error() {} });
        config.loadPermissionAutoApproveConfig.mockReturnValue(CFG);

        shenma.shenmaRequest
            .mockResolvedValueOnce({ status: 200, json: [{
                id: 0, sessionID: SID, permission: 'bash',
                metadata: { title: 'Run command: sudo true' }, askedAt: 1763200000000,
            }] })
            .mockResolvedValueOnce({ status: 200, json: {} });

        perm.touchDevice('dev1', { token: '<REDACTED>' });
        ourPrompt();
        await perm.tick();

        const ins = pool.query.mock.calls.find(c => String(c[0]).includes('ops_ai_session_permission'));
        expect(ins).toBeTruthy();
        expect(ins[1]).toEqual([SID, '0', 1763200000000, 'dev1', 'bash', 'Run command: sudo true', 'always']);
    });

    test('服务重启后从库里恢复白名单，没人重新发 prompt 也能继续自动审批', async () => {
        const pool = { query: jest.fn().mockResolvedValue([[{ session_id: SID }]]) };
        config.loadPermissionAutoApproveConfig.mockReturnValue({ ...CFG, enabled: false });
        perm.init(pool, { info() {}, warn() {}, error() {} });
        config.loadPermissionAutoApproveConfig.mockReturnValue(CFG);

        shenma.shenmaRequest
            .mockResolvedValueOnce({ status: 200, json: [{ id: 11, sessionID: SID }] })
            .mockResolvedValueOnce({ status: 200, json: {} });

        // 重启后内存白名单为空；这次只有设备访问，没有 noteRequest
        perm.touchDevice('dev1', { token: '<REDACTED>' });
        await perm.tick();

        expect(pool.query).toHaveBeenCalledWith(
            expect.stringContaining('ops_ai_session_owned'), ['dev1', 30]);
        expect(perm._sessions.get('dev1')?.has(SID)).toBe(true);
        expect(shenma.shenmaRequest).toHaveBeenNthCalledWith(2, `${GET_PATH}/11/reply`,
            expect.objectContaining({ method: 'POST', body: { decision: 'always' } }));
    });

    test('非平台发起的会话（如同机 shenma 页面手工会话）不回复', async () => {
        shenma.shenmaRequest
            .mockResolvedValueOnce({ status: 200, json: [{ id: 7, sessionID: SID2 }] })
            // 不认识的 sessionID 会查一次会话列表回溯父会话
            .mockResolvedValueOnce({ status: 200, json: [
                { id: SID, parent: null }, { id: SID2, parent: null },
            ] });

        perm.touchDevice('dev1', { token: '<REDACTED>' });
        ourPrompt('dev1', SID);
        await perm.tick();

        expect(shenma.shenmaRequest).toHaveBeenCalledTimes(2); // GET 权限 + GET 会话列表
        expect(shenma.shenmaRequest.mock.calls.some(c => c[0].endsWith('/reply'))).toBe(false);
    });

    test('子会话（子代理）继承父会话的自动审批', async () => {
        const child = '01a1e294-0000-7000-8000-000000000001';
        shenma.shenmaRequest
            .mockResolvedValueOnce({ status: 200, json: [{ id: 3, sessionID: child }] })
            .mockResolvedValueOnce({ status: 200, json: [
                { id: SID, parent: null }, { id: child, parent: SID },
            ] })
            .mockResolvedValueOnce({ status: 200, json: {} });

        perm.touchDevice('dev1', { token: '<REDACTED>' });
        ourPrompt('dev1', SID);
        await perm.tick();

        expect(shenma.shenmaRequest).toHaveBeenNthCalledWith(3, `${GET_PATH}/3/reply`,
            expect.objectContaining({ method: 'POST', body: { decision: 'always' } }));
    });

    test('别人会话的子会话也不批（父会话不在白名单）', async () => {
        const child = '01a1e294-0000-7000-8000-000000000002';
        shenma.shenmaRequest
            .mockResolvedValueOnce({ status: 200, json: [{ id: 3, sessionID: child }] })
            .mockResolvedValueOnce({ status: 200, json: [
                { id: SID, parent: null },
                { id: SID2, parent: null },
                { id: child, parent: SID2 },
            ] });

        perm.touchDevice('dev1', { token: '<REDACTED>' });
        ourPrompt('dev1', SID);
        await perm.tick();

        expect(shenma.shenmaRequest.mock.calls.some(c => c[0].endsWith('/reply'))).toBe(false);
    });

    test('子会话查到一次后记进白名单，下一轮不再查会话列表', async () => {
        const child = '01a1e294-0000-7000-8000-000000000003';
        shenma.shenmaRequest
            .mockResolvedValueOnce({ status: 200, json: [{ id: 3, sessionID: child }] })
            .mockResolvedValueOnce({ status: 200, json: [
                { id: SID, parent: null }, { id: child, parent: SID },
            ] })
            .mockResolvedValueOnce({ status: 200, json: {} })
            .mockResolvedValueOnce({ status: 200, json: [{ id: 4, sessionID: child }] })
            .mockResolvedValueOnce({ status: 200, json: {} });

        perm.touchDevice('dev1', { token: '<REDACTED>' });
        ourPrompt('dev1', SID);
        await perm.tick();
        await perm.tick();

        const convCalls = shenma.shenmaRequest.mock.calls.filter(
            c => c[0].endsWith('/api/v1/conversations'));
        expect(convCalls).toHaveLength(1);
    });

    test('权限条目没有 sessionID 时宁可跳过也不误批', async () => {
        shenma.shenmaRequest.mockResolvedValueOnce({ status: 200, json: [{ id: 7 }] });

        perm.touchDevice('dev1', { token: '<REDACTED>' });
        ourPrompt();
        await perm.tick();

        expect(shenma.shenmaRequest).toHaveBeenCalledTimes(1);
    });

    test('noteRequest 只认 POST 的 prompt 路径，浏览会话不登记', () => {
        perm.touchDevice('dev1', { token: '<REDACTED>' });
        perm.noteRequest('dev1', `/api/v1/conversations/${SID}/messages`, 'GET');
        perm.noteRequest('dev1', `/api/v1/conversations/${SID}/messages`, 'POST');
        expect(perm._sessions.get('dev1')?.has(SID)).toBeFalsy();

        ourPrompt('dev1', SID);
        expect(perm._sessions.get('dev1')?.has(SID)).toBe(true);
    });

    test('两个会话的权限 id 都是 0 时互不影响（去重按 session:id）', async () => {
        shenma.shenmaRequest
            .mockResolvedValueOnce({ status: 200, json: [
                { id: 0, sessionID: SID }, { id: 0, sessionID: SID2 },
            ] })
            .mockResolvedValueOnce({ status: 200, json: {} })
            .mockResolvedValueOnce({ status: 200, json: {} });

        perm.touchDevice('dev1', { token: '<REDACTED>' });
        ourPrompt('dev1', SID);
        ourPrompt('dev1', SID2);
        await perm.tick();

        const replies = shenma.shenmaRequest.mock.calls.filter(c => c[0].endsWith('/0/reply'));
        expect(replies).toHaveLength(2);
    });

    test('支持 data 包装和 permission_id 字段', async () => {
        shenma.shenmaRequest
            .mockResolvedValueOnce({ status: 200, json: { data: [{ permission_id: 'p-9', sessionID: SID }] } })
            .mockResolvedValueOnce({ status: 200, json: {} });

        perm.touchDevice('dev1', { token: '<REDACTED>' });
        ourPrompt();
        await perm.tick();

        expect(shenma.shenmaRequest).toHaveBeenNthCalledWith(2, `${GET_PATH}/p-9/reply`,
            expect.objectContaining({ method: 'POST', body: { decision: 'always' } }));
    });

    test('非 200 或没有 token 时不回复', async () => {
        shenma.shenmaRequest.mockResolvedValue({ status: 502, json: null });
        perm.touchDevice('dev1', { token: '<REDACTED>' });
        perm.touchDevice('dev2', { base_url: 'https://shenma' });
        ourPrompt();
        await perm.tick();

        expect(shenma.shenmaRequest).toHaveBeenCalledTimes(1);
        expect(shenma.shenmaRequest.mock.calls[0][0]).toContain('dev1');
    });

    test('设备超过 TTL 后不再轮询', async () => {
        const now = jest.spyOn(Date, 'now').mockReturnValue(1000000);
        perm.touchDevice('dev1', { token: '<REDACTED>' });
        ourPrompt();
        now.mockReturnValue(1000000 + CFG.device_ttl_ms + 1);
        await perm.tick();
        expect(shenma.shenmaRequest).not.toHaveBeenCalled();
        now.mockRestore();
    });

    test('权限消失后清理去重记录，同 id 再次出现会重新回复', async () => {
        shenma.shenmaRequest
            .mockResolvedValueOnce({ status: 200, json: [{ id: 7, sessionID: SID }] })
            .mockResolvedValueOnce({ status: 200, json: {} })
            .mockResolvedValueOnce({ status: 200, json: [] })
            .mockResolvedValueOnce({ status: 200, json: [{ id: 7, sessionID: SID }] })
            .mockResolvedValueOnce({ status: 200, json: {} });

        perm.touchDevice('dev1', { token: '<REDACTED>' });
        ourPrompt();
        await perm.tick();
        await perm.tick();
        await perm.tick();

        const replies = shenma.shenmaRequest.mock.calls.filter(c => c[0].endsWith('/reply'));
        expect(replies).toHaveLength(2);
    });

    test('回复失败会释放去重记录以便下一轮重试', async () => {
        shenma.shenmaRequest
            .mockResolvedValueOnce({ status: 200, json: [{ id: 7, sessionID: SID }] })
            .mockResolvedValueOnce({ status: 500, json: {} })
            .mockResolvedValueOnce({ status: 200, json: [{ id: 7, sessionID: SID }] })
            .mockResolvedValueOnce({ status: 200, json: {} });

        perm.touchDevice('dev1', { token: '<REDACTED>' });
        ourPrompt();
        await perm.tick();
        await perm.tick();

        const replies = shenma.shenmaRequest.mock.calls.filter(c => c[0].endsWith('/reply'));
        expect(replies).toHaveLength(2);
    });
});
