'use strict';

/**
 * 技能调试模式的 HTTP 层。
 *
 * 模块层测试（skill_debug.test.js）证明"命令拼得对"，这里证明**谁能触发它**：
 *   1. 未登录 → 401；
 *   2. 执行机没初始化 / 没凭据 → 412，且一次 SSH 都不发生；
 *   3. 传了不在技能组里的 slug → 400 —— 否则这个接口就成了
 *      "往执行机任意目录拉任意仓库"的通道；
 *   4. 正常路径确实把参数原样交给了模块层。
 *
 * 真实 SSH 一律 mock 掉：这些用例跑在开发机上，不能碰执行机。
 */

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

jest.mock('../../Service/dfx_platform/shenma', () => ({
    bootstrapRuntime: jest.fn().mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' }),
    getValidToken: jest.fn(),
}));

jest.mock('../../Service/dfx_platform/skillhub_client', () => ({
    latestVersions: jest.fn().mockResolvedValue({}),
    listItems: jest.fn().mockResolvedValue([]),
}));

jest.mock('../../Service/dfx_platform/agent_baseline', () => ({
    REQUIRED_AGENT: 'codex',
    readDefaultAgent: jest.fn().mockResolvedValue({
        ok: true, agent: 'codex', candidates: { codex: true, csc: true }, message: null,
    }),
    setDefaultAgent: jest.fn().mockResolvedValue({
        ok: true, changed: false, agent: 'codex', candidates: { codex: true }, message: 'ok',
    }),
    ensure: jest.fn().mockResolvedValue({
        ok: true, changed: false, agent: 'codex', candidates: { codex: true }, message: 'ok',
    }),
    restartAgent: jest.fn().mockResolvedValue({ ok: true, message: 'ok' }),
    upgrade: jest.fn().mockResolvedValue({ ok: true, upToDate: true, version: '1.2.87', message: 'ok' }),
}));

jest.mock('../../Service/dfx_platform/skill_sync', () => {
    const actual = jest.requireActual('../../Service/dfx_platform/skill_sync');
    return {
        ...actual,
        runRemote: jest.fn().mockResolvedValue({ code: 0, stdout: '{}', stderr: '' }),
        readInstalled: jest.fn().mockResolvedValue({ ok: true, dir: '/root/.codex', versions: {}, stale: [] }),
        syncSkills: jest.fn().mockResolvedValue({ ok: true, installed: [], skipped: [], changed: [] }),
        probeTools: jest.fn().mockResolvedValue({
            ok: true,
            codex: { installed: true, version: '0.153.4', path: '/usr/bin/codex' },
            cs_cloud: { installed: true, version: '1.2.87', path: '/root/.costrict/bin/cs-cloud' },
        }),
    };
});

// 模块层整体替身：HTTP 层只负责校验和转发，不该真去拼 shell
jest.mock('../../Service/dfx_platform/skill_debug', () => ({
    isValidBranch: () => true,
    readDebugState: jest.fn(),
    listBranchSkills: jest.fn(),
    installDebug: jest.fn(),
    restoreDebug: jest.fn(),
}));

jest.mock('../../config', () => ({
    validateAgentSkills: () => [],
    loadShenmaConfig: () => ({
        host: '10.0.0.1', ssh_port: 22, skill_sync_timeout_ms: 180000,
        workspace_name: 'dfx_env_ops', workspace_dir: '/config/data/ops',
        sync_skills: [], required_env_vars: [],
    }),
}));

const request = require('supertest');
const express = require('express');
const skillDebug = require('../../Service/dfx_platform/skill_debug');
const api = require('../../Service/dfx_platform/workspace_agent_api');
const wa = require('../../Service/dfx_platform/workspace_agent');

const ALICE = 'alice';
const SKILLS = ['env-ops', 'ops-report'];

/** 只够 wa.getById / getMyRuntime / getSshCredential 用的最小库 */
function makePool() {
    const templates = [{ id: 1, name: 'ws', work_path: '/p', skills_json: JSON.stringify(SKILLS), is_builtin: 0 }];
    const runtimes = [];
    const userConfig = {};
    let rid = 1;
    const norm = s => s.replace(/\s+/g, ' ').trim();

    return {
        templates, runtimes, userConfig,
        query: jest.fn(async (sql, params = []) => {
            const s = norm(sql);
            if (/FROM ops_workspace_agent WHERE/.test(s) || /FROM ops_workspace_agent\b/.test(s)) {
                if (/id = \?/.test(s)) return [templates.filter(t => Number(t.id) === Number(params[0]))];
                return [templates.slice()];
            }
            if (/FROM ops_workspace_agent_runtime/.test(s)) {
                if (/employee_id = \? AND workspace_agent_id = \?/.test(s)) {
                    return [runtimes.filter(r =>
                        r.employee_id === params[0] && Number(r.workspace_agent_id) === Number(params[1]))];
                }
                return [runtimes.slice()];
            }
            if (/FROM user_config/.test(s)) {
                const c = userConfig[params[0]];
                return [c ? [{ config_value: JSON.stringify(c) }] : []];
            }
            return [[]];
        }),
        /** 直接塞一条已就绪的运行时，跳过 initRuntime 的真实流程 */
        readyRuntime(employeeId, cloudIp) {
            runtimes.push({
                id: rid++, employee_id: employeeId, workspace_agent_id: 1,
                cloud_ip: cloudIp, daemon_id: 'd1', init_status: 'ok',
                workspace_path: '/config/data/ops/ws',
            });
        },
    };
}

const cookie = () => {
    const u = { username: ALICE, userid: ALICE, name: ALICE, user_name: 'Alice', group: '', desc: '', role: '' };
    return [`idtrust_user_test_sso=${encodeURIComponent(encodeURIComponent(JSON.stringify(u)))}`];
};

let pool, app;

beforeEach(() => {
    jest.clearAllMocks();
    pool = makePool();
    app = express();
    app.use(express.json());
    app.set('trust proxy', true);
    app.use(api.init(pool));
    skillDebug.readDebugState.mockResolvedValue({ ok: true, states: {} });
    skillDebug.listBranchSkills.mockResolvedValue({ ok: true, results: [] });
});

describe('鉴权与执行机就绪检查', () => {
    test('未登录 → 401，不碰执行机', async () => {
        const res = await request(app).get('/api/workspace-agents/1/skills/debug');
        expect(res.status).toBe(401);
        expect(skillDebug.readDebugState).not.toHaveBeenCalled();
    });

    test('执行机没初始化 → 412 WORKSPACE_NOT_READY', async () => {
        const res = await request(app)
            .post('/api/workspace-agents/1/skills/debug')
            .set('Cookie', cookie())
            .send({ slugs: ['env-ops'], branch: 'main' });
        expect(res.status).toBe(412);
        expect(res.body.error).toBe('WORKSPACE_NOT_READY');
        expect(skillDebug.installDebug).not.toHaveBeenCalled();
    });

    test('没有 SSH 凭据 → 412 NO_CREDENTIAL', async () => {
        pool.readyRuntime(ALICE, '10.1.1.1');
        const res = await request(app)
            .post('/api/workspace-agents/1/skills/debug')
            .set('Cookie', cookie())
            .send({ slugs: ['env-ops'], branch: 'main' });
        expect(res.status).toBe(412);
        expect(res.body.error).toBe('NO_CREDENTIAL');
        expect(skillDebug.installDebug).not.toHaveBeenCalled();
    });
});

describe('slug 白名单：只允许本工作区技能组里的技能', () => {
    beforeEach(() => {
        pool.readyRuntime(ALICE, '10.1.1.1');
        pool.userConfig[ALICE] = { csc_cloud_ip: '10.1.1.1', csc_cloud_password: 'pw' };
    });

    test('传了技能组外的 slug → 400，且不 SSH', async () => {
        const res = await request(app)
            .post('/api/workspace-agents/1/skills/debug')
            .set('Cookie', cookie())
            // 第三个是路径穿越式写法：正是白名单要挡的东西
            .send({ slugs: ['env-ops', '../../../etc/cron.d/x'], branch: 'main' });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('SKILL_NOT_IN_WORKSPACE');
        expect(res.body.message).toContain('../../../etc/cron.d/x');
        expect(skillDebug.installDebug).not.toHaveBeenCalled();
    });

    test('恢复接口同样受白名单约束', async () => {
        const res = await request(app)
            .post('/api/workspace-agents/1/skills/debug/restore')
            .set('Cookie', cookie())
            .send({ slugs: ['not-in-ws'] });
        expect(res.status).toBe(400);
        expect(skillDebug.restoreDebug).not.toHaveBeenCalled();
    });

    test('未传 slugs → 默认整个技能组（"全部恢复"语义）', async () => {
        skillDebug.restoreDebug.mockResolvedValue({ ok: true, removed: [], sync: null });
        const res = await request(app)
            .post('/api/workspace-agents/1/skills/debug/restore')
            .set('Cookie', cookie())
            .send({});
        expect(res.status).toBe(200);
        expect(skillDebug.restoreDebug).toHaveBeenCalledTimes(1);
        expect(skillDebug.restoreDebug.mock.calls[0][0]).toMatchObject({
            items: SKILLS.map(slug => ({ slug, type: 'skill', tags: [] })),
            cloudIp: '10.1.1.1', password: 'pw',
        });
    });
});

describe('正常路径', () => {
    beforeEach(() => {
        pool.readyRuntime(ALICE, '10.1.1.1');
        pool.userConfig[ALICE] = { csc_cloud_ip: '10.1.1.1', csc_cloud_password: 'pw' };
    });

    test('POST /skills/debug 把 slugs + branch 原样交给模块层', async () => {
        skillDebug.installDebug.mockResolvedValue({
            ok: true, branch: '79579/scc', dir: '/root/.codex/skills',
            installed: [{ slug: 'env-ops', commit: '3ae3579' }], failures: [],
        });
        const res = await request(app)
            .post('/api/workspace-agents/1/skills/debug')
            .set('Cookie', cookie())
            .send({ slugs: ['env-ops'], branch: '79579/scc' });

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.result.installed).toEqual([{ slug: 'env-ops', commit: '3ae3579' }]);
        // 路由新增了 hubProvider（技能包来源回退），其余入参仍按具体值精确校验
        expect(skillDebug.installDebug).toHaveBeenCalledWith(expect.objectContaining({
            cloudIp: '10.1.1.1', password: 'pw',
            items: [{ slug: 'env-ops', type: 'skill', tags: [] }],
            branch: '79579/scc', agent: undefined,
        }));
        const arg = skillDebug.installDebug.mock.calls[0][0];
        expect(typeof arg.hubProvider).toBe('function');
    });

    test('没填分支 → 400 NO_BRANCH，不 SSH', async () => {
        const res = await request(app)
            .post('/api/workspace-agents/1/skills/debug')
            .set('Cookie', cookie())
            .send({ slugs: ['env-ops'] });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('NO_BRANCH');
        expect(skillDebug.installDebug).not.toHaveBeenCalled();
    });

    test('逐技能失败 → 502，带上部分成功明细', async () => {
        skillDebug.installDebug.mockResolvedValue({
            ok: false, branch: 'main',
            installed: [{ slug: 'env-ops', commit: 'aaa1111' }],
            failures: [{ slug: 'ops-report', error: 'FETCH_FAILED', detail: 'fatal: branch not found' }],
        });
        const res = await request(app)
            .post('/api/workspace-agents/1/skills/debug')
            .set('Cookie', cookie())
            .send({ slugs: ['env-ops', 'ops-report'], branch: 'main' });
        expect(res.status).toBe(502);
        expect(res.body.result.installed).toHaveLength(1);
        expect(res.body.result.failures[0].slug).toBe('ops-report');
    });

    test('分支名非法 → 400（模块层判定，路由映射状态码）', async () => {
        skillDebug.installDebug.mockResolvedValue({ ok: false, error: 'INVALID_BRANCH' });
        const res = await request(app)
            .post('/api/workspace-agents/1/skills/debug')
            .set('Cookie', cookie())
            .send({ slugs: ['env-ops'], branch: 'a;id' });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('INVALID_BRANCH');
    });

    test('GET /skills/debug 同时返回调试状态和分支探测结果', async () => {
        skillDebug.readDebugState.mockResolvedValue({
            ok: true, states: { 'env-ops': { branch: '79579/scc', commit: '3ae3579' } },
        });
        skillDebug.listBranchSkills.mockResolvedValue({
            ok: true,
            results: [{ slug: 'env-ops', exists: true, commit: '3ae3579' },
                { slug: 'ops-report', exists: false, commit: null }],
        });

        const res = await request(app)
            .get('/api/workspace-agents/1/skills/debug?branch=79579/scc')
            .set('Cookie', cookie());

        expect(res.status).toBe(200);
        expect(res.body.state['env-ops']).toMatchObject({ commit: '3ae3579' });
        expect(res.body.results).toHaveLength(2);
        expect(res.body.candidates).toEqual(SKILLS);
        expect(res.body.branch_ok).toBe(true);
        // readDebugState 查的是**全部**技能（要能发现没勾选但也在调试的技能）
        expect(skillDebug.readDebugState).toHaveBeenCalledWith('10.1.1.1', 'pw',
            SKILLS.map(slug => ({ slug, type: 'skill', tags: [] })), undefined);
    });

    test('GET 不带 branch → 不白跑一遍 ls-remote', async () => {
        const res = await request(app)
            .get('/api/workspace-agents/1/skills/debug')
            .set('Cookie', cookie());
        expect(res.status).toBe(200);
        expect(skillDebug.listBranchSkills).not.toHaveBeenCalled();
    });

    test('恢复失败 → 502，提示条目已被删除（此时目录是空的）', async () => {
        skillDebug.restoreDebug.mockResolvedValue({
            ok: false, removed: ['env-ops'], sync: { ok: false, error: 'RATE_LIMITED' },
        });
        const res = await request(app)
            .post('/api/workspace-agents/1/skills/debug/restore')
            .set('Cookie', cookie())
            .send({ slugs: ['env-ops'] });
        expect(res.status).toBe(502);
        expect(res.body.error).toBe('RATE_LIMITED');
        expect(res.body.message).toMatch(/重新安装正式版失败/);
    });
});
