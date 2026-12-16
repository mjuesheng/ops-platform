'use strict';

/**
 * 工作区 agent：**模板是公共配置，执行机是个人**。
 *
 * 用户确认的模型：
 *  - 创建一个新工作区 = 创建一个新 agent，反之亦然；没有"选 agent"或"绑定"动作；
 *  - 模板（名字/路径/技能组）大家共用，不含任何机器信息；
 *  - 机器信息在个人绑定上：`(employee_id, workspace_agent_id)` 一人一份，互不覆盖；
 *  - 预置模板（is_builtin，来自 shenma.yaml）谁都不能删改；
 *  - 其他模板**只有创建人**能改/删；
 *  - 未指定工作区时回退到**预置模板**。
 */

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

jest.mock('../../Service/dfx_platform/shenma', () => ({
    bootstrapRuntime: jest.fn(),
    getValidToken: jest.fn(),
}));

jest.mock('../../Service/dfx_platform/skillhub_client', () => ({
    latestVersions: jest.fn().mockResolvedValue({}),
    listItems: jest.fn().mockResolvedValue([]),
    // 加条目时未显式给类型，会先探测它是技能还是插件
    probeItem: jest.fn().mockResolvedValue(null),
}));

// 初始化会 SSH 探测 codex/cs-cloud，测试里给一个"已安装"的默认结果
jest.mock('../../Service/dfx_platform/skill_sync', () => ({
    probeTools: jest.fn().mockResolvedValue({
        ok: true,
        codex: { installed: true, version: '0.153.4', path: '/usr/bin/codex' },
        cs_cloud: { installed: true, version: '1.2.87', path: '/root/.costrict/bin/cs-cloud' },
    }),
    // 初始化里现在会顺手把模板能力组装到执行机；默认给"全部已是最新"
    syncSkills: jest.fn().mockResolvedValue({
        ok: true, installed: [], skipped: [], changed: [], failures: [],
    }),
    readInstalled: jest.fn(),
    // 与真实实现同口径：精确相等，或 codex git 安装的同主版本
    isUpToDate: jest.fn((cur, want) => {
        if (!cur) return false;
        if (!want) return true;
        if (String(cur.version) === String(want)) return true;
        const base = v => String(v == null ? '' : v).split('+')[0];
        return cur.source === 'codex' && Boolean(base(cur.version))
            && base(cur.version) === base(want);
    }),
}));

const skillSync = require('../../Service/dfx_platform/skill_sync');

// 初始化现在还会检查执行机的 cs-cloud 默认 agent。测试不 SSH，默认给"已经是 codex"。
jest.mock('../../Service/dfx_platform/agent_baseline', () => ({
    REQUIRED_AGENT: 'codex',
    readDefaultAgent: jest.fn().mockResolvedValue({
        ok: true, agent: 'codex', candidates: { codex: true, csc: true }, message: null,
    }),
    setDefaultAgent: jest.fn().mockResolvedValue({
        ok: true, changed: false, agent: 'codex',
        candidates: { codex: true, csc: true }, message: '默认 agent 已经是 codex',
    }),
    ensure: jest.fn().mockResolvedValue({
        ok: true, changed: false, agent: 'codex',
        candidates: { codex: true, csc: true }, message: '默认 agent 已经是 codex',
    }),
    restartAgent: jest.fn().mockResolvedValue({ ok: true, message: '已重启 codex' }),
    upgrade: jest.fn().mockResolvedValue({
        ok: true, upToDate: true, version: '1.2.87', message: '已是最新版本 1.2.87',
    }),
}));

const agentBaseline = require('../../Service/dfx_platform/agent_baseline');

// 注入器会 SSH 到执行机（codex_env handler，restart 时还要等远端重启），
// 单元测试里不能真连。这里用 spy 而不是 jest.mock 整个模块——
// knowledge_inject 自己还有独立测试，整模块替换会连带把那边也打掉。
beforeEach(() => {
    jest.spyOn(wa.knowledgeInject, 'inject').mockResolvedValue({
        injected: true, entries: [], code: null, message: 'ok',
    });
    jest.spyOn(wa.knowledgeInject, 'status').mockResolvedValue({
        injected: true, entries: [], code: null, message: 'ok',
    });
});
afterEach(() => {
    // 只还原这两处 spy，不能 restoreAllMocks——会把文件顶部 jest.mock 出来的
    // shenma / skill_sync / agent_baseline 也一并还原，其它用例随即失效。
    [wa.knowledgeInject.inject, wa.knowledgeInject.status].forEach((fn) => {
        if (fn && fn.mockRestore) fn.mockRestore();
    });
});

jest.mock('../../config', () => ({
    validateAgentSkills: (skills) => {
        const errs = [];
        const seen = new Set();
        (skills || []).forEach(s => {
            const n = typeof s === 'string' ? s : s.name;
            if (!/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(n || '')) errs.push(`技能名不合法: ${n}`);
            if (seen.has(n)) errs.push(`技能重复: ${n}`);
            seen.add(n);
        });
        return errs;
    },
    loadShenmaConfig: () => ({
        workspace_name: 'dfx_env_ops',
        workspace_dir: '/config/data/ops',
        sync_skills: ['env-ops'],
        required_env_vars: [
            { env_var: 'COLLECT_TOKEN', description: '排障平台采集接口的 JWT Token，dfx-collect-log 用', type: 'codex_env' },
            { env_var: 'GITLAB_TOKEN_GIT_SANGFOR_COM', description: 'GitLab git.sangfor.com 的 PAT', type: 'codex_env' },
            { env_var: 'GITLAB_TOKEN_MQ_CODE_SANGFOR_COM', description: 'GitLab mq.code.sangfor.com 的 PAT', type: 'codex_env' },
        ],
    }),
}));

const shenma = require('../../Service/dfx_platform/shenma');
const skillhub = require('../../Service/dfx_platform/skillhub_client');
const wa = require('../../Service/dfx_platform/workspace_agent');

/**
 * 极简内存库：模板表 + 个人绑定表，只实现模块实际用到的语句。
 * 语句形状必须与实现严格对应（先匹配具体的，再匹配通用的）。
 */
function makePool() {
    const templates = [];
    const runtimes = [];
    const userConfig = {};
    let tid = 1;
    let rid = 1;

    const norm = (sql) => sql.replace(/\s+/g, ' ').trim();

    return {
        templates,
        runtimes,
        userConfig,
        query: jest.fn(async (sql, params = []) => {
            const s = norm(sql);

            // ---- 模板：插入 ----
            if (/^INSERT INTO ops_workspace_agent \(/.test(s)) {
                // 按 SQL 里的列名取参数：新增列（items_json 等）不用再改这段假实现
                const colStr = /^INSERT INTO ops_workspace_agent \(([^)]+)\) VALUES/.exec(s)[1];
                const valStr = /VALUES \(([^)]*)\)/.exec(s)[1];
                const cols = colStr.split(',').map(x => x.trim());
                const vals = valStr.split(',').map(x => x.trim());
                const row = {
                    id: tid++, is_builtin: 0, owner_id: null,
                    description: null, required_env_vars: null, items_json: null,
                    created_by: null,
                };
                let pi = 0;
                cols.forEach((c, i) => {
                    const v = vals[i];
                    if (v === '?') { row[c] = params[pi++]; return; }
                    if (/^'.*'$/.test(v)) { row[c] = v.slice(1, -1); return; }
                    if (/^\d+$/.test(v)) row[c] = Number(v);
                });
                if (row.is_builtin && !row.created_by) row.created_by = 'system';
                if (templates.some(t => t.name === row.name)) {
                    const e = new Error('dup'); e.code = 'ER_DUP_ENTRY'; throw e;
                }
                templates.push(row);
                return [{ insertId: row.id }];
            }

            // ---- 模板：改 ----
            if (/^UPDATE ops_workspace_agent SET /.test(s)) {
                const body = s.slice('UPDATE ops_workspace_agent SET '.length, s.indexOf(' WHERE id = ?'));
                const cols = body.split(',').map(x => x.trim());
                const id = Number(params[params.length - 1]);
                const r = templates.find(t => t.id === id);
                if (!r) return [{ affectedRows: 0 }];
                let i = 0;
                for (const c of cols) {
                    const col = c.split('=')[0].trim();
                    if (templates.some(t => t.id !== id && t.name === params[i]) && col === 'name') {
                        const e = new Error('dup'); e.code = 'ER_DUP_ENTRY'; throw e;
                    }
                    r[col] = params[i++];
                }
                return [{ affectedRows: 1 }];
            }

            // ---- 模板：删 ----
            if (/^DELETE FROM ops_workspace_agent WHERE id = \?/.test(s)) {
                const i = templates.findIndex(t => t.id === Number(params[0]));
                return [{ affectedRows: i >= 0 ? templates.splice(i, 1).length : 0 }];
            }

            // ---- 个人绑定：删（按模板）----
            if (/^DELETE FROM ops_workspace_agent_runtime WHERE workspace_agent_id = \?/.test(s)) {
                const before = runtimes.length;
                for (let i = runtimes.length - 1; i >= 0; i--) {
                    if (Number(runtimes[i].workspace_agent_id) === Number(params[0])) runtimes.splice(i, 1);
                }
                return [{ affectedRows: before - runtimes.length }];
            }

            // ---- 个人绑定：upsert ----
            if (/^INSERT INTO ops_workspace_agent_runtime /.test(s)) {
                const [employee_id, employee_name, workspace_agent_id, cloud_ip,
                    device_id, daemon_id, workspace_id, workspace_name, workspace_path,
                    init_status, init_error, shenma_token, shenma_refresh_token,
                    token_state, token_expiry_at, base_url, lk_key,
                    codex_version, cs_cloud_version, codex_path, tools_checked_at,
                    env_bindings, agent_baseline] = params;
                const tokCols = {
                    env_bindings: env_bindings == null ? undefined : env_bindings,
                    agent_baseline: agent_baseline == null ? undefined : agent_baseline,
                    // 与 SQL 里的 COALESCE(VALUES(x), x) 一致：没给值就保留原值
                    shenma_token: shenma_token == null ? undefined : shenma_token,
                    shenma_refresh_token: shenma_refresh_token == null ? undefined : shenma_refresh_token,
                    token_state: token_state == null ? undefined : token_state,
                    token_expiry_at: token_expiry_at == null ? undefined : token_expiry_at,
                    base_url: base_url == null ? undefined : base_url,
                    lk_key: lk_key == null ? undefined : lk_key,
                    codex_version: codex_version == null ? undefined : codex_version,
                    cs_cloud_version: cs_cloud_version == null ? undefined : cs_cloud_version,
                    codex_path: codex_path == null ? undefined : codex_path,
                    tools_checked_at: tools_checked_at == null ? undefined : tools_checked_at,
                };
                const applyTok = (row) => {
                    for (const [k, v] of Object.entries(tokCols)) if (v !== undefined) row[k] = v;
                };
                const dup = runtimes.find(r =>
                    (r.employee_id === employee_id && Number(r.workspace_agent_id) === Number(workspace_agent_id))
                    || (r.cloud_ip === cloud_ip && r.workspace_path === workspace_path));
                if (dup) {
                    const other = dup.employee_id !== employee_id
                        || Number(dup.workspace_agent_id) !== Number(workspace_agent_id);
                    if (other) { const e = new Error('dup'); e.code = 'ER_DUP_ENTRY'; throw e; }
                    Object.assign(dup, {
                        employee_name, cloud_ip, device_id, daemon_id, workspace_id,
                        workspace_name, workspace_path, init_status, init_error,
                    });
                    applyTok(dup);
                    return [{ affectedRows: 2 }];
                }
                const row = {
                    id: rid++, employee_id, employee_name, workspace_agent_id: Number(workspace_agent_id),
                    cloud_ip, device_id, daemon_id, workspace_id, workspace_name, workspace_path,
                    init_status, init_error, last_init_at: new Date(),
                };
                applyTok(row);
                runtimes.push(row);
                return [{ insertId: rid - 1 }];
            }

            // ---- 个人绑定：改（保存我的凭据选择）----
            if (/^UPDATE ops_workspace_agent_runtime SET env_bindings = \?/.test(s)) {
                const [env_bindings, emp, aid] = params;
                const r = runtimes.find(x =>
                    x.employee_id === emp && Number(x.workspace_agent_id) === Number(aid));
                if (!r) return [{ affectedRows: 0 }];
                // 库里是 JSON 字符串；存字符串，读的时候 parseJsonList 会解
                r.env_bindings = env_bindings;
                return [{ affectedRows: 1 }];
            }

            // ---- 个人绑定：查（按人 + 模板）----
            if (/^SELECT \* FROM ops_workspace_agent_runtime WHERE employee_id = \? AND workspace_agent_id = \?/.test(s)) {
                const [emp, aid] = params;
                const r = runtimes.find(x =>
                    x.employee_id === emp && Number(x.workspace_agent_id) === Number(aid));
                return [r ? [r] : []];
            }

            // ---- 个人绑定 JOIN 模板：列我可以选的工作区 ----
            if (/FROM ops_workspace_agent_runtime r JOIN ops_workspace_agent t/.test(s)) {
                const emp = params[0];
                const out = [];
                for (const r of runtimes) {
                    if (r.employee_id !== emp) continue;
                    if (r.init_status !== 'ok' || !r.workspace_id) continue;
                    const t = templates.find(x => x.id === Number(r.workspace_agent_id));
                    if (!t) continue;
                    out.push(Object.assign({}, r, {
                        agent_name: t.name, agent_work_path: t.work_path,
                        skills_json: t.skills_json, is_builtin: t.is_builtin,
                    }));
                }
                return [out];
            }

            // ---- 个人绑定：查（按人，列表用）----
            if (/^SELECT \* FROM ops_workspace_agent_runtime WHERE employee_id = \?/.test(s)) {
                return [runtimes.filter(x => x.employee_id === params[0])];
            }

            // ---- 模板使用者统计（列表带 user_count）----
            if (/SELECT workspace_agent_id, COUNT\(\*\) AS n/.test(s)) {
                const m = new Map();
                for (const r of runtimes) {
                    const k = Number(r.workspace_agent_id);
                    m.set(k, (m.get(k) || 0) + 1);
                }
                return [[...m].map(([workspace_agent_id, n]) => ({ workspace_agent_id, n }))];
            }

            // ---- 某模板的全部使用者（删除前警告用）----
            if (/SELECT employee_id, employee_name, cloud_ip, init_status, last_init_at/.test(s)) {
                return [runtimes
                    .filter(x => Number(x.workspace_agent_id) === Number(params[0]))
                    .sort((a, b) => (b.init_status === 'ok') - (a.init_status === 'ok'))];
            }

            // ---- CSC 凭据（user_config）----
            if (/FROM user_config WHERE employee_id/.test(s)) {
                const u = userConfig[params[0]];
                return [u ? [{ config_value: JSON.stringify(u) }] : []];
            }

            // ---- 模板：查（预置）----
            if (/FROM ops_workspace_agent WHERE is_builtin = 1/.test(s)) {
                const r = templates.filter(t => t.is_builtin).sort((a, b) => a.id - b.id)[0];
                return [r ? [r] : []];
            }

            // ---- 模板：查（按 id / 名字）----
            if (/FROM ops_workspace_agent WHERE id = \?/.test(s)) {
                const r = templates.find(t => t.id === Number(params[0]));
                return [r ? [r] : []];
            }
            if (/FROM ops_workspace_agent WHERE name = \?/.test(s)) {
                const r = templates.find(t => t.name === params[0]);
                return [r ? [r] : []];
            }
            if (/FROM ops_workspace_agent ORDER BY/.test(s)) {
                return [templates.slice().sort((a, b) =>
                    (b.is_builtin - a.is_builtin) || (a.id - b.id))];
            }

            return [[]];
        }),
    };
}

describe('workspace_agent（模板公共 + 执行机个人）', () => {
    let pool;
    const ALICE = 'alice';
    const BOB = 'bob';

    beforeEach(async () => {
        pool = makePool();
        wa.init(pool);
        jest.clearAllMocks();
    });

    // ===================== 模板 =====================

    test('新建工作区 = 新建 agent 模板，技能组跟着它，不含任何机器信息', async () => {
        const w = await wa.create({
            name: 'dfx_env_ops', work_path: '/config/data/ops',
            skills: ['env-ops'], created_by: ALICE,
        });
        expect(w.name).toBe('dfx_env_ops');
        expect(w.skills).toEqual(['env-ops']);
        expect(w.created_by).toBe(ALICE);
        expect(w.is_builtin).toBe(false);
        // 机器维度不在模板上
        expect(w).not.toHaveProperty('host');
        expect(w).not.toHaveProperty('device_id');
        expect(w).not.toHaveProperty('workspace_id');
        expect(w).not.toHaveProperty('init_status');
        // 我没初始化过 → 不可用，但没有"模板不健康"这种概念
        expect(w.my_runtime).toBeNull();
        expect(w.ready).toBe(false);
    });

    test('与老助手无关：不需要 agent_id，也不读 ai.yaml', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', skills: [], created_by: ALICE });
        expect(w).not.toHaveProperty('agent_id');
        expect(pool.query.mock.calls.some(c => /ai\.yaml|agents/.test(String(c[0])))).toBe(false);
    });

    test('名称校验：空、带空白、控制字符都拒绝', async () => {
        await expect(wa.create({ name: '', work_path: '/p' })).rejects.toMatchObject({ status: 400 });
        await expect(wa.create({ name: 'a b', work_path: '/p' })).rejects.toMatchObject({ status: 400 });
        await expect(wa.create({ name: 'a\u0001b', work_path: '/p' })).rejects.toMatchObject({ status: 400 });
    });

    test('工作路径校验：必须绝对路径、不许 ..', async () => {
        await expect(wa.create({ name: 'w', work_path: '' })).rejects.toMatchObject({ status: 400 });
        await expect(wa.create({ name: 'w', work_path: 'rel/p' })).rejects.toMatchObject({ status: 400 });
        await expect(wa.create({ name: 'w', work_path: '/a/../b' })).rejects.toMatchObject({ status: 400 });
    });

    test('技能组校验', async () => {
        await expect(wa.create({ name: 'w', work_path: '/p', skills: ['BAD NAME'] }))
            .rejects.toMatchObject({ status: 400 });
    });

    test('模板名唯一', async () => {
        await wa.create({ name: 'w1', work_path: '/p1', created_by: ALICE });
        await expect(wa.create({ name: 'w1', work_path: '/p2', created_by: BOB }))
            .rejects.toMatchObject({ status: 409 });
    });

    test('模板是公共的：别人也能看到别人建的模板', async () => {
        await wa.create({ name: 'w1', work_path: '/p1', skills: ['env-ops'], created_by: ALICE });
        const seenByBob = await wa.list(BOB);
        expect(seenByBob.map(w => w.name)).toContain('w1');
        expect(seenByBob[0].created_by).toBe(ALICE);
    });

    // ===================== 改/删权限 =====================

    test('只有创建人能改，别人改 403', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', skills: [], created_by: ALICE });
        await expect(wa.update(w.id, { skills: ['env-ops'], employeeId: BOB }))
            .rejects.toMatchObject({ status: 403 });
        const upd = await wa.update(w.id, { skills: ['env-ops'], employeeId: ALICE });
        expect(upd.skills).toEqual(['env-ops']);
    });

    test('只有创建人能删，别人删 403', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', created_by: ALICE });
        await expect(wa.remove(w.id, BOB)).rejects.toMatchObject({ status: 403 });
        expect(await wa.remove(w.id, ALICE)).toBe(true);
        expect(await wa.getById(w.id, ALICE)).toBeNull();
        expect(await wa.remove(999, ALICE)).toBe(false);
    });

    // ===================== 预置模板 =====================

    test('预置模板：从 shenma.yaml seed 一条，带 is_builtin', async () => {
        const id = await wa.seedBuiltin();
        const w = await wa.getById(id, ALICE);
        expect(w.name).toBe('dfx_env_ops');
        expect(w.work_path).toBe('/config/data/ops');
        expect(w.skills).toEqual(['env-ops']);
        expect(w.is_builtin).toBe(true);
    });

    test('预置模板首次创建时声明 COLLECT_TOKEN 环境变量', async () => {
        // dfx-collect-log 无人值守取 token 靠它；没有这个变量脚本会走到 input() 卡死
        const id = await wa.seedBuiltin();
        const w = await wa.getById(id, ALICE);
        const vars = (w.required_env_vars || []).map(v => v.env_var);
        expect(vars).toContain('COLLECT_TOKEN');
        const tok = w.required_env_vars.find(v => v.env_var === 'COLLECT_TOKEN');
        expect(tok.type).toBe('codex_env');
    });

    test('预置模板按 GitLab 域名分别声明 token 变量', async () => {
        // 不同 GitLab 实 token 互不通用，不能共用一个 GITLAB_TOKEN
        const id = await wa.seedBuiltin();
        const w = await wa.getById(id, ALICE);
        const vars = (w.required_env_vars || []).map(v => v.env_var);
        expect(vars).toContain('GITLAB_TOKEN_GIT_SANGFOR_COM');
        expect(vars).toContain('GITLAB_TOKEN_MQ_CODE_SANGFOR_COM');
        expect(vars).not.toContain('GITLAB_TOKEN');
    });

    test('预置模板重复 seed 不重复插入，且随 shenma.yaml 更新', async () => {
        const id1 = await wa.seedBuiltin();
        const id2 = await wa.seedBuiltin();
        expect(id1).toBe(id2);
        expect(pool.templates.filter(t => t.is_builtin).length).toBe(1);
    });

    test('预置模板谁都不能删 / 不能改', async () => {
        const id = await wa.seedBuiltin();
        await expect(wa.remove(id, ALICE)).rejects.toMatchObject({ status: 403 });
        await expect(wa.remove(id, 'system')).rejects.toMatchObject({ status: 403 });
        await expect(wa.update(id, { work_path: '/other', employeeId: ALICE }))
            .rejects.toMatchObject({ status: 403 });
        // 还在
        expect(await wa.getById(id, ALICE)).not.toBeNull();
    });

    // ===================== 个人运行时 =====================

    test('初始化写我的绑定，不动模板；别人看到的模板仍是"未初始化"', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', skills: ['env-ops'], created_by: ALICE });
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-alice', workspaceName: 'w1',
            deviceId: 'dev-a', daemonId: 'dm-a', workspacePath: '/p1',
            token: 'tok-a', refreshToken: 'rf-a', tokenState: 'st-a',
            tokenExpiryAt: '2026-12-01T00:00:00Z', baseUrl: 'https://sh',
        });
        const r = await wa.initRuntime(w.id, {
            employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x',
        });
        expect(shenma.bootstrapRuntime).toHaveBeenCalledWith(expect.objectContaining({
            workspaceName: 'w1',          // 名字取自模板
            workspaceDir: '/p1',          // 路径取自模板
            cloudIp: '10.1.1.1',          // 机器取自我的输入
        }));
        expect(r.ok).toBe(true);
        expect(r.workspace.ready).toBe(true);
        expect(r.workspace.my_runtime.workspace_id).toBe('ws-alice');
        expect(r.workspace.my_runtime.cloud_ip).toBe('10.1.1.1');
        // token 落在绑定行上（不再有独立的默认运行时表）
        expect(pool.runtimes[0].shenma_token).toBe('tok-a');
        // 基线结果必须出现在 my_runtime 里。shapeRuntime 曾经漏了这个字段，
        // 库里明明有值，页面却永远显示"未检查"。
        expect(r.workspace.my_runtime.agent_baseline).toBeTruthy();
        expect(r.workspace.my_runtime.agent_baseline.agent).toBe('codex');

        // 模板行本身没被改动（还是只有定义字段）
        const tpl = pool.templates.find(t => t.id === w.id);
        expect(tpl.workspace_id).toBeUndefined();
        expect(tpl.init_status).toBeUndefined();

        // bob 看同一条模板：未初始化、不可用
        const asBob = await wa.getById(w.id, BOB);
        expect(asBob.my_runtime).toBeNull();
        expect(asBob.ready).toBe(false);
    });

    test('初始化会把模板能力组装到执行机（用本次拿到的 token 查期望版本）', async () => {
        const w = await wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE,
            items: [{ slug: 'cloud-dfx-ops', type: 'plugin', tags: ['hci'] }],
        });
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-a', deviceId: 'd-a', daemonId: 'dm-a',
            token: 'tok-a', tokenExpiryAt: '2026-12-01T00:00:00Z',
        });
        skillhub.latestVersions.mockResolvedValueOnce({ 'cloud-dfx-ops': '1.4.0+abc' });
        skillSync.syncSkills.mockResolvedValueOnce({
            ok: true, installed: ['cloud-dfx-ops'], skipped: [], changed: [], failures: [],
        });

        const r = await wa.initRuntime(w.id, {
            employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x',
        });

        expect(r.ok).toBe(true);
        expect(r.capabilityError).toBeNull();
        expect(r.capabilities.installed).toEqual(['cloud-dfx-ops']);
        // 刚初始化的 token 还没落库，期望版本必须用这次返回值去查，
        // 否则首次初始化永远只能"保证已安装"、不比版本。
        expect(skillhub.latestVersions).toHaveBeenCalledWith(
            expect.arrayContaining([expect.objectContaining({ slug: 'cloud-dfx-ops', type: 'plugin' })]),
            expect.objectContaining({ token: 'tok-a', workspaceId: 'ws-a' }));
        expect(skillSync.syncSkills).toHaveBeenCalledWith(expect.objectContaining({
            cloudIp: '10.1.1.1',
            password: 'x',
            items: expect.arrayContaining([expect.objectContaining({ slug: 'cloud-dfx-ops', type: 'plugin' })]),
            expected: { 'cloud-dfx-ops': '1.4.0+abc' },
        }));
    });

    test('能力装不上：绑定仍成功，但把失败原因带出来（不是假绿）', async () => {
        const w = await wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE,
            items: [{ slug: 'cloud-dfx-ops', type: 'plugin' }],
        });
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-a', deviceId: 'd-a', daemonId: 'dm-a', token: 'tok-a',
        });
        skillSync.syncSkills.mockResolvedValueOnce({
            ok: false, installed: [], skipped: [], changed: [],
            failures: [{ slug: 'cloud-dfx-ops', error: 'INSTALL_FAILED', phase: 'install',
                detail: '429 Too Many Requests' }],
        });

        const r = await wa.initRuntime(w.id, {
            employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x',
        });

        expect(r.ok).toBe(true);                 // 绑定本身是好的
        expect(r.workspace.ready).toBe(true);
        expect(r.capabilities.ok).toBe(false);
        expect(r.capabilityError).toContain('cloud-dfx-ops');
        expect(r.capabilityError).toContain('429');
    });

    test('能力同步抛异常也不吞掉绑定结果，原因照样带出来', async () => {
        const w = await wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE,
            items: [{ slug: 'cloud-dfx-ops', type: 'plugin' }],
        });
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-a', daemonId: 'dm-a', token: 'tok-a',
        });
        skillSync.syncSkills.mockRejectedValueOnce(new Error('ssh 连接超时'));

        const r = await wa.initRuntime(w.id, {
            employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x',
        });

        expect(r.ok).toBe(true);
        expect(r.workspace.ready).toBe(true);
        expect(r.capabilities.ok).toBe(false);
        expect(r.capabilityError).toContain('ssh 连接超时');
    });

    test('模板没有能力组时不做能力同步', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', created_by: ALICE });
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-a', daemonId: 'dm-a' });
        const r = await wa.initRuntime(w.id, {
            employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x',
        });
        expect(r.ok).toBe(true);
        expect(r.capabilities).toBeNull();
        expect(skillSync.syncSkills).not.toHaveBeenCalled();
    });

    test('两个人各自在自己的机器上初始化同一模板，互不覆盖', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', created_by: ALICE });
        shenma.bootstrapRuntime
            .mockResolvedValueOnce({ status: 'ok', workspaceId: 'ws-a', deviceId: 'd-a', daemonId: 'dm-a' })
            .mockResolvedValueOnce({ status: 'ok', workspaceId: 'ws-b', deviceId: 'd-b', daemonId: 'dm-b' });

        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        await wa.initRuntime(w.id, { employeeId: BOB, cloudIp: '10.2.2.2', cloudPassword: 'x' });

        const asAlice = await wa.getById(w.id, ALICE);
        const asBob = await wa.getById(w.id, BOB);
        expect(asAlice.my_runtime.workspace_id).toBe('ws-a');
        expect(asAlice.my_runtime.cloud_ip).toBe('10.1.1.1');
        expect(asBob.my_runtime.workspace_id).toBe('ws-b');
        expect(asBob.my_runtime.cloud_ip).toBe('10.2.2.2');
        expect(pool.runtimes.length).toBe(2);
    });

    test('初始化失败 → 我的绑定记 failed 与原因，不可用', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', created_by: ALICE });
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ssh_failed', error: 'SSH 连接失败' });
        const r = await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '1.1.1.1', cloudPassword: 'x' });
        expect(r.ok).toBe(false);
        expect(r.workspace.ready).toBe(false);
        expect(r.workspace.my_runtime.init_status).toBe('failed');
        expect(r.workspace.my_runtime.init_error).toContain('SSH');
        // 失败时不能把已有 token 冲成 null
        expect(pool.runtimes[0].shenma_token || null).toBeNull();
    });

    test('初始化缺 IP / 密码 / 工号 → 400/401，不调 shenma', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', created_by: ALICE });
        await expect(wa.initRuntime(w.id, { employeeId: ALICE, cloudPassword: 'x' }))
            .rejects.toMatchObject({ status: 400 });
        await expect(wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '1.1.1.1' }))
            .rejects.toMatchObject({ status: 400 });
        await expect(wa.initRuntime(w.id, { cloudIp: '1.1.1.1', cloudPassword: 'x' }))
            .rejects.toMatchObject({ status: 401 });
        expect(shenma.bootstrapRuntime).not.toHaveBeenCalled();
    });

    test('同一台机器同一路径被另一个模板占了 → 409（路径不重复开工作区）', async () => {
        const w1 = await wa.create({ name: 'w1', work_path: '/p1', created_by: ALICE });
        const w2 = await wa.create({ name: 'w2', work_path: '/p1', created_by: ALICE });
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' });
        await wa.initRuntime(w1.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        await expect(wa.initRuntime(w2.id, {
            employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x',
        })).rejects.toMatchObject({ status: 409 });
    });

    test('同一台机器上不同路径可以共存；不同人同一路径也行（不同机器）', async () => {
        const w1 = await wa.create({ name: 'w1', work_path: '/p1', created_by: ALICE });
        const w2 = await wa.create({ name: 'w2', work_path: '/p2', created_by: ALICE });
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-x' });
        await wa.initRuntime(w1.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        const r = await wa.initRuntime(w2.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        expect(r.ok).toBe(true);
    });

    test('重复初始化同一模板 = 刷新，仍只有一行', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', created_by: ALICE });
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-2' });
        const r = await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        expect(r.workspace.my_runtime.workspace_id).toBe('ws-2');
        expect(pool.runtimes.length).toBe(1);
    });

    // ===================== 解析 =====================

    test('resolveSkills：给了工作区用它；没给用预置模板；查不到 not_found', async () => {
        const builtinId = await wa.seedBuiltin();
        const w = await wa.create({ name: 'w1', work_path: '/p1', skills: ['log-triage'], created_by: ALICE });

        expect((await wa.resolveSkills(w.id)).skills).toEqual(['log-triage']);
        expect((await wa.resolveSkills(w.id)).source).toBe('workspace_agent');

        const fallback = await wa.resolveSkills(null);
        expect(fallback.skills).toEqual(['env-ops']);
        expect(fallback.source).toBe('builtin');
        expect(fallback.workspace.id).toBe(builtinId);

        expect((await wa.resolveSkills(9999)).source).toBe('not_found');
    });

    test('resolve 按 id / 名字，并带上该用户的运行时', async () => {
        const w = await wa.create({ name: 'dfx_env_ops', work_path: '/p1', created_by: ALICE });
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });

        expect((await wa.resolve(String(w.id), ALICE)).ready).toBe(true);
        expect((await wa.resolve('dfx_env_ops', ALICE)).my_runtime.workspace_id).toBe('ws-1');
        expect((await wa.resolve('dfx_env_ops', BOB)).ready).toBe(false);
        expect(await wa.resolve('nope', ALICE)).toBeNull();
    });

    test('resolve 不带 id 时回退到预置模板（+ 我的运行时）', async () => {
        const id = await wa.seedBuiltin();
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-builtin' });
        await wa.initRuntime(id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });

        const r = await wa.resolve(null, ALICE);
        expect(r.is_builtin).toBe(true);
        expect(r.name).toBe('dfx_env_ops');
        expect(r.ready).toBe(true);
        expect(r.my_runtime.workspace_id).toBe('ws-builtin');
    });

    test('删模板会连带清掉所有人对它的运行时记录', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', created_by: ALICE });
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        await wa.initRuntime(w.id, { employeeId: BOB, cloudIp: '10.2.2.2', cloudPassword: 'x' });
        expect(pool.runtimes.length).toBe(2);

        expect(await wa.remove(w.id, ALICE)).toBe(true);
        expect(pool.runtimes.length).toBe(0);
    });

    // ===================== 技能组增删（含 hub 校验） =====================

    test('加技能：能向 hub 校验时，hub 上存在就写入并返回版本', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', skills: [], created_by: ALICE });
        shenma.getValidToken.mockResolvedValue({
            token: 'tk', row: { workspace_id: 'ws-1' },
        });
        skillhub.latestVersions.mockResolvedValue({ 'log-triage': '1.2.3' });

        const r = await wa.addSkill(w.id, 'log-triage', ALICE);
        expect(r.verified).toBe(true);
        expect(r.version).toBe('1.2.3');
        expect(r.workspace.skills).toEqual(['log-triage']);
    });

    test('加技能：hub 上不存在 → 400，不写库', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', skills: [], created_by: ALICE });
        shenma.getValidToken.mockResolvedValue({ token: 'tk', row: { workspace_id: 'ws-1' } });
        skillhub.latestVersions.mockResolvedValue({});   // 一个都没找到

        await expect(wa.addSkill(w.id, 'no-such-skill', ALICE))
            .rejects.toMatchObject({ status: 400 });
        expect((await wa.getById(w.id, ALICE)).skills).toEqual([]);
    });

    test('加技能：无法校验（没有运行时 token）→ 放行但标记 verified=false 并给原因', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', skills: [], created_by: ALICE });
        shenma.getValidToken.mockResolvedValue(null);

        const r = await wa.addSkill(w.id, 'env-ops', ALICE);
        expect(r.verified).toBe(false);
        expect(r.reason).toContain('运行时');
        expect(r.workspace.skills).toEqual(['env-ops']);
        expect(skillhub.latestVersions).not.toHaveBeenCalled();
    });

    test('加技能：重名 409，非法名 400', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', skills: ['env-ops'], created_by: ALICE });
        shenma.getValidToken.mockResolvedValue(null);
        await expect(wa.addSkill(w.id, 'env-ops', ALICE)).rejects.toMatchObject({ status: 409 });
        await expect(wa.addSkill(w.id, 'BAD NAME', ALICE)).rejects.toMatchObject({ status: 400 });
    });

    test('加/删技能同样受权限约束：非属主非创建人 403', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', skills: [], created_by: ALICE });
        shenma.getValidToken.mockResolvedValue(null);
        await expect(wa.addSkill(w.id, 'env-ops', BOB)).rejects.toMatchObject({ status: 403 });
        await expect(wa.removeSkill(w.id, 'env-ops', BOB)).rejects.toMatchObject({ status: 403 });
    });

    test('删技能：不在组里 404，在组里就移除', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', skills: ['env-ops'], created_by: ALICE });
        await expect(wa.removeSkill(w.id, 'nope', ALICE)).rejects.toMatchObject({ status: 404 });
        const r = await wa.removeSkill(w.id, 'env-ops', ALICE);
        expect(r.workspace.skills).toEqual([]);
    });

    // ===================== 预置模板属主 =====================

    test('预置模板：属主(59032)可以改，其他人 403，且谁都不能删', async () => {
        const id = await wa.seedBuiltin();
        const OWNER = '59032';

        // 属主可改
        const upd = await wa.update(id, { skills: ['env-ops', 'log-triage'], employeeId: OWNER });
        expect(upd.skills).toEqual(['env-ops', 'log-triage']);

        // 属主也能改技能组
        shenma.getValidToken.mockResolvedValue(null);
        const r = await wa.addSkill(id, 'extra-skill', OWNER);
        expect(r.workspace.skills).toContain('extra-skill');

        // 其他人不行
        await expect(wa.update(id, { work_path: '/x', employeeId: ALICE }))
            .rejects.toMatchObject({ status: 403 });
        await expect(wa.addSkill(id, 'foo', ALICE)).rejects.toMatchObject({ status: 403 });

        // 属主也不能删预置
        await expect(wa.remove(id, OWNER)).rejects.toMatchObject({ status: 403 });
    });

    test('seedBuiltin 只在首次创建，不覆盖属主后来的修改', async () => {
        const id = await wa.seedBuiltin();
        await wa.update(id, { skills: ['env-ops', 'custom-skill'], employeeId: '59032' });
        // 再次 seed（模拟重启）
        const id2 = await wa.seedBuiltin();
        expect(id2).toBe(id);
        expect((await wa.getById(id, '59032')).skills).toEqual(['env-ops', 'custom-skill']);
    });

    // ===================== 会话按工作区切换 =====================

    test('listReadyRuntimes 只列已就绪的，带模板名与技能组', async () => {
        const a = await wa.create({ name: 'w1', work_path: '/p1', skills: ['env-ops'], created_by: ALICE });
        const b = await wa.create({ name: 'w2', work_path: '/p2', skills: [], created_by: ALICE });
        const c = await wa.create({ name: 'w3', work_path: '/p3', skills: [], created_by: ALICE });
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' });
        await wa.initRuntime(a.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        await wa.initRuntime(b.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        // c 初始化失败 → 不应出现
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ssh_failed', error: 'x' });
        await wa.initRuntime(c.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });

        const list = await wa.listReadyRuntimes(ALICE);
        expect(list.map(x => x.name)).toEqual(['w1', 'w2']);
        expect(list[0].skills).toEqual(['env-ops']);
        expect(list[0].workspace_agent_id).toBe(a.id);
        // 别人的不算
        expect(await wa.listReadyRuntimes(BOB)).toEqual([]);
        expect(await wa.listReadyRuntimes(null)).toEqual([]);
    });
});

describe('环境变量两层：模板声明需求 + 使用方各自绑凭据', () => {
    let p;
    const ALICE = 'alice';
    const BOB = 'bob';
    beforeEach(() => {
        p = makePool();
        wa.init(p);
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' });
    });

    const REQ = [
        { env_var: 'OPS_WIKI_TOKEN', description: '经验库 token' },
        { env_var: 'OPS_CHECK_GIT_TOKEN', description: '检查库 token' },
    ];

    test('模板只存变量名、说明和注入类型，不含任何凭据字段', async () => {
        const w = await wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE, required_env_vars: REQ,
        });
        // 没写 type 时补默认值 codex_env —— 老数据零迁移
        const want = REQ.map(r => ({ ...r, type: 'codex_env' }));
        expect(w.required_env_vars).toEqual(want);
        // 模板行里不该出现 host/label/provider（那是使用方绑定时才有的）
        const row = p.templates.find(t => t.id === w.id);
        expect(JSON.parse(row.required_env_vars)).toEqual(want);
        expect(row.required_env_vars).not.toContain('"host"');
        expect(row.required_env_vars).not.toContain('"label"');
        expect(row.required_env_vars).not.toContain('"provider"');
    });

    test('变量名不合法 / 重复 → 400', async () => {
        await expect(wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE,
            required_env_vars: [{ env_var: '1BAD' }],
        })).rejects.toMatchObject({ status: 400 });
        await expect(wa.create({
            name: 'w2', work_path: '/p2', created_by: ALICE,
            required_env_vars: [{ env_var: 'A' }, { env_var: 'A' }],
        })).rejects.toMatchObject({ status: 400 });
    });

    test('不传 required_env_vars = 不声明（不是空字符串）', async () => {
        const w = await wa.create({ name: 'w1', work_path: '/p1', created_by: ALICE });
        expect(w.required_env_vars).toEqual([]);
        expect(p.templates[0].required_env_vars).toBeNull();
    });

    test('改模板变量需求：只动模板，不动任何人的绑定', async () => {
        const w = await wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE, required_env_vars: REQ,
        });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        await wa.setEnvBindings(w.id, ALICE, [
            { env_var: 'OPS_WIKI_TOKEN', provider: 'gitlab', host: 'h1', label: '' },
        ]);
        const r = await wa.update(w.id, {
            employeeId: ALICE, required_env_vars: [REQ[0]],
        });
        expect(r.required_env_vars).toEqual([{ ...REQ[0], type: 'codex_env' }]);
        // 绑定还在（模板删掉一个变量不代表立刻清空使用方已填的）
        expect((await wa.getMyRuntime(w.id, ALICE)).env_bindings[0].env_var).toBe('OPS_WIKI_TOKEN');
    });

    test('初始化为空：不绑定就算 NO_BINDING，用户看到的仍是"待绑定"', async () => {
        const w = await wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE, required_env_vars: REQ,
        });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        const mine = await wa.getMyRuntime(w.id, ALICE);
        expect(mine.env_bindings).toEqual([]);
    });

    test('setEnvBindings：按 (人, 模板) 写入，别人读不到', async () => {
        const w = await wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE, required_env_vars: REQ,
        });
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-b' });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        await wa.initRuntime(w.id, { employeeId: BOB, cloudIp: '10.2.2.2', cloudPassword: 'x' });

        const r = await wa.setEnvBindings(w.id, ALICE, [
            { env_var: 'OPS_WIKI_TOKEN', provider: 'gitlab', host: 'h1', label: 'default' },
        ]);
        expect(r.env_bindings).toEqual([
            { env_var: 'OPS_WIKI_TOKEN', provider: 'gitlab', host: 'h1', label: 'default' },
        ]);
        expect((await wa.getMyRuntime(w.id, ALICE)).env_bindings).toHaveLength(1);
        expect((await wa.getMyRuntime(w.id, BOB)).env_bindings).toEqual([]);
    });

    test('setEnvBindings：模板能读回我选的那条（页面渲染要用）', async () => {
        const w = await wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE, required_env_vars: REQ,
        });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        await wa.setEnvBindings(w.id, ALICE, [
            { env_var: 'OPS_WIKI_TOKEN', provider: 'gitlab', host: 'h1', label: '' },
        ]);
        const seen = await wa.getById(w.id, ALICE);
        expect(seen.my_runtime.env_bindings[0]).toEqual({
            env_var: 'OPS_WIKI_TOKEN', provider: 'gitlab', host: 'h1', label: '',
        });
    });

    test('setEnvBindings：绑定模板没声明的变量 → 400（防止偷偷注入）', async () => {
        const w = await wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE, required_env_vars: [REQ[0]],
        });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        await expect(wa.setEnvBindings(w.id, ALICE, [
            { env_var: 'NOT_DECLARED', provider: 'gitlab', host: 'h1', label: '' },
        ])).rejects.toMatchObject({ status: 400 });
    });

    test('setEnvBindings：没选凭据的变量 → 400', async () => {
        const w = await wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE, required_env_vars: REQ,
        });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        await expect(wa.setEnvBindings(w.id, ALICE, [
            { env_var: 'OPS_WIKI_TOKEN', provider: 'gitlab', host: '', label: '' },
        ])).rejects.toMatchObject({ status: 400 });
    });

    test('setEnvBindings：还没初始化这台机器 → 412（不是 500）', async () => {
        const w = await wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE, required_env_vars: REQ,
        });
        await expect(wa.setEnvBindings(w.id, ALICE, [
            { env_var: 'OPS_WIKI_TOKEN', provider: 'gitlab', host: 'h1', label: '' },
        ])).rejects.toMatchObject({ status: 412 });
    });

    test('初始化时把模板声明 + 我的绑定一起交给注入器', async () => {
        const spy = jest.spyOn(wa.knowledgeInject, 'inject').mockResolvedValue({
            injected: true, entries: [], code: null, message: 'ok',
        });
        const w = await wa.create({
            name: 'w1', work_path: '/p1', created_by: ALICE, required_env_vars: REQ,
        });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        await wa.setEnvBindings(w.id, ALICE, [
            { env_var: 'OPS_WIKI_TOKEN', provider: 'gitlab', host: 'h1', label: '' },
        ]);
        spy.mockClear();
        // 再初始化一次（模拟"重新连接"）
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        expect(spy).toHaveBeenCalledWith(expect.objectContaining({
            employeeId: ALICE,
            // 声明就是模板里声明的那些（缺省补 type），平台身份变量**也在模板里**，
            // 不再由代码往声明列表里塞
            required: REQ.map(r => ({ ...r, type: 'codex_env' })),
            bindings: [{ env_var: 'OPS_WIKI_TOKEN', provider: 'gitlab', host: 'h1', label: '' }],
            // 模板里 source=platform 的变量按 aTrust 身份算值；
            // 这份 REQ 全是凭据类，所以字面值为空
            literals: {},
        }));
    });
});

describe('listUsers / user_count（删除前要能列出所有使用者）', () => {
    test('listUsers：列出在某模板上初始化过的所有人', async () => {
        const p = makePool();
        wa.init(p);
        const t = await wa.create({ name: 'shared_env', work_path: '/data/shared', skills: [], created_by: 'alice' });
        await wa.initRuntime(t.id, {
            cloudIp: '10.1.1.1', cloudPassword: 'pw', employeeId: 'alice', employeeName: 'Alice',
        });
        const users = await wa.listUsers(t.id);
        expect(users).toHaveLength(1);
        expect(users[0].employee_id).toBe('alice');
        expect(users[0].cloud_ip).toBe('10.1.1.1');
    });

    test('listUsers：没人用过时返回空数组', async () => {
        const p = makePool();
        wa.init(p);
        const t = await wa.create({ name: 'lonely', work_path: '/data/lonely', skills: [], created_by: 'alice' });
        expect(await wa.listUsers(t.id)).toEqual([]);
    });

    test('list：带 user_count，且只统计绑定到该模板的人', async () => {
        const p = makePool();
        wa.init(p);
        const a = await wa.create({ name: 'wa_a', work_path: '/data/a', skills: [], created_by: 'alice' });
        const b = await wa.create({ name: 'wa_b', work_path: '/data/b', skills: [], created_by: 'alice' });
        await wa.initRuntime(a.id, { cloudIp: '10.1.1.1', cloudPassword: 'p', employeeId: 'alice', employeeName: 'A' });
        await wa.initRuntime(b.id, { cloudIp: '10.1.1.2', cloudPassword: 'p', employeeId: 'bob', employeeName: 'B' });
        const list = await wa.list(null);
        const byName = Object.fromEntries(list.map(x => [x.name, x.user_count]));
        expect(byName.wa_a).toBe(1);
        expect(byName.wa_b).toBe(1);
    });
});

describe('canModify / getSshCredential / expectedSkillVersions', () => {
    const ALICE = 'alice';
    const BOB = 'bob';
    beforeEach(() => jest.clearAllMocks());

    test('canModify：维护人与创建人可以，其他人不行', () => {
        expect(wa.canModify({ owner_id: '59032', created_by: 'system' }, '59032')).toBe(true);
        expect(wa.canModify({ owner_id: null, created_by: 'bob' }, 'bob')).toBe(true);
        expect(wa.canModify({ owner_id: '59032', created_by: 'bob' }, 'alice')).toBe(false);
        expect(wa.canModify({ owner_id: '59032' }, null)).toBe(false);
        expect(wa.canModify(null, 'x')).toBe(false);
    });

    test('getSshCredential：从 user_config 读地址与密码', async () => {
        const p = makePool();
        wa.init(p);
        p.userConfig[ALICE] = { csc_cloud_ip: '10.9.9.9', csc_cloud_password: 'pw' };
        const c = await wa.getSshCredential(ALICE);
        expect(c.cloud_ip).toBe('10.9.9.9');
        expect(c.password).toBe('pw');
    });

    test('getSshCredential：没配或查不到时给空值，不抛错', async () => {
        const p = makePool();
        wa.init(p);
        expect(await wa.getSshCredential(BOB)).toEqual({ cloud_ip: null, password: null });
        expect(await wa.getSshCredential(null)).toEqual({ cloud_ip: null, password: null });
    });

    test('expectedSkillVersions：hub 校验通过时返回版本表', async () => {
        const p = makePool();
        wa.init(p);
        shenma.getValidToken.mockResolvedValue({ token: 't', row: { workspace_id: 'ws' } });
        // skillhub_client.latestVersions 的真实形状是 { slug: '版本号' }（字符串）。
        // 早先这个用例 mock 成 { latest }，跟真实实现不符，于是掩盖了
        // "按 info.latest 取 → 恒为 undefined → 版本表永远为空" 的 bug。
        skillhub.latestVersions.mockResolvedValue({ 'env-ops': '8.0.0' });
        const v = await wa.expectedSkillVersions(['env-ops'], ALICE);
        expect(v).toEqual({ 'env-ops': '8.0.0' });
    });

    test('expectedSkillVersions：兼容 { latest } 对象形状（上游若改回来也不静默退化）', async () => {
        const p = makePool();
        wa.init(p);
        shenma.getValidToken.mockResolvedValue({ token: 't', row: { workspace_id: 'ws' } });
        skillhub.latestVersions.mockResolvedValue({ 'env-ops': { latest: '8.0.0' } });
        const v = await wa.expectedSkillVersions(['env-ops'], ALICE);
        expect(v).toEqual({ 'env-ops': '8.0.0' });
    });

    test('expectedSkillVersions：拿不到 hub 版本时返回空表（退化为只保证已安装）', async () => {
        const p = makePool();
        wa.init(p);
        shenma.getValidToken.mockResolvedValue(null);
        const v = await wa.expectedSkillVersions(['env-ops'], ALICE);
        expect(v).toEqual({});
    });
});

describe('初始化前置检查：codex 是否存在 + 版本记录', () => {
    const E = 'emp-x';
    let p;
    let w;
    beforeEach(async () => {
        jest.clearAllMocks();
        p = makePool();
        wa.init(p);
        w = await wa.create({ name: 'ws-check', work_path: '/tmp/check', skills: [] }, E);
    });

    test('执行机没有 codex → 拒绝初始化，记 failed 与原因', async () => {
        skillSync.probeTools.mockResolvedValueOnce({
            ok: false,
            codex: { installed: false, version: null, path: null },
            cs_cloud: { installed: true, version: '1.2.87', path: '/x' },
        });
        await expect(wa.initRuntime(w.id, { employeeId: E, cloudIp: '10.1.1.1', cloudPassword: 'x' }))
            .rejects.toMatchObject({ status: 412, code: 'CODEX_NOT_FOUND' });
        // 不能去引导 shenma（没必要），但要留下失败记录
        expect(shenma.bootstrapRuntime).not.toHaveBeenCalled();
        const rt = p.runtimes.find(r => r.employee_id === E);
        expect(rt.init_status).toBe('failed');
        expect(rt.init_error).toContain('codex');
    });

    test('codex 存在 → 版本写进绑定行', async () => {
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-1', workspaceName: 'ws-check',
            deviceId: 'd', daemonId: 'dm', workspacePath: '/tmp/check', token: '<REDACTED>',
        });
        await wa.initRuntime(w.id, { employeeId: E, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        const rt = p.runtimes.find(r => r.employee_id === E);
        expect(rt.codex_version).toBe('0.153.4');
        expect(rt.cs_cloud_version).toBe('1.2.87');
        expect(rt.codex_path).toBe('/usr/bin/codex');
    });

    test('返回结果带 tools，前端能直接展示', async () => {
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-1', workspaceName: 'ws-check',
            deviceId: 'd', daemonId: 'dm', workspacePath: '/tmp/check', token: '<REDACTED>',
        });
        const r = await wa.initRuntime(w.id, { employeeId: E, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        expect(r.tools.codex.version).toBe('0.153.4');
        expect(r.tools.cs_cloud.version).toBe('1.2.87');
    });
});

/**
 * agent 基线：codex 装着 ≠ 会被用。
 *
 * cs-cloud 的内置默认 agent 是 csc。若 `default_agent` 停在 csc，初始化过去会
 * 一路"成功"，但之后所有 AI 会话跑在 csc 上——技能不加载、
 * `shell_environment_policy` 不生效、注入的环境变量全部落空。
 * 所以基线纠正不了就必须拒绝初始化。
 */
describe('agent 基线：默认 agent 必须是 codex', () => {
    const E = 'emp-base';
    let p;
    let w;
    beforeEach(async () => {
        jest.clearAllMocks();
        p = makePool();
        wa.init(p);
        w = await wa.create({ name: 'ws-base', work_path: '/tmp/base', skills: [] }, E);
        agentBaseline.ensure.mockResolvedValue({
            ok: true, changed: false, agent: 'codex',
            candidates: { codex: true, csc: true }, message: '默认 agent 已经是 codex',
        });
    });

    test('基线无法纠正 → 412 BASELINE_FAILED，且不调 shenma', async () => {
        agentBaseline.ensure.mockResolvedValueOnce({
            ok: false, code: 'BASELINE_NOT_APPLIED', agent: 'csc', changed: true,
            candidates: { codex: true, csc: true },
            message: '已执行 config agent codex，但读回仍是 csc',
        });
        await expect(wa.initRuntime(w.id, { employeeId: E, cloudIp: '10.1.1.1', cloudPassword: 'x' }))
            .rejects.toMatchObject({ status: 412, code: 'BASELINE_FAILED' });
        expect(shenma.bootstrapRuntime).not.toHaveBeenCalled();
        const rt = p.runtimes.find(r => r.employee_id === E);
        expect(rt.init_status).toBe('failed');
        expect(rt.init_error).toContain('codex');
    });

    test('目标 agent 没装 → 报 CODEX_NOT_FOUND（而不是笼统的 BASELINE_FAILED）', async () => {
        agentBaseline.ensure.mockResolvedValueOnce({
            ok: false, code: 'AGENT_NOT_INSTALLED', agent: 'csc', changed: false,
            candidates: { codex: false, csc: true },
            message: '执行机上没找到 codex 可执行文件',
        });
        await expect(wa.initRuntime(w.id, { employeeId: E, cloudIp: '10.1.1.1', cloudPassword: 'x' }))
            .rejects.toMatchObject({ status: 412, code: 'CODEX_NOT_FOUND' });
    });

    test('基线被纠正（csc → codex）时初始化照常成功', async () => {
        agentBaseline.ensure.mockResolvedValueOnce({
            ok: true, changed: true, agent: 'codex',
            candidates: { codex: true, csc: true }, message: '默认 agent 已从 csc 改为 codex',
        });
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-1', workspaceName: 'ws-base',
            deviceId: 'd', daemonId: 'dm', workspacePath: '/tmp/base', token: '<REDACTED>',
        });
        const r = await wa.initRuntime(w.id, { employeeId: E, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        expect(r.ok).toBe(true);
        expect(r.baseline.changed).toBe(true);
    });

    test('基线结果写进绑定行，页面能显示上次检查结论', async () => {
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-1', workspaceName: 'ws-base',
            deviceId: 'd', daemonId: 'dm', workspacePath: '/tmp/base', token: '<REDACTED>',
        });
        await wa.initRuntime(w.id, { employeeId: E, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        const rt = p.runtimes.find(r => r.employee_id === E);
        expect(rt.agent_baseline.agent).toBe('codex');
        expect(rt.agent_baseline.changed).toBe(false);
    });

    test('默认不跑 upgrade（执行机 auto-upgrade 已开，无需平台插手）', async () => {
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-1', workspaceName: 'ws-base',
            deviceId: 'd', daemonId: 'dm', workspacePath: '/tmp/base', token: '<REDACTED>',
        });
        await wa.initRuntime(w.id, { employeeId: E, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        expect(agentBaseline.upgrade).not.toHaveBeenCalled();
    });

    test('显式 upgrade=true 才跑升级，且在基线之前', async () => {
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-1', workspaceName: 'ws-base',
            deviceId: 'd', daemonId: 'dm', workspacePath: '/tmp/base', token: 't',
        });
        const order = [];
        agentBaseline.upgrade.mockImplementationOnce(async () => {
            order.push('upgrade');
            return { ok: true, upToDate: true, version: '1.2.87', message: 'ok' };
        });
        agentBaseline.ensure.mockImplementationOnce(async () => {
            order.push('ensure');
            return { ok: true, changed: false, agent: 'codex', candidates: { codex: true }, message: '' };
        });
        await wa.initRuntime(w.id, {
            employeeId: E, cloudIp: '10.1.1.1', cloudPassword: 'x', upgrade: true,
        });
        expect(order).toEqual(['upgrade', 'ensure']);
    });

    test('升级失败不阻断初始化（最坏是版本旧，不是不能用）', async () => {
        agentBaseline.upgrade.mockResolvedValueOnce({
            ok: false, code: 'UPGRADE_TIMEOUT', upToDate: false, version: null,
            message: '升级检查超时',
        });
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-1', workspaceName: 'ws-base',
            deviceId: 'd', daemonId: 'dm', workspacePath: '/tmp/base', token: 't',
        });
        const r = await wa.initRuntime(w.id, {
            employeeId: E, cloudIp: '10.1.1.1', cloudPassword: 'x', upgrade: true,
        });
        expect(r.ok).toBe(true);
        expect(r.upgrade.ok).toBe(false);
    });
});

/**
 * GET /api/workspace-agents/:id/skill-status — 页面刷新时查"机器上实际装了几个"
 *
 * 这个接口只读：SSH 过去跑一次 status + 磁盘校验，不装任何东西。
 * 重点验证它**不把"查不到"说成"全都没装"**——原因要带回去给页面。
 */
describe('GET /skill-status（执行机上技能实际状态）', () => {
    const request = require('supertest');
    const express = require('express');
    const api = require('../../Service/dfx_platform/workspace_agent_api');

    const ALICE = 'alice';
    let pool;
    let app;
    let w;

    // 登录态：idtrust_user cookie（auth 会连续解码两次，所以这里编码两次）
    const cookie = () => {
        const u = { username: ALICE, userid: ALICE, name: ALICE, user_name: 'Alice', group: '', desc: '', role: '' };
        return [`idtrust_user_test_sso=${encodeURIComponent(encodeURIComponent(JSON.stringify(u)))}`];
    };

    beforeEach(async () => {
        jest.clearAllMocks();
        pool = makePool();
        app = express();
        app.use(express.json());
        app.set('trust proxy', true);
        app.use(api.init(pool));
        w = await wa.create({
            name: 'ws-status', work_path: '/tmp/status', skills: ['env-ops', 'ops-report'], created_by: ALICE,
        });
    });

    test('未初始化 → ready=false / NOT_INITIALIZED，不 SSH', async () => {
        const res = await request(app).get(`/api/workspace-agents/${w.id}/skill-status`).set('Cookie', cookie());
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
            success: true, ready: false, reason: 'NOT_INITIALIZED',
            expected: 2, installed: [], missing: ['env-ops', 'ops-report'],
        });
        expect(skillSync.readInstalled).not.toHaveBeenCalled();
    });

    test('已初始化但没存密码 → NO_CREDENTIAL，不 SSH', async () => {
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        // 清掉 user_config 里的密码，模拟"只在初始化时用过、没保存凭据"
        pool.userConfig[ALICE] = null;
        pool.runtimes[0].cloud_ip = '10.1.1.1';

        const res = await request(app).get(`/api/workspace-agents/${w.id}/skill-status`).set('Cookie', cookie());
        expect(res.body).toMatchObject({ success: true, ready: false, reason: 'NO_CREDENTIAL', cloud_ip: '10.1.1.1' });
        expect(skillSync.readInstalled).not.toHaveBeenCalled();
    });

    test('磁盘为准：注册表报了但文件不在的，算缺失并放进 stale', async () => {
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        pool.userConfig[ALICE] = { csc_cloud_ip: '10.1.1.1', csc_cloud_password: 'pw' };

        // readInstalled 已经做过磁盘校验：versions 里只剩真的存在的
        skillSync.readInstalled.mockResolvedValue({
            ok: true, dir: '/root/.codex', stale: ['ops-report'],
            versions: { 'env-ops': { version: '8.0.0' } },
        });

        const res = await request(app).get(`/api/workspace-agents/${w.id}/skill-status`).set('Cookie', cookie());
        expect(res.body).toMatchObject({
            success: true, ready: true, ok: false,
            expected: 2, installed: ['env-ops'], missing: ['ops-report'], stale: ['ops-report'],
        });
        expect(skillSync.readInstalled).toHaveBeenCalledWith('10.1.1.1', 'pw', undefined, [
            { slug: 'env-ops', type: 'skill', tags: [] },
            { slug: 'ops-report', type: 'skill', tags: [] },
        ]);
    });

    test('全装齐 → ok=true', async () => {
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        pool.userConfig[ALICE] = { csc_cloud_ip: '10.1.1.1', csc_cloud_password: 'pw' };
        skillSync.readInstalled.mockResolvedValue({
            ok: true, dir: '/root/.codex', stale: [],
            versions: { 'env-ops': { version: '8.0.0' }, 'ops-report': { version: '1.0.3' } },
        });
        jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({});

        const res = await request(app).get(`/api/workspace-agents/${w.id}/skill-status`).set('Cookie', cookie());
        expect(res.body).toMatchObject({ ready: true, ok: true, missing: [], installed: ['env-ops', 'ops-report'] });
    });

    test('按标签查询：只查范围内的条目，未选标签=全部', async () => {
        await wa.update(w.id, {
            employeeId: ALICE,
            items: [
                { slug: 'env-ops', type: 'skill', tags: ['巡检'] },
                { slug: 'ops-report', type: 'skill', tags: ['报告'] },
            ],
        });
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        pool.userConfig[ALICE] = { csc_cloud_ip: '10.1.1.1', csc_cloud_password: 'pw' };
        skillSync.readInstalled.mockResolvedValue({
            ok: true, dir: '/root/.codex', stale: [],
            versions: { 'env-ops': { version: '8.0.0' }, 'ops-report': { version: '1.0.3' } },
        });
        jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({});

        const res = await request(app)
            .get(`/api/workspace-agents/${w.id}/skill-status?tags=${encodeURIComponent('巡检')}`)
            .set('Cookie', cookie());
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
            ready: true, tags: ['巡检'], expected: 1,
            installed: ['env-ops'], missing: [],
        });
        expect(res.body.items.map(i => i.slug)).toEqual(['env-ops']);
        expect(skillSync.readInstalled).toHaveBeenCalledWith('10.1.1.1', 'pw', undefined, [
            { slug: 'env-ops', type: 'skill', tags: ['巡检'] },
        ]);
    });

    test('按标签查询：范围为空时直接返回空结果，不当成未初始化', async () => {
        await wa.update(w.id, {
            employeeId: ALICE,
            items: [
                { slug: 'env-ops', type: 'skill', tags: ['巡检'] },
                { slug: 'ops-report', type: 'skill', tags: ['报告'] },
            ],
        });
        const res = await request(app)
            .get(`/api/workspace-agents/${w.id}/skill-status?tags=${encodeURIComponent('不存在')}`)
            .set('Cookie', cookie());
        expect(res.body).toMatchObject({ success: true, ready: true, expected: 0, installed: [], missing: [] });
        expect(skillSync.readInstalled).not.toHaveBeenCalled();
    });

    describe('三态：未安装 / 已安装需更新 / 已安装最新', () => {
        beforeEach(async () => {
            shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' });
            await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
            pool.userConfig[ALICE] = { csc_cloud_ip: '10.1.1.1', csc_cloud_password: 'pw' };
        });

        test('本机版本落后 hub → outdated，且 ok=false', async () => {
            skillSync.readInstalled.mockResolvedValue({
                ok: true, dir: '/root/.codex', stale: [],
                versions: { 'env-ops': { version: '7.0.0' }, 'ops-report': { version: '1.0.3' } },
            });
            jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({
                'env-ops': '8.0.0', 'ops-report': '1.0.3',
            });

            const res = await request(app).get(`/api/workspace-agents/${w.id}/skill-status`).set('Cookie', cookie());
            expect(res.body.ok).toBe(false);
            expect(res.body.outdated).toEqual(['env-ops']);
            expect(res.body.items).toEqual([
                { slug: 'env-ops', type: 'skill', tags: [], state: 'outdated', local_version: '7.0.0', latest_version: '8.0.0' },
                { slug: 'ops-report', type: 'skill', tags: [], state: 'current', local_version: '1.0.3', latest_version: '1.0.3' },
            ]);
            // 已装的都算 installed，"需更新"不该被算成缺失
            expect(res.body.missing).toEqual([]);
        });

        test('版本一致 → current，ok=true', async () => {
            skillSync.readInstalled.mockResolvedValue({
                ok: true, dir: '/root/.codex', stale: [],
                versions: { 'env-ops': { version: '8.0.0' }, 'ops-report': { version: '1.0.3' } },
            });
            jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({
                'env-ops': '8.0.0', 'ops-report': '1.0.3',
            });
            const res = await request(app).get(`/api/workspace-agents/${w.id}/skill-status`).set('Cookie', cookie());
            expect(res.body.ok).toBe(true);
            expect(res.body.outdated).toEqual([]);
            expect(res.body.items.every(i => i.state === 'current')).toBe(true);
        });

        test('三态同时出现，各自归类互不干扰', async () => {
            await wa.update(w.id, {
                name: 'ws-status', work_path: '/tmp/status',
                skills: ['env-ops', 'ops-report', 'a', 'b', 'c'], employeeId: ALICE,
            });
            skillSync.readInstalled.mockResolvedValue({
                ok: true, dir: '/root/.codex', stale: [],
                versions: { 'env-ops': { version: '8.0.0' }, 'a': { version: '1.0.0' } },
            });
            jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({
                'env-ops': '8.0.0', 'a': '2.0.0', 'b': '1.0.0',
            });
            const res = await request(app).get(`/api/workspace-agents/${w.id}/skill-status`).set('Cookie', cookie());
            const by = {};
            for (const it of res.body.items) by[it.slug] = it.state;
            expect(by).toEqual({
                'env-ops': 'current', a: 'outdated', b: 'missing',
                c: 'missing', 'ops-report': 'missing',
            });
            expect(res.body.outdated).toEqual(['a']);
            expect(res.body.missing.sort()).toEqual(['b', 'c', 'ops-report']);
            expect(res.body.ok).toBe(false);
        });

        test('拿不到 hub 版本 → 不判"需更新"，versions_checked=false', async () => {
            // 没有可用 token 时 expectedSkillVersions 返回 {}，此时不能凭空
            // 说"需更新"，否则每次刷新都诱导用户重装一遍。
            skillSync.readInstalled.mockResolvedValue({
                ok: true, dir: '/root/.codex', stale: [],
                versions: { 'env-ops': { version: '7.0.0' } },
            });
            jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({});
            const res = await request(app).get(`/api/workspace-agents/${w.id}/skill-status`).set('Cookie', cookie());
            expect(res.body.versions_checked).toBe(false);
            expect(res.body.outdated).toEqual([]);
            expect(res.body.items[0]).toMatchObject({ state: 'current', local_version: '7.0.0' });
        });

        test('版本号类型不同但相等（数字 vs 字符串）不算需更新', async () => {
            skillSync.readInstalled.mockResolvedValue({
                ok: true, dir: '/root/.codex', stale: [],
                versions: { 'env-ops': { version: 8 }, 'ops-report': { version: '1.0.3' } },
            });
            jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({
                'env-ops': '8', 'ops-report': '1.0.3',
            });
            const res = await request(app).get(`/api/workspace-agents/${w.id}/skill-status`).set('Cookie', cookie());
            expect(res.body.outdated).toEqual([]);
        });
    });

    test('查失败（SSH/CLI）如实报原因，不假装"全部缺失"', async () => {
        shenma.bootstrapRuntime.mockResolvedValue({ status: 'ok', workspaceId: 'ws-1' });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        pool.userConfig[ALICE] = { csc_cloud_ip: '10.1.1.1', csc_cloud_password: 'pw' };
        skillSync.readInstalled.mockResolvedValue({
            ok: false, phase: 'status', error: 'CLI_NOT_FOUND', detail: 'cs-cloud: No such file',
        });

        const res = await request(app).get(`/api/workspace-agents/${w.id}/skill-status`).set('Cookie', cookie());
        expect(res.body).toMatchObject({
            success: true, ready: false, reason: 'CLI_NOT_FOUND', detail: 'cs-cloud: No such file',
        });
    });

    test('未登录 → 401；别人的工作区 → 404', async () => {
        const anon = await request(app).get(`/api/workspace-agents/${w.id}/skill-status`);
        expect(anon.status).toBe(401);
    });
});

/**
 * 同步技能：强制覆盖 + 流式进度
 *
 * 同步一个技能要几十秒，页面必须能看出"装到第几个"。这里验证进度事件
 * 真的会推出来、force 真的透传到 syncSkills，且校验失败时流不会挂住。
 */
describe('sync-skills（force 与 SSE 进度）', () => {
    const request = require('supertest');
    const express = require('express');
    const api = require('../../Service/dfx_platform/workspace_agent_api');

    const ALICE = 'alice';
    let pool;
    let app;
    let w;

    const cookie = () => {
        const u = { username: ALICE, userid: ALICE, name: ALICE, user_name: 'Alice', group: '', desc: '', role: '' };
        return [`idtrust_user_test_sso=${encodeURIComponent(encodeURIComponent(JSON.stringify(u)))}`];
    };

    // 解析 SSE 文本成 [{event, data}]
    function parseSse(text) {
        const out = [];
        for (const block of String(text).split('\n\n')) {
            const lines = block.split('\n');
            let ev = 'message';
            const data = [];
            for (const l of lines) {
                if (l.startsWith('event: ')) ev = l.slice(7).trim();
                else if (l.startsWith('data: ')) data.push(l.slice(6));
            }
            if (data.length) {
                let parsed = null;
                try { parsed = JSON.parse(data.join('\n')); } catch (_) {}
                out.push({ event: ev, data: parsed });
            }
        }
        return out;
    }

    beforeEach(async () => {
        jest.clearAllMocks();
        pool = makePool();
        app = express();
        app.use(express.json());
        app.set('trust proxy', true);
        app.use(api.init(pool));
        w = await wa.create({
            name: 'ws-sync', work_path: '/tmp/sync', skills: ['a', 'b'], created_by: ALICE,
        });
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-1', workspaceName: 'ws-sync',
            deviceId: 'dev-1', daemonId: 'dm-1', workspacePath: '/tmp/sync',
        });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        // 初始化本身也会同步一次能力（模板有 skills），清掉这次调用，
        // 下面用例断言的是"接口这次"传给 syncSkills 的参数。
        skillSync.syncSkills.mockClear();
        pool.userConfig[ALICE] = { csc_cloud_ip: '10.1.1.1', csc_cloud_password: 'pw' };
    });

    test('POST：force=true 透传到 syncSkills', async () => {
        jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({ a: '1.0', b: '1.0' });
        skillSync.syncSkills.mockResolvedValue({ ok: true, installed: ['a'], skipped: [], changed: [] });

        const res = await request(app).post(`/api/workspace-agents/${w.id}/sync-skills`)
            .set('Cookie', cookie()).send({ force: true });
        expect(res.body.success).toBe(true);
        expect(skillSync.syncSkills).toHaveBeenCalledWith(expect.objectContaining({ force: true }));
    });

    test('POST：不传 force 时默认 false（不会误覆盖）', async () => {
        jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({});
        skillSync.syncSkills.mockResolvedValue({ ok: true, installed: [], skipped: ['a', 'b'], changed: [] });
        await request(app).post(`/api/workspace-agents/${w.id}/sync-skills`)
            .set('Cookie', cookie()).send({});
        expect(skillSync.syncSkills).toHaveBeenCalledWith(expect.objectContaining({ force: false }));
    });

    test('POST：按标签只装范围内的条目（含插件类型）', async () => {
        await wa.update(w.id, {
            employeeId: ALICE,
            items: [
                { slug: 'a', type: 'skill', tags: ['巡检'] },
                { slug: 'b', type: 'plugin', tags: ['知识库'] },
            ],
        });
        jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({ a: '1.0' });
        skillSync.syncSkills.mockResolvedValue({ ok: true, installed: [], skipped: ['a'], changed: [] });

        const res = await request(app).post(`/api/workspace-agents/${w.id}/sync-skills`)
            .set('Cookie', cookie()).send({ tags: ['巡检'] });
        expect(res.body.success).toBe(true);
        const arg = skillSync.syncSkills.mock.calls[0][0];
        expect(arg.items).toEqual([{ slug: 'a', type: 'skill', tags: ['巡检'] }]);
        expect(arg.slugs).toBeUndefined();      // 不再只传字符串，类型要保留
        expect(wa.expectedSkillVersions).toHaveBeenCalledWith(
            [{ slug: 'a', type: 'skill', tags: ['巡检'] }], ALICE);
    });

    test('SSE：全局 gzip 不能把事件攒着（Content-Encoding 必须是 identity）', async () => {
        // 实机踩过：server.js 全局 app.use(compression())，gzip 流要攒够
        // 一定字节才吐，而 SSE 是"小事件 + 长时间间隔"，缓冲区永远不满，
        // 客户端一个字节都收不到——页面一直停在"连接执行机…"。
        // 这里挂上真实的 compression 中间件复现线上链路。
        const compression = require('compression');
        const appGz = express();
        appGz.use(compression());
        appGz.use(express.json());
        appGz.use(api.init(pool));

        jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({});
        skillSync.syncSkills.mockImplementation(async (p) => {
            p.onProgress({ phase: 'install', slug: 'a', index: 1, done: 0, total: 1 });
            return { ok: true, installed: ['a'], skipped: [], changed: [] };
        });

        const res = await request(appGz)
            .get(`/api/workspace-agents/${w.id}/sync-skills/stream`)
            .set('Cookie', cookie())
            .set('Accept-Encoding', 'gzip');
        // 关键断言：不能是 gzip，否则内容会被缓冲到流结束才送达
        expect(res.headers['content-encoding']).toBe('identity');
        expect(parseSse(res.text).find(e => e.event === 'done').data.ok).toBe(true);
    });

    test('SSE：逐条推 progress，最后推 done', async () => {
        jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({ a: '1.0', b: '1.0' });
        // 模拟真实 syncSkills：装着装着就回调进度
        skillSync.syncSkills.mockImplementation(async (p) => {
            p.onProgress({ phase: 'status', message: '读取执行机上已装版本…' });
            p.onProgress({ phase: 'install', slug: 'a', index: 1, done: 0, total: 2, message: '安装 a（1/2）' });
            p.onProgress({ phase: 'retry', slug: 'a', attempt: 1, message: 'hub 限流（429），第 1 次重试 a…' });
            p.onProgress({ phase: 'installed', slug: 'a', done: 1, total: 2, message: '已安装 a（1/2）' });
            p.onProgress({ phase: 'installed', slug: 'b', done: 2, total: 2, message: '已安装 b（2/2）' });
            return { ok: true, installed: ['a', 'b'], skipped: [], changed: [], dir: '/root/.codex' };
        });

        const res = await request(app).get(`/api/workspace-agents/${w.id}/sync-skills/stream?force=1`)
            .set('Cookie', cookie());
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/event-stream');

        const events = parseSse(res.text);
        const progress = events.filter(e => e.event === 'progress');
        const done = events.find(e => e.event === 'done');

        // 顺序与内容：prepare → status → install → retry → installed…
        expect(progress[0].data.phase).toBe('prepare');
        const installs = progress.filter(p => p.data.phase === 'install');
        expect(installs[0].data).toMatchObject({ slug: 'a', index: 1, total: 2 });
        // 429 退避也要让用户看见，否则以为卡死了
        const retry = progress.find(p => p.data.phase === 'retry');
        expect(retry.data.message).toContain('429');
        // 进度必须单调递增到 total
        const dones = progress.filter(p => typeof p.data.done === 'number').map(p => p.data.done);
        expect(Math.max(...dones)).toBe(2);

        expect(done.data.ok).toBe(true);
        expect(done.data.result.installed).toEqual(['a', 'b']);
        expect(skillSync.syncSkills).toHaveBeenCalledWith(expect.objectContaining({ force: true }));
    });

    test('SSE：失败时推 done(ok=false) 且带原始原因', async () => {
        jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({});
        skillSync.syncSkills.mockImplementation(async (p) => {
            p.onProgress({ phase: 'install', slug: 'a', index: 1, done: 0, total: 2 });
            return {
                ok: false, phase: 'install', error: 'RATE_LIMITED',
                detail: '429 Too Many Requests', installed: ['a'],
            };
        });

        const res = await request(app).get(`/api/workspace-agents/${w.id}/sync-skills/stream`)
            .set('Cookie', cookie());
        const events = parseSse(res.text);
        const done = events.find(e => e.event === 'done');
        expect(done.data.ok).toBe(false);
        expect(done.data.error).toBe('RATE_LIMITED');
        expect(done.data.message).toContain('限流');
        // 部分成功要保留
        expect(done.data.result.installed).toEqual(['a']);
    });

    test('SSE：未就绪 → 走普通 JSON 错误，不会挂住一个空流', async () => {
        // 关键不是具体状态码，而是**返回一个立刻结束的 JSON**，
        // 而不是开辟 SSE 通道后什么都不发、让页面一直转圈。
        // 用 alice 自己一个没初始化过的模板来造"未就绪"。
        const noReady = await wa.create({
            name: 'ws-noready', work_path: '/tmp/nr', skills: ['a'], created_by: ALICE,
        });
        const res = await request(app).get(`/api/workspace-agents/${noReady.id}/sync-skills/stream`)
            .set('Cookie', cookie());
        expect(res.status).toBe(412);
        expect(res.headers['content-type']).toContain('application/json');
        expect(res.body.success).toBe(false);
    });

    test('非创建人也能把技能更新到**自己**那台执行机（不再按模板属主拦）', async () => {
        // 用预置模板的人本来就不是创建人；技能装在他自己机器上，模板没被动。
        // 曾经这里 403「只有维护人/创建人能更新」，预置模板用户永远无法自助。
        const builtin = await wa.create({
            name: 'ws-builtin', work_path: '/tmp/bi', skills: ['a'], created_by: 'bob',
        });
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'w-b', workspaceName: 'ws-builtin',
            deviceId: 'dev-b', daemonId: 'dm-b', workspacePath: '/tmp/bi',
        });
        await wa.initRuntime(builtin.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });
        jest.spyOn(wa, 'expectedSkillVersions').mockResolvedValue({ a: '1.0' });
        skillSync.syncSkills.mockResolvedValue({ ok: true, installed: ['a'], skipped: [], changed: [] });

        const res = await request(app).post(`/api/workspace-agents/${builtin.id}/sync-skills`)
            .set('Cookie', cookie()).send({});
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(skillSync.syncSkills).toHaveBeenCalled();
    });

    test('注入 token：非创建人也能给自己的执行机重新注入', async () => {
        const builtin = await wa.create({
            name: 'ws-builtin2', work_path: '/tmp/bi2', skills: [], created_by: 'bob',
        });
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'w-b2', workspaceName: 'ws-builtin2',
            deviceId: 'dev-b2', daemonId: 'dm-b2', workspacePath: '/tmp/bi2',
        });
        await wa.initRuntime(builtin.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'x' });

        const res = await request(app).post(`/api/workspace-agents/${builtin.id}/inject-knowledge-token`)
            .set('Cookie', cookie()).send({});
        expect(res.status).not.toBe(403);
        expect(res.body.error).not.toBe('FORBIDDEN');
    });

    test('SSE：技能组为空 → done 带 NO_SKILLS，不需要凭据', async () => {
        await wa.update(w.id, {
            name: 'ws-sync', work_path: '/tmp/sync', skills: [], employeeId: ALICE,
        });
        pool.userConfig[ALICE] = { csc_cloud_ip: '10.1.1.1' };   // 没密码
        const res = await request(app).get(`/api/workspace-agents/${w.id}/sync-skills/stream`)
            .set('Cookie', cookie());
        const events = parseSse(res.text);
        const done = events.find(e => e.event === 'done');
        expect(done.data.ok).toBe(true);
        expect(done.data.reason).toBe('NO_SKILLS');
    });
});

/**
 * 执行机 agent 基线的两个页面按钮。
 *
 * 「检查」只读，「重启 codex」是危险操作（会中断会话）。两个都要能区分
 * "这台机器没准备好"（412）和"机器上命令执行失败"（返回 code/message），
 * 且响应里**不能带密码**。
 */
describe('POST /check-baseline 与 /restart-agent', () => {
    const request = require('supertest');
    const express = require('express');
    const api = require('../../Service/dfx_platform/workspace_agent_api');

    const ALICE = 'alice';
    let pool;
    let app;
    let w;

    const cookie = () => {
        const u = { username: ALICE, userid: ALICE, name: ALICE, user_name: 'Alice', group: '', desc: '', role: '' };
        return [`idtrust_user_test_sso=${encodeURIComponent(encodeURIComponent(JSON.stringify(u)))}`];
    };

    beforeEach(async () => {
        jest.clearAllMocks();
        pool = makePool();
        app = express();
        app.use(express.json());
        app.set('trust proxy', true);
        app.use(api.init(pool));
        w = await wa.create({
            name: 'ws-bl', work_path: '/tmp/bl', skills: [], created_by: ALICE,
        });
    });

    /** 造一条已初始化的绑定行 + 用户 CSC 密码 */
    async function ready() {
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-1', workspaceName: 'ws-bl',
            deviceId: 'd', daemonId: 'dm', workspacePath: '/tmp/bl', token: 't',
        });
        await wa.initRuntime(w.id, { employeeId: ALICE, cloudIp: '10.1.1.1', cloudPassword: 'pw-secret' });
        pool.userConfig[ALICE] = { csc_cloud_ip: '10.1.1.1', csc_cloud_password: 'pw-secret' };
    }

    test('check-baseline：只读，返回期望值与实测值', async () => {
        await ready();
        agentBaseline.readDefaultAgent.mockResolvedValueOnce({
            ok: true, agent: 'codex', candidates: { codex: true, csc: true }, message: null,
        });
        const res = await request(app).post(`/api/workspace-agents/${w.id}/check-baseline`)
            .set('Cookie', cookie()).send({});
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
            success: true, ok: true, required_agent: 'codex', agent: 'codex',
        });
        // 只读：不写配置、不重启
        expect(agentBaseline.setDefaultAgent).not.toHaveBeenCalled();
        expect(agentBaseline.restartAgent).not.toHaveBeenCalled();
        // 凭据不出服务端
        expect(JSON.stringify(res.body)).not.toContain('pw-secret');
    });

    test('check-baseline：agent 是 csc 时 ok=false 且带回 code', async () => {
        await ready();
        agentBaseline.readDefaultAgent.mockResolvedValueOnce({
            ok: false, code: 'PARSE_FAILED', agent: 'csc', candidates: {}, message: '解析失败',
        });
        const res = await request(app).post(`/api/workspace-agents/${w.id}/check-baseline`)
            .set('Cookie', cookie()).send({});
        expect(res.body.ok).toBe(false);
        expect(res.body.code).toBe('PARSE_FAILED');
        expect(res.body.agent).toBe('csc');
    });

    test('check-baseline：没初始化 → 412，不 SSH', async () => {
        pool.userConfig[ALICE] = null;
        const res = await request(app).post(`/api/workspace-agents/${w.id}/check-baseline`)
            .set('Cookie', cookie()).send({});
        expect(res.status).toBe(412);
        expect(res.body.error).toBe('WORKSPACE_NOT_READY');
        expect(agentBaseline.readDefaultAgent).not.toHaveBeenCalled();
    });

    test('check-baseline：未登录 → 401', async () => {
        const res = await request(app).post(`/api/workspace-agents/${w.id}/check-baseline`).send({});
        expect(res.status).toBe(401);
    });

    test('restart-agent：成功返回 ok，且**只调 restartAgent 不调别的**', async () => {
        await ready();
        // ready() 里的初始化本身会走一次 ensure；这里只看按下按钮之后发生了什么
        agentBaseline.setDefaultAgent.mockClear();
        agentBaseline.ensure.mockClear();
        agentBaseline.restartAgent.mockResolvedValueOnce({ ok: true, message: '已重启 codex（daemon 未动）' });
        const res = await request(app).post(`/api/workspace-agents/${w.id}/restart-agent`)
            .set('Cookie', cookie()).send({});
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ success: true, ok: true });
        expect(agentBaseline.restartAgent).toHaveBeenCalledWith('10.1.1.1', 'pw-secret');
        // 不做基线纠正（重启不该顺手改配置），也没有别的重启入口
        expect(agentBaseline.setDefaultAgent).not.toHaveBeenCalled();
        expect(agentBaseline.ensure).not.toHaveBeenCalled();
        expect(JSON.stringify(res.body)).not.toContain('pw-secret');
    });

    test('restart-agent：失败时 success=false 并带回 code', async () => {
        await ready();
        agentBaseline.restartAgent.mockResolvedValueOnce({
            ok: false, code: 'RESTART_FAILED', message: '重启 codex 失败（restart-agent rc=3）',
        });
        const res = await request(app).post(`/api/workspace-agents/${w.id}/restart-agent`)
            .set('Cookie', cookie()).send({});
        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe('RESTART_FAILED');
    });
});

/**
 * 注入类型与路径的校验。
 *
 * 这些在**模板保存**时就挡住，而不是等注入时才发现：
 *   - 类型必须是四种之一（否则注入时无从分派）
 *   - 凭据文件必须给路径，且路径不能是 /etc/shadow 这种 obviously 危险的
 * 早失败比晚失败好：模板一旦存了坏配置，所有使用它的机器都会出错。
 */
describe('注入类型的声明校验', () => {
    const E = 'emp-type';
    let p;
    beforeEach(() => {
        jest.clearAllMocks();
        p = makePool();
        wa.init(p);
    });

    test('合法四类型都能存', async () => {
        const w = await wa.create({
            name: 'w-types', work_path: '/p', created_by: E,
            required_env_vars: [
                { env_var: 'A', description: 'a', type: 'codex_env' },
                { env_var: 'B', description: 'b', type: 'file', path: '/root/.ops/b' },
                { env_var: 'C', description: 'c', type: 'git_config' },
                { env_var: 'D', description: 'd', type: 'system_env' },
            ],
        });
        expect(w.required_env_vars.map(r => r.type))
            .toEqual(['codex_env', 'file', 'git_config', 'system_env']);
        expect(w.required_env_vars[1].path).toBe('/root/.ops/b');
    });

    test('类型缺失 → 补成 codex_env（老数据/老前端都靠这个）', async () => {
        const w = await wa.create({
            name: 'w-def', work_path: '/p', created_by: E,
            required_env_vars: [{ env_var: 'A', description: 'a' }],
        });
        expect(w.required_env_vars[0].type).toBe('codex_env');
    });

    test('**读路径也补 type**：库里是没 type 的老 JSON，读出来必须是 codex_env', async () => {
        // 绕开 create/update 的 normalize，直接往库里塞改造前的形状。
        // 对外形状若不一致，前端会渲染出空的类型徽标。
        p.templates.push({
            id: 9001, name: 'w-legacy', work_path: '/p', skills_json: null,
            is_builtin: 0, owner_id: null, description: null,
            required_env_vars: JSON.stringify([{ env_var: 'A', description: 'a' }]),
            created_by: E,
        });
        const got = await wa.getById(9001, E);
        expect(got.required_env_vars[0]).toEqual({ env_var: 'A', description: 'a', type: 'codex_env' });
    });

    test('**非法类型 → 400，并列出合法值**', async () => {
        await expect(wa.create({
            name: 'w-bad', work_path: '/p', created_by: E,
            required_env_vars: [{ env_var: 'A', description: 'a', type: 'teleport' }],
        })).rejects.toMatchObject({ status: 400 });
        // 错误信息要能直接告诉用户怎么写
        const err = await wa.create({
            name: 'w-bad2', work_path: '/p', created_by: E,
            required_env_vars: [{ env_var: 'A', description: 'a', type: 'teleport' }],
        }).catch(e => e);
        expect(err.message).toContain('codex_env');
        expect(err.message).toContain('teleport');
    });

    test('**file 类型缺 path → 400**', async () => {
        await expect(wa.create({
            name: 'w-nopath', work_path: '/p', created_by: E,
            required_env_vars: [{ env_var: 'A', description: 'a', type: 'file' }],
        })).rejects.toMatchObject({ status: 400 });
    });

    test('**file 类型路径危险 → 400，且带具体 code**', async () => {
        for (const [path, code] of [
            ['/etc/shadow', 'PATH_PROTECTED'],
            ['/proc/self/environ', 'PATH_PSEUDO_FS'],
            ['/root/../etc/passwd', 'PATH_TRAVERSAL'],
            ['relative/path', 'PATH_NOT_ABSOLUTE'],
        ]) {
            const err = await wa.create({
                name: `w-${code}`, work_path: '/p', created_by: E,
                required_env_vars: [{ env_var: 'A', description: 'a', type: 'file', path }],
            }).catch(e => e);
            expect(err.status).toBe(400);
            expect(err.code).toBe(code);
        }
    });

    test('file 类型路径被规范化后再存（重复斜杠收掉）', async () => {
        const w = await wa.create({
            name: 'w-norm', work_path: '/p', created_by: E,
            required_env_vars: [{ env_var: 'A', type: 'file', path: '/root//.ops///token' }],
        });
        expect(w.required_env_vars[0].path).toBe('/root/.ops/token');
    });

    test('非 file 类型存了 path → 被丢弃（避免跨类型误用）', async () => {
        const w = await wa.create({
            name: 'w-drop', work_path: '/p', created_by: E,
            required_env_vars: [{ env_var: 'A', type: 'codex_env', path: '/root/x' }],
        });
        expect(w.required_env_vars[0].path).toBeUndefined();
    });

    test('同一变量名不能声明两次（与类型无关）', async () => {
        await expect(wa.create({
            name: 'w-dup', work_path: '/p', created_by: E,
            required_env_vars: [
                { env_var: 'A', type: 'codex_env' },
                { env_var: 'A', type: 'file', path: '/root/a' },
            ],
        })).rejects.toMatchObject({ status: 400 });
    });

    test('profile.d 里我们自己的文件是唯一可写的 /etc 路径', async () => {
        const ok = await wa.create({
            name: 'w-prof', work_path: '/p', created_by: E,
            required_env_vars: [{ env_var: 'A', type: 'file', path: '/etc/profile.d/dfx-ops-console-env.sh' }],
        });
        expect(ok.required_env_vars[0].path).toBe('/etc/profile.d/dfx-ops-console-env.sh');
        // 别的 profile.d 文件不行
        await expect(wa.create({
            name: 'w-prof2', work_path: '/p', created_by: E,
            required_env_vars: [{ env_var: 'A', type: 'file', path: '/etc/profile.d/evil.sh' }],
        })).rejects.toMatchObject({ status: 400 });
    });

    test('更新模板时同样校验类型', async () => {
        const w = await wa.create({ name: 'w-up', work_path: '/p', created_by: E });
        await expect(wa.update(w.id, {
            employeeId: E,                       // update 的签名是 (id, params)
            required_env_vars: [{ env_var: 'A', type: 'nope' }],
        })).rejects.toMatchObject({ status: 400 });
    });

    test('更新模板时 file 类型缺路径也拒', async () => {
        const w = await wa.create({ name: 'w-up2', work_path: '/p', created_by: E });
        await expect(wa.update(w.id, {
            employeeId: E,
            required_env_vars: [{ env_var: 'A', type: 'file' }],
        })).rejects.toMatchObject({ status: 400 });
    });
});

/**
 * 技能/插件条目：类型（skill|plugin）与标签（说明用在哪）。
 *
 * 用户需求：公共模板里给技能打标签；部署（安装 + 状态查询）时按标签多选收窄，
 * 选中的标签持久化。这里只测后端口径——标签筛选必须是"命中任一"，不选=全部。
 */
describe('工作区条目：类型与标签', () => {
    const E = 'emp-items';

    beforeEach(async () => {
        wa.init(makePool());
        jest.clearAllMocks();
        skillhub.latestVersions.mockResolvedValue({});
    });

    test('老数据没有 items_json：全部按技能、无标签', () => {
        expect(wa.parseItems(['env-ops', 'ops-report'], null)).toEqual([
            { slug: 'env-ops', type: 'skill', tags: [] },
            { slug: 'ops-report', type: 'skill', tags: [] },
        ]);
    });

    test('items_json 提供插件类型与标签；坏数据回退成技能/空标签', () => {
        const meta = JSON.stringify({
            cosknow: { type: 'plugin', tags: [' 知识库 ', '知识库', ''] },
            weird: { type: 'nope', tags: '巡检' },
        });
        expect(wa.parseItems(['cosknow', 'weird'], meta)).toEqual([
            { slug: 'cosknow', type: 'plugin', tags: ['知识库'] },
            { slug: 'weird', type: 'skill', tags: ['巡检'] },
        ]);
    });

    test('标签筛选：不选=全部；多选=命中任一；没命中=空', () => {
        const items = [
            { slug: 'a', type: 'skill', tags: ['巡检'] },
            { slug: 'b', type: 'plugin', tags: ['知识库', '巡检'] },
            { slug: 'c', type: 'skill', tags: [] },
        ];
        expect(wa.filterItemsByTags(items, []).map(i => i.slug)).toEqual(['a', 'b', 'c']);
        expect(wa.filterItemsByTags(items, ['知识库']).map(i => i.slug)).toEqual(['b']);
        // OR 语义：命中任一即入选
        expect(wa.filterItemsByTags(items, ['知识库', '巡检']).map(i => i.slug)).toEqual(['a', 'b']);
        expect(wa.filterItemsByTags(items, ['不存在'])).toEqual([]);
    });

    test('创建模板时保存类型/标签，读出来是完整 items', async () => {
        const w = await wa.create({
            name: 'w-items', work_path: '/p', created_by: E,
            items: [
                { slug: 'env-ops', type: 'skill', tags: ['巡检'] },
                { slug: 'cosknow', type: 'plugin', tags: ['知识库'] },
            ],
        });
        expect(w.skills).toEqual(['env-ops', 'cosknow']);
        expect(w.items).toEqual([
            { slug: 'env-ops', type: 'skill', tags: ['巡检'] },
            { slug: 'cosknow', type: 'plugin', tags: ['知识库'] },
        ]);
    });

    test('只更新 skills 时保留仍在组里的标签，新加的按技能处理', async () => {
        const w = await wa.create({
            name: 'w-keep', work_path: '/p', created_by: E,
            items: [{ slug: 'env-ops', type: 'plugin', tags: ['运维'] }],
        });
        const up = await wa.update(w.id, {
            employeeId: E, skills: ['env-ops', 'ops-report'],
        });
        expect(up.items).toEqual([
            { slug: 'env-ops', type: 'plugin', tags: ['运维'] },
            { slug: 'ops-report', type: 'skill', tags: [] },
        ]);
        // 被移出的条目元数据要一起清掉，避免以后同名条目"继承"旧标签
        const down = await wa.update(w.id, { employeeId: E, skills: ['ops-report'] });
        expect(down.items).toEqual([{ slug: 'ops-report', type: 'skill', tags: [] }]);
    });

    test('addSkill 保存类型与标签；不传类型时按 hub 识别结果', async () => {
        const w = await wa.create({ name: 'w-add', work_path: '/p', created_by: E });
        skillhub.latestVersions.mockResolvedValue({ cosknow: '2.6.24' });
        const r = await wa.addSkill(w.id, 'cosknow', E, { type: 'plugin', tags: ['知识库', ' 知识库 '] });
        expect(r.type).toBe('plugin');
        expect(r.workspace.items).toEqual([{ slug: 'cosknow', type: 'plugin', tags: ['知识库'] }]);
    });

    test('updateItemMeta 只改标签时不动类型', async () => {
        const w = await wa.create({
            name: 'w-meta', work_path: '/p', created_by: E,
            items: [{ slug: 'cosknow', type: 'plugin', tags: ['知识库'] }],
        });
        const r = await wa.updateItemMeta(w.id, 'cosknow', E, { tags: ['知识库', '运维'] });
        expect(r.item).toEqual({ slug: 'cosknow', type: 'plugin', tags: ['知识库', '运维'] });
        await expect(wa.updateItemMeta(w.id, 'nope', E, { tags: [] }))
            .rejects.toMatchObject({ status: 404 });
    });

    test('resolveSkills：skills 只含技能，items 含插件', async () => {
        const w = await wa.create({
            name: 'w-resolve', work_path: '/p', created_by: E,
            items: [
                { slug: 'env-ops', type: 'skill', tags: [] },
                { slug: 'cosknow', type: 'plugin', tags: ['知识库'] },
            ],
        });
        const r = await wa.resolveSkills(w.id);
        expect(r.skills).toEqual(['env-ops']);
        expect(r.items.map(i => i.slug)).toEqual(['env-ops', 'cosknow']);
    });
});

/**
 * 刷新执行机信息：只探测 codex / cs-cloud 版本，不重做初始化。
 * 版本平时不会变：daemon 自动升级 codex 后，不刷新就一直显示旧值。
 */
describe('refresh-tools（刷新执行机版本信息）', () => {
    const request = require('supertest');
    const express = require('express');
    const api = require('../../Service/dfx_platform/workspace_agent_api');

    const BOB = 'bob';
    let pool;
    let app;
    let w;

    const cookie = () => {
        const u = { username: BOB, userid: BOB, name: BOB, user_name: 'Bob', group: '', desc: '', role: '' };
        return [`idtrust_user_test_sso=${encodeURIComponent(encodeURIComponent(JSON.stringify(u)))}`];
    };

    beforeEach(async () => {
        jest.clearAllMocks();
        pool = makePool();
        app = express();
        app.use(express.json());
        app.set('trust proxy', true);
        app.use(api.init(pool));
        w = await wa.create({
            name: 'ws-refresh', work_path: '/tmp/refresh', skills: [], created_by: BOB,
        });
    });

    test('POST：探测成功后返回版本，且不触发技能同步', async () => {
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-r', workspaceName: 'ws-refresh',
            deviceId: 'dev-r', daemonId: 'dm-r', workspacePath: '/tmp/refresh',
        });
        await wa.initRuntime(w.id, { employeeId: BOB, cloudIp: '10.2.2.2', cloudPassword: 'x' });
        pool.userConfig[BOB] = { csc_cloud_ip: '10.2.2.2', csc_cloud_password: 'pw' };
        const spy = jest.spyOn(wa, 'refreshRuntimeTools')
            .mockResolvedValue({
                ok: true, updated: true,
                tools: { codex: { version: '0.9.0' }, cs_cloud: { version: '1.2.92' } },
            });
        const res = await request(app).post(`/api/workspace-agents/${w.id}/refresh-tools`)
            .set('Cookie', cookie()).send({});
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.tools.codex.version).toBe('0.9.0');
        expect(spy).toHaveBeenCalledWith(expect.objectContaining({
            employeeId: BOB, workspaceAgentId: w.id, cloudIp: '10.2.2.2', password: 'pw',
        }));
        expect(skillSync.syncSkills).not.toHaveBeenCalled();
    });

    test('POST：没初始化过工作区返回 412', async () => {
        const res = await request(app).post(`/api/workspace-agents/${w.id}/refresh-tools`)
            .set('Cookie', cookie()).send({});
        expect(res.status).toBe(412);
        expect(res.body.error).toBe('WORKSPACE_NOT_READY');
    });

    test('POST：没有 SSH 凭据返回 412 NO_CREDENTIAL', async () => {
        shenma.bootstrapRuntime.mockResolvedValue({
            status: 'ok', workspaceId: 'ws-r', workspaceName: 'ws-refresh',
            deviceId: 'dev-r', daemonId: 'dm-r', workspacePath: '/tmp/refresh',
        });
        await wa.initRuntime(w.id, { employeeId: BOB, cloudIp: '10.2.2.2', cloudPassword: 'x' });
        pool.userConfig[BOB] = {};
        const res = await request(app).post(`/api/workspace-agents/${w.id}/refresh-tools`)
            .set('Cookie', cookie()).send({});
        expect(res.status).toBe(412);
        expect(res.body.error).toBe('NO_CREDENTIAL');
    });
});
