'use strict';

/**
 * 经验共享 · 阶段 6：下发前同步技能版本。
 *
 * 同步单元 = hub 上的技能条目版本（slug@version），不是 git commit：
 * worker 执行机侧用 `cs-cloud skillhub install` 落盘，平台只比对版本指纹。
 *
 * 关键语义（用户确认 A）：
 *  - 版本一致 → 直接派发，零开销；
 *  - 不一致 → 派 experience_sync 动作 + 等回执，通过才放行；
 *  - 回执失败/超时 → **拒绝派发 SYNC_FAILED**，不带旧知识去跑。
 */

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

jest.mock('../../config', () => ({
    getApiPort: () => 8099,
    setDebugMode: jest.fn(),
    getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'r', password: '', database: 't' }),
    loadRolesConfig: () => ({ roles: { experience_library_editor: ['editor-1'] } }),
    loadShenmaConfig: () => ({ sync_skills: ['env-ops'] }),
}));

jest.mock('../../Service/dfx_platform/skillhub_client', () => ({
    latestVersions: jest.fn(),
    listItems: jest.fn(),
}));

// 同步由平台在进程内完成（调 skill_sync），不再等外部 worker 回执；
// 凭据走 workspace_agent.getSshCredential。两个都隔离掉，只验状态机。
jest.mock('../../Service/dfx_platform/workspace_agent', () => ({
    getSshCredential: jest.fn(),
}));

jest.mock('../../Service/dfx_platform/skill_sync', () => ({
    syncSkills: jest.fn(),
}));

const crypto = require('crypto');
const hub = require('../../Service/dfx_platform/skillhub_client');
const wsAgent = require('../../Service/dfx_platform/workspace_agent');
const skillSync = require('../../Service/dfx_platform/skill_sync');
const sync = require('../../Service/dfx_platform/experience_sync');

/** hub 上最新的技能版本（每个用例可覆盖）。 */
function hubVersions(versions) {
    hub.latestVersions.mockResolvedValue(versions);
}

/**
 * 版本指纹：与 experience_sync.fingerprint 同构（slug@version 排序拼接后取
 * sha256 前 40 位十六进制），测试里独立算一遍做对照。
 */
function fp(versions) {
    const raw = Object.keys(versions).sort().map(s => `${s}@${versions[s]}`).join(',');
    return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 40);
}

/**
 * 内存态 DB：够覆盖 sync 的状态机。
 *
 * `state.onAction` 在 experience_sync 动作写入时回调，用来模拟 worker 提交回执——
 * 内部调用是模块内函数绑定，测试直接改 `sync.dispatchSyncAction` 是无效的，
 * 必须从 DB 这一层驱动。
 */
function makePool(state) {
    return {
        query: jest.fn(async (sql, params) => {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (/FROM ops_skill_target WHERE target_id = \?/.test(s)) {
                const t = state.targets[params[0]];
                return [t ? [t] : [], []];
            }
            if (/INSERT INTO ops_experience_sync_request/.test(s)) {
                const id = state.nextId++;
                state.requests.push({ id, request_key: params[0], target_id: params[1],
                                      target_sha: params[2], status: 'pending', attempts: 0 });
                return [{ insertId: id }];
            }
            if (/FROM ops_experience_sync_request WHERE request_key = \?/.test(s)) {
                const r = state.requests.find(x => x.request_key === params[0]);
                return [r ? [r] : [], []];
            }
            if (/FROM ops_experience_sync_request WHERE id = \?/.test(s)) {
                const r = state.requests.find(x => x.id === Number(params[0]));
                return [r ? [r] : [], []];
            }
            if (/UPDATE ops_experience_sync_request SET status = 'timeout'/.test(s)) {
                const r = state.requests.find(x => x.id === Number(params[0]));
                if (r && r.status === 'pending') {
                    r.status = 'timeout'; r.phase = 'await_receipt';
                    r.error_detail = '等待回执超时';
                }
                return [{ affectedRows: 1 }];
            }
            if (/UPDATE ops_experience_sync_request SET status = \?/.test(s)) {
                const r = state.requests.find(x => x.id === Number(params[3]));
                if (r) {
                    r.status = params[0]; r.phase = params[1];
                    r.error_detail = params[2]; r.attempts += 1;
                }
                return [{ affectedRows: 1 }];
            }
            if (/UPDATE ops_skill_target SET knowledge_revision/.test(s)) {
                const t = state.targets[params[1]];
                if (t) { t.knowledge_revision = params[0]; t.knowledge_synced_at = new Date(); }
                return [{ affectedRows: 1 }];
            }
            if (/INSERT INTO ops_ai_action/.test(s)) {
                const action = { id: params[0], type: 'experience_sync',
                                 business_key: params[4], input_json: params[2] };
                // 模拟 uk_action_business_key：同业务键重复插入 → ER_DUP_ENTRY
                if (state.actions.some(a => a.business_key === action.business_key)) {
                    const err = new Error('Duplicate entry');
                    err.code = 'ER_DUP_ENTRY';
                    throw err;
                }
                state.actions.push(action);
                // 必须 await：回执要在派发返回前落定，否则轮询先看到 pending
                if (state.onAction) await state.onAction(action);
                return [{ insertId: 1 }];
            }
            if (/FROM ops_ai_action WHERE business_key = \?/.test(s)) {
                const a = state.actions.find(x => x.business_key === params[0]);
                return [a ? [{ id: a.id }] : [], []];
            }
            if (/FROM ops_workspace_agent_runtime WHERE id = \?/.test(s)) {
                return [state.runtimes && state.runtimes[params[0]] ? [{ id: params[0] }] : [], []];
            }
            if (/INSERT INTO ops_skill_target/.test(s)) {
                state.targets[params[0]] = state.targets[params[0]] || {
                    target_id: String(params[0]), knowledge_revision: null, knowledge_synced_at: null,
                };
                return [{ affectedRows: 1 }];
            }
            return [[], []];
        }),
    };
}

function emptyState() {
    return { targets: {}, requests: [], actions: [], runtimes: {}, nextId: 1 };
}

const LATEST = { 'env-ops': '8.0.0+3ae3579' };

describe('下发前同步（技能版本）', () => {
    let state, pool;

    beforeEach(() => {
        state = emptyState();
        // 同步前要先能查到执行机运行时（runSyncInProcess 按 id 查 runtimes），
        // 查不到会直接走 TARGET_NOT_FOUND，走不到真正要验的分支
        state.runtimes['tgt-1'] = true;
        pool = makePool(state);
        hub.latestVersions.mockReset();
        hubVersions(LATEST);
        wsAgent.getSshCredential.mockReset();
        wsAgent.getSshCredential.mockResolvedValue({ cloud_ip: '10.0.0.1', password: 'pw' });
        skillSync.syncSkills.mockReset();
        skillSync.syncSkills.mockResolvedValue({ ok: true });
        sync.init(pool, { info() {}, error() {}, warn() {} });
    });

    test('从未同步过 → 需要同步（NEVER_SYNCED）', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1', knowledge_revision: null,
                                   knowledge_synced_at: null };
        const a = await sync.assess('tgt-1');
        expect(a.needsSync).toBe(true);
        expect(a.reason).toBe('NEVER_SYNCED');
        expect(a.wanted).toEqual(LATEST);
        expect(a.targetRevision).toBeNull();
    });

    test('版本落后 → BEHIND', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1',
                                   knowledge_revision: 'env-ops@7.9.0+0000000' };
        const a = await sync.assess('tgt-1');
        expect(a.needsSync).toBe(true);
        expect(a.reason).toBe('BEHIND');
        expect(a.targetRevision).toBe('env-ops@7.9.0+0000000');
    });

    test('版本一致 → UP_TO_DATE，不派发动作', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1', knowledge_revision: fp(LATEST) };
        const gate = await sync.gateBeforeDispatch('tgt-1');
        expect(gate.allowed).toBe(true);
        expect(gate.sync.skipped).toBe(true);
        expect(gate.sync.reason).toBe('UP_TO_DATE');
        expect(state.actions.length).toBe(0);
    });

    test('比对时把 token / workspace 传给 hub 查询', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1', knowledge_revision: null };
        await sync.assess('tgt-1', { token: 'tk', workspaceId: 'ws-1' });
        expect(hub.latestVersions).toHaveBeenCalledWith(['env-ops'],
            expect.objectContaining({ token: 'tk', workspaceId: 'ws-1' }));
    });

    test('未登记 target → 不阻断（不归本机制管）', async () => {
        const gate = await sync.gateBeforeDispatch('unknown');
        expect(gate.allowed).toBe(true);
        expect(gate.sync.reason).toBe('TARGET_UNKNOWN');
    });

    test('首次派发：target 未登记但运行时存在 → 自动补登记并走同步', async () => {
        state.runtimes['rt-1'] = true;
        const gate = await sync.gateBeforeDispatch('rt-1');
        expect(gate.allowed).toBe(true);
        expect(state.targets['rt-1']).toBeTruthy();
        expect(state.targets['rt-1'].knowledge_revision).toBe(fp(LATEST));
    });

    test('同步成功 → 放行 + target 版本基线被更新', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1', knowledge_revision: null };
        // 平台自己做同步：skill_sync 返回成功即视为已同步到期望版本
        skillSync.syncSkills.mockResolvedValue({ ok: true });
        const gate = await sync.gateBeforeDispatch('tgt-1');
        expect(gate.allowed).toBe(true);
        expect(gate.sync.ok).toBe(true);
        expect(skillSync.syncSkills).toHaveBeenCalledWith(expect.objectContaining({
            cloudIp: '10.0.0.1', password: 'pw', force: false,
            items: [{ slug: 'env-ops' }], expected: LATEST,
        }));
        expect(state.targets['tgt-1'].knowledge_revision).toBe(fp(LATEST));
    });

    test('同步失败 → 拒绝派发 SYNC_FAILED，带失败阶段', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1', knowledge_revision: null };
        skillSync.syncSkills.mockResolvedValue({ ok: false, reason: 'RATE_LIMITED' });
        const gate = await sync.gateBeforeDispatch('tgt-1');
        expect(gate.allowed).toBe(false);
        expect(gate.code).toBe('SYNC_FAILED');
        expect(gate.detail.reason).toBe('failed');
        expect(gate.detail.phase).toBe('SYNC_FAILED');
        expect(gate.detail.error).toBe('RATE_LIMITED');
        // 失败不得把 target 标成已同步
        expect(state.targets['tgt-1'].knowledge_revision).toBeNull();
        expect(state.requests[0].status).toBe('failed');
    });

    test('拿不到执行机凭据 → 拒绝派发，状态记失败', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1', knowledge_revision: null };
        // 同步在进程内做，缺密码就没有可用的执行机入口，必须 fail fast
        wsAgent.getSshCredential.mockResolvedValue({ cloud_ip: '10.0.0.1' });
        const gate = await sync.gateBeforeDispatch('tgt-1', { timeoutMs: 80 });
        expect(gate.allowed).toBe(false);
        expect(gate.code).toBe('SYNC_FAILED');
        expect(gate.detail.reason).toBe('failed');
        expect(gate.detail.phase).toBe('NO_CREDENTIAL');
        expect(state.requests[0].status).toBe('failed');
        // 没同步成功就不许标基线
        expect(state.targets['tgt-1'].knowledge_revision).toBeNull();
    });

    test('幂等：同一 target+版本指纹已成功 → 复用，不再下发动作', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1', knowledge_revision: null };
        state.requests.push({ id: 99, request_key: `tgt-1:${fp(LATEST)}`,
                              target_id: 'tgt-1', target_sha: fp(LATEST),
                              status: 'succeeded', attempts: 1 });
        const res = await sync.syncTarget('tgt-1', LATEST);
        expect(res.ok).toBe(true);
        expect(res.reused).toBe(true);
        expect(state.actions.length).toBe(0);
    });

    test('动作带幂等 business_key（同 target+版本只一条动作）', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1', knowledge_revision: null };
        const id1 = await sync.dispatchSyncAction('tgt-1', LATEST, fp(LATEST), 1);
        const id2 = await sync.dispatchSyncAction('tgt-1', LATEST, fp(LATEST), 2);
        expect(id2).toBe(id1);
        expect(state.actions.length).toBe(1);
        expect(state.actions[0].business_key).toBe(`experience_sync:tgt-1:${fp(LATEST)}`);
    });

    test('动作 input 带技能列表、期望版本与版本指纹', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1', knowledge_revision: null };
        await sync.dispatchSyncAction('tgt-1', LATEST, fp(LATEST), 7);
        const input = JSON.parse(state.actions[0].input_json);
        expect(input.target_id).toBe('tgt-1');
        expect(input.skills).toEqual(['env-ops']);
        expect(input.expected_versions).toEqual(LATEST);
        expect(input.version_fingerprint).toBe(fp(LATEST));
        expect(input.sync_request_id).toBe(7);
    });

    test('knowledge-status 报告 in_sync 与两侧版本', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1', knowledge_revision: fp(LATEST),
                                   knowledge_synced_at: new Date() };
        const st = await sync.knowledgeStatus('tgt-1');
        expect(st.in_sync).toBe(true);
        expect(st.platform_revision).toBe(fp(LATEST));
        expect(st.target_revision).toBe(fp(LATEST));
        expect(st.installed_versions).toEqual(LATEST);

        state.targets['tgt-1'].knowledge_revision = 'env-ops@7.9.0+0000000';
        const st2 = await sync.knowledgeStatus('tgt-1');
        expect(st2.in_sync).toBe(false);
    });

    test('knowledge-status 不存在的 target → null', async () => {
        expect(await sync.knowledgeStatus('nope')).toBeNull();
    });

    test('hub 取不到版本 → 不阻断派发（降级放行）', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1', knowledge_revision: null };
        hub.latestVersions.mockRejectedValue(new Error('hub items 503'));
        const gate = await sync.gateBeforeDispatch('tgt-1');
        expect(gate.allowed).toBe(true);
        expect(gate.sync.reason).toBe('PLATFORM_HEAD_UNAVAILABLE');
    });

    test('hub 上没有目标技能 → 不阻断派发', async () => {
        state.targets['tgt-1'] = { target_id: 'tgt-1', knowledge_revision: null };
        hubVersions({});
        const gate = await sync.gateBeforeDispatch('tgt-1');
        expect(gate.allowed).toBe(true);
        expect(gate.sync.reason).toBe('PLATFORM_HEAD_UNAVAILABLE');
    });
});
