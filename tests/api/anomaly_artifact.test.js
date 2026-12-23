'use strict';

/**
 * 异常产物：建、列、提交、丢弃。
 *
 * 重点不在 CRUD，而在三条纪律：
 *   1. 提交离不人工闸门——没有自动提交的路径；
 *   2. 仓库只认服务端白名单，回执里带的地址/凭据一律不采信；
 *   3. 提交成功后必须闭环，否则"产物出去了、异常还挂着"。
 */

const artifact = require('../../Service/dfx_platform/anomaly_artifact');
const lifecycle = require('../../Service/dfx_platform/lifecycle');

function makePool(seed) {
    const st = {
        artifacts: (seed.artifacts || []).map(a => Object.assign({}, a)),
        anomalies: (seed.anomalies || []).map(a => Object.assign({}, a)),
        nextId: 500,
        queries: [],
    };
    const pool = {
        get artifacts() { return st.artifacts; },
        get anomalies() { return st.anomalies; },
        get queries() { return st.queries; },
        async query(sql, params = []) {
            const s = sql.replace(/\s+/g, ' ').trim();
            st.queries.push(s.slice(0, 60));
            if (/^INSERT INTO ops_anomaly_artifact/.test(s)) {
                // 列序：anomaly_id, result_id, batch_id, review_id, correction_id,
                //       action_id, receipt_id, kind, status, payload_json, envelope_json
                const [, resultId, batchId, reviewId, correctionId,
                    actionId, receiptId, kind, payloadJson, envelopeJson] = params;
                if (receiptId && st.artifacts.some(a => a.receipt_id === receiptId)) {
                    const e = new Error('Duplicate entry'); e.code = 'ER_DUP_ENTRY'; throw e;
                }
                const row = { id: st.nextId++, anomaly_id: params[0], result_id: resultId,
                    batch_id: batchId, review_id: reviewId, correction_id: correctionId,
                    action_id: actionId, receipt_id: receiptId, kind, status: 'proposed',
                    payload_json: payloadJson, envelope_json: envelopeJson };
                st.artifacts.push(row);
                return [{ insertId: row.id, affectedRows: 1 }];
            }
            if (/^SELECT id FROM ops_anomaly_artifact WHERE receipt_id = \?/.test(s)) {
                return [st.artifacts.filter(a => a.receipt_id === params[0]).slice(0, 1).map(a => ({ id: a.id }))];
            }
            if (/^SELECT id, anomaly_id, kind, status, payload_json FROM ops_anomaly_artifact WHERE id = \?/.test(s)) {
                return [st.artifacts.filter(a => a.id === params[0])];
            }
            if (/^SELECT id, anomaly_id, status FROM ops_anomaly_artifact WHERE id = \?/.test(s)) {
                return [st.artifacts.filter(a => a.id === params[0]).map(a => ({ id: a.id, anomaly_id: a.anomaly_id, status: a.status }))];
            }
            if (/^UPDATE ops_anomaly_artifact SET status = 'failed'/.test(s)) {
                const a = st.artifacts.find(x => x.id === params[params.length - 1]);
                if (a) { a.status = 'failed'; a.error_text = params[0]; }
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^UPDATE ops_anomaly_artifact SET status = 'submitted'/.test(s)) {
                const a = st.artifacts.find(x => x.id === params[2]);
                if (a) { a.status = 'submitted'; a.external_url = params[0]; a.submitted_by = params[1]; }
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^UPDATE ops_anomaly_artifact SET status = 'discarded'/.test(s)) {
                const a = st.artifacts.find(x => x.id === params[1]);
                if (a) a.status = 'discarded';
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^SELECT id, anomaly_id, kind, status, payload_json, external_url, error_text, action_id, batch_id FROM ops_anomaly_artifact WHERE anomaly_id IN/.test(s)
                || /^SELECT id, anomaly_id, kind, status, payload_json, external_url, error_text, action_id, batch_id\s+FROM ops_anomaly_artifact\s+WHERE anomaly_id IN/.test(s)) {
                return [st.artifacts.filter(a => (params[0] || []).includes(a.anomaly_id))];
            }
            // 单条列产物：必须排在批量那条**之后**——批量 SQL 也以
            // `SELECT id, anomaly_id, ... external_url` 开头，顺序反了就会被单条分支截走。
            if (/^SELECT id, anomaly_id, kind, status, payload_json, external_url/.test(s)) {
                return [st.artifacts.filter(a => a.anomaly_id === params[0])];
            }
            // lifecycle.close 的两条
            if (/^UPDATE testclaw_anomalies SET lifecycle_state = \?, done_reason = \?, done_at = NOW\(\)/.test(s)) {
                const a = st.anomalies.find(x => x.id === params[params.length - 1]);
                if (a) { a.lifecycle_state = 'done'; a.done_reason = params[1]; a.issue_url = params[2]; }
                return [{ affectedRows: a ? 1 : 0 }];
            }
            throw new Error(`未预期的 SQL: ${s.slice(0, 90)}`);
        },
    };
    return pool;
}

const CONFIG = {
    loadGitlabConfig() {
        return {
            gitlab: { base_url: 'https://git.example.com', project: 'ops/default' },
            issue_repos: [
                { name: 'dfx', project: 'https://git.example.com/dfx/platform' },
            ],
        };
    },
};

function deps(over) {
    return Object.assign({
        config: CONFIG,
        credentialStore: {
            async withAuth() { return { url: 'https://oauth2:TOKEN@example.com' }; },
        },
        createIssue: async () => ({ issue_url: 'https://git.example.com/dfx/platform/-/issues/7' }),
    }, over || {});
}

describe('anomaly_artifact · 建产物', () => {
    test('正常建，status=proposed', async () => {
        const pool = makePool({});
        const r = await artifact.createFromReceipt(pool, {
            anomalyId: 101, kind: 'issue', payload: { title: 't', body_md: 'b' },
            receiptId: 'rc-1', batchId: 3,
        });
        expect(r.ok).toBe(true);
        expect(pool.artifacts[0].status).toBe('proposed');
        expect(pool.artifacts[0].kind).toBe('issue');
    });

    test('同一 receipt_id 重发 → 不建第二份（执行机重试是常态）', async () => {
        const pool = makePool({});
        const first = await artifact.createFromReceipt(pool, {
            anomalyId: 101, kind: 'issue', payload: { title: 't', body_md: 'b' }, receiptId: 'rc-1' });
        const second = await artifact.createFromReceipt(pool, {
            anomalyId: 101, kind: 'issue', payload: { title: 't', body_md: 'b' }, receiptId: 'rc-1' });
        expect(first.deduped).toBe(false);
        expect(second.ok).toBe(true);
        expect(second.deduped).toBe(true);
        expect(second.id).toBe(first.id);
        expect(pool.artifacts.length).toBe(1);
    });

    test('没有 receipt_id 时不去重，两条都建（老回执没这个字段）', async () => {
        const pool = makePool({});
        await artifact.createFromReceipt(pool, { anomalyId: 1, kind: 'issue', payload: { title: 'a', body_md: 'b' } });
        await artifact.createFromReceipt(pool, { anomalyId: 1, kind: 'issue', payload: { title: 'a', body_md: 'b' } });
        expect(pool.artifacts.length).toBe(2);
    });

    test('kind 不在 issue/experience → BAD_KIND', async () => {
        const pool = makePool({});
        const r = await artifact.createFromReceipt(pool, { anomalyId: 1, kind: 'diagnosis', payload: {} });
        expect(r.code).toBe('BAD_KIND');
        expect(pool.artifacts.length).toBe(0);
    });

    test('缺 anomalyId → BAD_ARGS', async () => {
        const pool = makePool({});
        expect((await artifact.createFromReceipt(pool, { kind: 'issue' })).code).toBe('BAD_ARGS');
    });
});

describe('anomaly_artifact · 仓库白名单', () => {
    test('白名单命中 → 解析出 baseUrl/project', () => {
        const r = artifact.resolveRepo(CONFIG, 'https://git.example.com/dfx/platform');
        expect(r.project).toBe('dfx/platform');
        expect(r.baseUrl).toBe('https://git.example.com');
    });

    test('按 name 也能命中', () => {
        expect(artifact.resolveRepo(CONFIG, 'dfx').project).toBe('dfx/platform');
    });

    test('不在白名单 → 拒绝，且说清原因', () => {
        const r = artifact.resolveRepo(CONFIG, 'https://evil.example.com/x/y');
        expect(r.error).toContain('白名单');
    });

    test('没指定仓库 → 回退默认仓库', () => {
        const r = artifact.resolveRepo(CONFIG, null);
        expect(r.project).toBe('ops/default');
    });

    test('没默认仓库也没指定 → 报错', () => {
        const cfg = { loadGitlabConfig: () => ({ gitlab: {}, issue_repos: [] }) };
        expect(artifact.resolveRepo(cfg, null).error).toContain('没有可用仓库');
    });
});

describe('anomaly_artifact · 提交 issue', () => {
    function seeded(over) {
        return makePool(Object.assign({
            artifacts: [{ id: 10, anomaly_id: 101, kind: 'issue', status: 'proposed',
                payload_json: JSON.stringify({ title: '缺失卷', body_md: '正文', repo: { project: 'dfx' } }) }],
            anomalies: [{ id: 101, lifecycle_state: 'needs_decision' }],
        }, over || {}));
    }

    test('提交成功：artifact=submitted、写 external_url、异常闭环', async () => {
        const pool = seeded();
        const r = await artifact.submitIssue(pool, 10, { by: 'u1' }, deps());
        expect(r.ok).toBe(true);
        expect(r.issueUrl).toContain('/issues/7');
        expect(r.closed).toBe(true);
        expect(pool.artifacts[0].status).toBe('submitted');
        expect(pool.artifacts[0].external_url).toContain('/issues/7');
        expect(pool.anomalies[0].lifecycle_state).toBe('done');
        expect(pool.anomalies[0].issue_url).toContain('/issues/7');
    });

    test('提交用的 token 来自服务端凭据，不是回执里带的', async () => {
        const seen = {};
        const pool = makePool({
            artifacts: [{ id: 11, anomaly_id: 101, kind: 'issue', status: 'proposed',
                payload_json: JSON.stringify({ title: 't', body_md: 'b',
                    repo: { project: 'dfx', token: 'FROM_RECEIPT' } }) }],
            anomalies: [{ id: 101 }],
        });
        await artifact.submitIssue(pool, 11, {}, deps({
            createIssue: async (args) => { seen.token = args.token; return { issue_url: 'https://x/1' }; },
        }));
        expect(seen.token).toBe('TOKEN');
        expect(seen.token).not.toBe('FROM_RECEIPT');
    });

    test('仓库不在白名单 → 400，一个字都不提交', async () => {
        let called = false;
        const pool = makePool({
            artifacts: [{ id: 12, anomaly_id: 101, kind: 'issue', status: 'proposed',
                payload_json: JSON.stringify({ title: 't', body_md: 'b',
                    repo: { project: 'https://evil.example.com/a/b' } }) }],
            anomalies: [{ id: 101 }],
        });
        const r = await artifact.submitIssue(pool, 12, {}, deps({
            createIssue: async () => { called = true; return { issue_url: 'x' }; },
        }));
        expect(r.code).toBe('REPO_NOT_ALLOWED');
        expect(called).toBe(false);
        expect(pool.artifacts[0].status).toBe('proposed');
    });

    test('取不到凭据 → NO_CREDENTIAL，不改状态', async () => {
        const pool = seeded();
        const r = await artifact.submitIssue(pool, 10, {}, deps({
            credentialStore: { async withAuth() { return { error: '没有配置 token' }; } },
        }));
        expect(r.code).toBe('NO_CREDENTIAL');
        expect(pool.artifacts[0].status).toBe('proposed');
    });

    test('凭据里没有 token → NO_CREDENTIAL', async () => {
        const pool = seeded();
        const r = await artifact.submitIssue(pool, 10, {}, deps({
            credentialStore: { async withAuth() { return { url: 'https://git.example.com' }; } },
        }));
        expect(r.code).toBe('NO_CREDENTIAL');
    });

    test('GitLab 抛异常 → artifact=failed，保留 payload 供重试', async () => {
        const pool = seeded();
        const r = await artifact.submitIssue(pool, 10, {}, deps({
            createIssue: async () => { throw new Error('502 Bad Gateway'); },
        }));
        expect(r.code).toBe('SUBMIT_FAILED');
        expect(pool.artifacts[0].status).toBe('failed');
        expect(pool.artifacts[0].error_text).toContain('502');
        expect(pool.anomalies[0].lifecycle_state).toBe('needs_decision');
    });

    test('GitLab 返回但没有地址 → 也判失败（不能当成功）', async () => {
        const pool = seeded();
        const r = await artifact.submitIssue(pool, 10, {}, deps({
            createIssue: async () => ({}),
        }));
        expect(r.code).toBe('SUBMIT_FAILED');
        expect(pool.artifacts[0].status).toBe('failed');
    });

    test('已经提交过 → ALREADY_SUBMITTED，不重复提', async () => {
        const pool = makePool({
            artifacts: [{ id: 13, anomaly_id: 101, kind: 'issue', status: 'submitted',
                payload_json: JSON.stringify({ title: 't', body_md: 'b' }) }],
        });
        const r = await artifact.submitIssue(pool, 13, {}, deps());
        expect(r.code).toBe('ALREADY_SUBMITTED');
    });

    test('已丢弃 → 不能再提交', async () => {
        const pool = makePool({
            artifacts: [{ id: 14, anomaly_id: 101, kind: 'issue', status: 'discarded',
                payload_json: JSON.stringify({ title: 't', body_md: 'b' }) }],
        });
        expect((await artifact.submitIssue(pool, 14, {}, deps())).code).toBe('DISCARDED');
    });

    test('经验产物不能走 issue 提交', async () => {
        const pool = makePool({
            artifacts: [{ id: 15, anomaly_id: 101, kind: 'experience', status: 'proposed',
                payload_json: JSON.stringify({ title: 't', body_md: 'b' }) }],
        });
        expect((await artifact.submitIssue(pool, 15, {}, deps())).code).toBe('WRONG_KIND');
    });

    test('payload 缺 title → INCOMPLETE_PAYLOAD（老回执的补丁路径）', async () => {
        const pool = makePool({
            artifacts: [{ id: 16, anomaly_id: 101, kind: 'issue', status: 'proposed',
                payload_json: JSON.stringify({ body_md: '只有正文' }) }],
        });
        const r = await artifact.submitIssue(pool, 16, {}, deps());
        expect(r.code).toBe('INCOMPLETE_PAYLOAD');
    });

    test('产物不存在 → 404', async () => {
        const pool = seeded();
        const r = await artifact.submitIssue(pool, 999, {}, deps());
        expect(r.httpStatus).toBe(404);
    });
});

describe('anomaly_artifact · 采纳经验', () => {
    function expPool(over) {
        const st = {
            artifacts: (over.artifacts || []).map(a => Object.assign({}, a)),
            anomalies: (over.anomalies || []).map(a => Object.assign({}, a)),
            queries: [],
        };
        return {
            get artifacts() { return st.artifacts; },
            get anomalies() { return st.anomalies; },
            get queries() { return st.queries; },
            async query(sql, params = []) {
                const s = sql.replace(/\s+/g, ' ').trim();
                st.queries.push(s.slice(0, 60));
                if (/^SELECT id, anomaly_id, kind, status, payload_json FROM ops_anomaly_artifact WHERE id = \?/.test(s)) {
                    return [st.artifacts.filter(a => a.id === params[0])];
                }
                if (/^SELECT id, result_id, source_uuid, source_hash, machine_revision FROM testclaw_anomalies WHERE id = \?/.test(s)) {
                    return [st.anomalies.filter(a => a.id === params[0])];
                }
                if (/^UPDATE ops_anomaly_artifact SET status = 'submitted'/.test(s)) {
                    const a = st.artifacts.find(x => x.id === params[2]);
                    if (a) { a.status = 'submitted'; a.external_url = params[1]; }
                    return [{ affectedRows: a ? 1 : 0 }];
                }
                throw new Error(`未预期的 SQL: ${s.slice(0, 90)}`);
            },
        };
    }

    const EXP = {
        id: 40, anomaly_id: 101, kind: 'experience', status: 'proposed',
        payload_json: JSON.stringify({ title: '缺卷多因磁盘清理', body_md: '## 现象\n...' }),
    };
    const ANAM = [{ id: 101, result_id: 'res-1', source_uuid: 'u-1', source_hash: 'h', machine_revision: 1 }];

    test('采纳：建草稿 + artifact 落 submitted（不是 published）', async () => {
        const pool = expPool({ artifacts: [EXP], anomalies: ANAM });
        let inserted = null;
        const r = await artifact.adoptExperience(pool, 40, { by: 'u1' }, {
            insertDraft: async (_p, ctx) => { inserted = ctx; return { draftId: 77 }; },
        });
        expect(r.ok).toBe(true);
        expect(r.draftId).toBe(77);
        expect(inserted.content.title).toBe('缺卷多因磁盘清理');
        expect(inserted.content.source).toBe('artifact');
        // 草稿流水线发布完成前不能是 published——否则页面显示"已发布"但仓库里没有
        expect(pool.artifacts[0].status).toBe('submitted');
        expect(pool.artifacts[0].external_url).toBe('draft:77');
    });

    test('issue 产物不能采纳为经验', async () => {
        const pool = expPool({ artifacts: [Object.assign({}, EXP, { kind: 'issue' })], anomalies: ANAM });
        expect((await artifact.adoptExperience(pool, 40, {}, {})).code).toBe('WRONG_KIND');
    });

    test('已丢弃的不能采纳', async () => {
        const pool = expPool({ artifacts: [Object.assign({}, EXP, { status: 'discarded' })], anomalies: ANAM });
        expect((await artifact.adoptExperience(pool, 40, {}, {})).code).toBe('NOT_ADOPTABLE');
    });

    test('已采纳过的不能重复采纳（会生成第二份草稿）', async () => {
        const pool = expPool({ artifacts: [Object.assign({}, EXP, { status: 'submitted' })], anomalies: ANAM });
        expect((await artifact.adoptExperience(pool, 40, {}, {})).code).toBe('NOT_ADOPTABLE');
    });

    test('缺 title → INCOMPLETE_PAYLOAD', async () => {
        const pool = expPool({
            artifacts: [Object.assign({}, EXP, { payload_json: JSON.stringify({ body_md: 'x' }) })],
            anomalies: ANAM,
        });
        expect((await artifact.adoptExperience(pool, 40, {}, {})).code).toBe('INCOMPLETE_PAYLOAD');
    });

    test('产物不存在 → 404', async () => {
        const pool = expPool({ artifacts: [], anomalies: ANAM });
        expect((await artifact.adoptExperience(pool, 999, {}, {})).httpStatus).toBe(404);
    });

    test('默认实现写出的 canonical/hash 稳定（同内容同 hash）', async () => {
        const seen = [];
        const pool = {
            async query(sql, params) {
                const s = sql.replace(/\s+/g, ' ').trim();
                if (/^INSERT INTO anomaly_experience_draft/.test(s)) {
                    seen.push(params);
                    return [{ insertId: seen.length }];
                }
                throw new Error('unexpected ' + s.slice(0, 50));
            },
        };
        const ctx = (title) => ({ anomalyId: 1, content: { title, body_md: 'b', source: 'artifact' }, who: 'u' });
        await artifact.adoptExperience(
            Object.assign({}, pool, {
                async query(sql, params) {
                    const s = sql.replace(/\s+/g, ' ').trim();
                    if (/^SELECT id, anomaly_id, kind, status, payload_json/.test(s)) {
                        return [[{ id: 1, anomaly_id: 101, kind: 'experience', status: 'proposed',
                            payload_json: JSON.stringify({ title: 't', body_md: 'b' }) }]];
                    }
                    if (/^SELECT id, result_id, source_uuid/.test(s)) return [[{ id: 101 }]];
                    return pool.query(sql, params);
                },
            }), 1, { by: 'u' }, {});
        expect(seen.length).toBe(1);
        expect(seen[0][10]).toBeTruthy(); // content_hash（列序随产品演进：content_hash 现为第 11 个参数）
        expect(seen[0][10].length).toBe(64);
    });
});

describe('anomaly_artifact · 丢弃', () => {
    test('proposed 可以丢弃，行保留（审计）', async () => {
        const pool = makePool({
            artifacts: [{ id: 20, anomaly_id: 101, kind: 'issue', status: 'proposed' }],
        });
        const r = await artifact.discard(pool, 20, { by: 'u1' });
        expect(r.ok).toBe(true);
        expect(pool.artifacts[0].status).toBe('discarded');
        expect(pool.artifacts.length).toBe(1);
    });

    test('已提交的不能丢弃（不可逆的东西只能往前走）', async () => {
        const pool = makePool({
            artifacts: [{ id: 21, anomaly_id: 101, kind: 'issue', status: 'submitted' }],
        });
        expect((await artifact.discard(pool, 21, {})).code).toBe('ALREADY_OUT');
    });

    test('不存在的产物 → 404', async () => {
        const pool = makePool({});
        expect((await artifact.discard(pool, 404, {})).httpStatus).toBe(404);
    });
});

describe('anomaly_artifact · 列举', () => {
    test('按异常列，带解析后的 payload', async () => {
        const pool = makePool({
            artifacts: [{ id: 30, anomaly_id: 101, kind: 'issue', status: 'proposed',
                payload_json: JSON.stringify({ title: 't', body_md: 'b' }) }],
        });
        const list = await artifact.listForAnomaly(pool, 101);
        expect(list.length).toBe(1);
        expect(list[0].payload.title).toBe('t');
        expect(list[0].kind).toBe('issue');
    });

    test('批量按 anomaly_id 分组', async () => {
        const pool = makePool({
            artifacts: [
                { id: 31, anomaly_id: 101, kind: 'issue', status: 'proposed', payload_json: '{}' },
                { id: 32, anomaly_id: 102, kind: 'experience', status: 'proposed', payload_json: '{}' },
                { id: 33, anomaly_id: 101, kind: 'experience', status: 'submitted', payload_json: '{}' },
            ],
        });
        const map = await artifact.listForAnomalies(pool, [101, 102]);
        expect(map.get(101).length).toBe(2);
        expect(map.get(102).length).toBe(1);
        expect(map.get(103)).toBeUndefined();
    });

    test('空 id 列表不发查询', async () => {
        const pool = makePool({});
        const map = await artifact.listForAnomalies(pool, []);
        expect(map.size).toBe(0);
        expect(pool.queries.length).toBe(0);
    });

    test('排序放在应用层：不带 payload_json 进 SQL ORDER BY，按 id 倒序', async () => {
        const pool = makePool({
            artifacts: [
                { id: 11, anomaly_id: 101, kind: 'issue', status: 'proposed',
                    payload_json: JSON.stringify({ title: 'x', body_md: 'y'.repeat(5000) }) },
                { id: 12, anomaly_id: 102, kind: 'issue', status: 'proposed', payload_json: '{}' },
                { id: 13, anomaly_id: 101, kind: 'issue', status: 'proposed', payload_json: '{}' },
            ],
        });
        const one = await artifact.listForAnomaly(pool, 101);
        expect(one.map(x => x.id)).toEqual([13, 11]);
        const map = await artifact.listForAnomalies(pool, [101, 102]);
        expect(map.get(101).map(x => x.id)).toEqual([13, 11]);
        expect(map.get(102).map(x => x.id)).toEqual([12]);
    });

    test('DTO 带上仓库名称：命中白名单配置返回 name，否则退回 group/name', async () => {
        const config = require('../../config');
        const prev = config.loadGitlabConfig;
        config.loadGitlabConfig = () => ({
            gitlab: { base_url: 'https://git.example.com', project: 'ops/default' },
            issue_repos: [
                { name: 'DFX测试问题', project: '69746/dfx-issues' },
            ],
        });
        try {
            const pool = makePool({
                artifacts: [
                    { id: 41, anomaly_id: 101, kind: 'issue', status: 'proposed',
                        payload_json: JSON.stringify({ repo: { project: 'dfx-issues' } }) },
                    { id: 42, anomaly_id: 101, kind: 'issue', status: 'proposed',
                        payload_json: JSON.stringify({ repo: { project: 'https://git.sangfor.com/69746/dfx-issues' } }) },
                    { id: 43, anomaly_id: 101, kind: 'issue', status: 'proposed',
                        payload_json: JSON.stringify({ repo: { project: 'https://git.example.com/other/unknown' } }) },
                    { id: 44, anomaly_id: 101, kind: 'experience', status: 'proposed',
                        payload_json: JSON.stringify({ repo: { project: 'dfx-issues' } }) },
                ],
            });
            const list = await artifact.listForAnomaly(pool, 101);
            const byId = id => list.find(x => x.id === id);
            // 只给仓库短名时也能按 URL 最后一段匹配到配置名称
            expect(byId(41).repoName).toBe('DFX测试问题');
            expect(byId(42).repoName).toBe('DFX测试问题');
            // 匹配不到时退回 group/name，不展示整条 URL
            expect(byId(43).repoName).toBe('other/unknown');
            expect(byId(44).repoName).toBeNull();
        } finally {
            config.loadGitlabConfig = prev;
        }
    });
});

describe('anomaly_artifact · 状态常量', () => {
    test('五种状态与设计一致', () => {
        expect(artifact.STATUS).toEqual(['proposed', 'submitted', 'published', 'discarded', 'failed']);
    });

    test('只有 issue/experience 两种产物', () => {
        expect(artifact.KIND).toEqual(['issue', 'experience']);
    });
});

describe('updateDraft · 人直接改草稿', () => {
    const pool = rows => ({
        query: async (sql) => {
            if (/^SELECT id, anomaly_id, kind, status, payload_json/.test(sql.trim())) return [rows, []];
            return [{ affectedRows: 1 }, {}];
        },
    });
    const issueRow = payload => ([{
        id: 1, kind: 'issue', status: 'proposed', payload_json: JSON.stringify(payload),
    }]);

    test('proposed 草稿可以改标题和正文', async () => {
        const r = await artifact.updateDraft(
            pool([{ id: 1, status: 'proposed', payload_json: '{"title":"旧","body_md":"旧文"}' }]),
            1, { title: '新', body_md: '新文' });
        expect(r.ok).toBe(true);
        expect(r.payload.title).toBe('新');
        expect(r.payload.body_md).toBe('新文');
    });

    test('只改标题时正文原样保留', async () => {
        const r = await artifact.updateDraft(
            pool([{ id: 1, status: 'proposed', payload_json: '{"title":"旧","body_md":"保留"}' }]),
            1, { title: '新' });
        expect(r.payload.body_md).toBe('保留');
    });

    // 已提交的改了也不会同步到 GitLab，只会让页面和远端对不上
    test('非 proposed 且非 failed 拒绝改（409）', async () => {
        for (const st of ['submitted', 'published', 'discarded']) {
            const r = await artifact.updateDraft(
                pool([{ id: 1, status: st, payload_json: '{}' }]), 1, { title: 'x' });
            expect(r.ok).toBe(false);
            expect(r.code).toBe('NOT_PROPOSED');
        }
    });

    // 提交失败时 payload 已保留，允许再编辑后重试，否则只能另起新草稿
    test('failed 草稿可继续编辑', async () => {
        const r = await artifact.updateDraft(
            pool([{ id: 1, status: 'failed', payload_json: '{"title":"旧","body_md":"旧文"}' }]),
            1, { title: '修正后' });
        expect(r.ok).toBe(true);
        expect(r.payload.title).toBe('修正后');
        expect(r.payload.body_md).toBe('旧文');
    });

    test('草稿不存在 → NOT_FOUND', async () => {
        const r = await artifact.updateDraft(pool([]), 999, { title: 'x' });
        expect(r.code).toBe('NOT_FOUND');
    });

    test('没有任何字段 → NOTHING_TO_UPDATE，不去查库', async () => {
        let queried = false;
        const r = await artifact.updateDraft(
            { query: async () => { queried = true; return [[], []]; } }, 1, {});
        expect(r.code).toBe('NOTHING_TO_UPDATE');
        expect(queried).toBe(false);
    });

    test('issue 可以改标签：去空、去重，数组存回 payload', async () => {
        const r = await artifact.updateDraft(pool(issueRow({ title: 't' })), 1, {
            labels: ['  待排查 ', '', '性能', '待排查'],
        });
        expect(r.ok).toBe(true);
        expect(r.payload.labels).toEqual(['待排查', '性能']);
    });

    test('标签传空数组 = 清空', async () => {
        const r = await artifact.updateDraft(pool(issueRow({ title: 't', labels: ['旧'] })), 1,
            { labels: [] });
        expect(r.ok).toBe(true);
        expect(r.payload).not.toHaveProperty('labels');
    });

    test('仓库存成 {project}，与回执 payload 同形', async () => {
        const r = await artifact.updateDraft(pool(issueRow({ title: 't' })), 1,
            { repo: 'http://example.internal/00000/dfx-issues' });
        expect(r.payload.repo).toEqual({ project: 'http://example.internal/00000/dfx-issues' });
    });

    // 空字符串表示"用默认仓库"：删掉 payload.repo，提交时 resolveRepo 走默认分支
    test('仓库传空串 = 回默认仓库', async () => {
        const r = await artifact.updateDraft(
            pool(issueRow({ title: 't', repo: { project: 'x/y' } })), 1, { repo: '' });
        expect(r.ok).toBe(true);
        expect(r.payload).not.toHaveProperty('repo');
    });

    test('经验草稿不接受标签/仓库 → WRONG_KIND', async () => {
        const row = [{ id: 1, kind: 'experience', status: 'proposed', payload_json: '{}' }];
        for (const patch of [{ labels: ['x'] }, { repo: 'a/b' }]) {
            const r = await artifact.updateDraft(pool(row), 1, patch);
            expect(r.ok).toBe(false);
            expect(r.code).toBe('WRONG_KIND');
        }
    });

    test('只改标签/仓库，标题正文原样保留', async () => {
        const r = await artifact.updateDraft(
            pool(issueRow({ title: '原标题', body_md: '原正文' })), 1,
            { labels: ['性能'], repo: 'a/b' });
        expect(r.payload.title).toBe('原标题');
        expect(r.payload.body_md).toBe('原正文');
    });
});

describe('draftDigest · 下发前后一致性', () => {
    const base = { title: 'T', body_md: 'B', labels: ['bug'], repo: { project: 'g/p' } };

    test('只摘会被念进提示词的部分，不因键序变化而不同', () => {
        const reordered = { repo: { project: 'g/p' }, labels: ['bug'], body_md: 'B', title: 'T' };
        expect(artifact.draftDigest(base)).toBe(artifact.draftDigest(reordered));
    });

    test('标题/正文/labels/repo 任一变化都要能看出来', () => {
        const d = artifact.draftDigest(base);
        expect(artifact.draftDigest({ ...base, title: 'T2' })).not.toBe(d);
        expect(artifact.draftDigest({ ...base, body_md: 'B2' })).not.toBe(d);
        expect(artifact.draftDigest({ ...base, labels: ['bug', 'x'] })).not.toBe(d);
        expect(artifact.draftDigest({ ...base, repo: { project: 'g/q' } })).not.toBe(d);
    });

    test('payload 里的额外字段不进提示词，变化不算不一致（否则假告警）', () => {
        expect(artifact.draftDigest({ ...base, execution_machine: 'x' }))
            .toBe(artifact.draftDigest(base));
    });
});

describe('compareWithDispatched · 提交的是不是当前草稿', () => {
    function cmpPool(action, artifactRow) {
        return {
            async query(sql, params = []) {
                const s = sql.replace(/\s+/g, ' ').trim();
                if (/FROM ops_anomaly_action WHERE id = \?/.test(s)) return [[action].filter(Boolean)];
                if (/FROM ops_anomaly_artifact WHERE id = \?/.test(s)) return [[artifactRow].filter(Boolean)];
                return [[]];
            },
        };
    }

    test('没记下发摘要的老动作行 → 判不出，按一致处理', async () => {
        const r = await artifact.compareWithDispatched(cmpPool(
            { draft_digest: null, draft_snapshot_json: null }, null), { actionId: 1 });
        expect(r.changed).toBe(false);
    });

    test('下发后又改了正文 → changed，并带上两版标题和原因', async () => {
        const dispatched = { artifactId: 9, kind: 'issue', title: '旧标题', body_md: '旧正文', labels: [], repo: null };
        const r = await artifact.compareWithDispatched(cmpPool(
            { draft_digest: artifact.draftDigest(dispatched), draft_snapshot_json: JSON.stringify(dispatched) },
            { payload_json: JSON.stringify({ title: '新标题', body_md: '新正文' }), status: 'submitted' },
        ), { actionId: 1 });
        expect(r.changed).toBe(true);
        expect(r.artifactId).toBe(9);
        expect(r.dispatchedTitle).toBe('旧标题');
        expect(r.currentTitle).toBe('新标题');
        expect(r.reason).toMatch(/旧版/);
    });

    test('没改过 → changed=false', async () => {
        const p = { title: 'T', body_md: 'B', labels: [], repo: null };
        const r = await artifact.compareWithDispatched(cmpPool(
            { draft_digest: artifact.draftDigest(p), draft_snapshot_json: JSON.stringify({ artifactId: 9, ...p }) },
            { payload_json: JSON.stringify(p), status: 'submitted' },
        ), { actionId: 1 });
        expect(r.changed).toBe(false);
    });

    test('比对基准是下发快照里的草稿 id，不是动作行的 artifact_id', async () => {
        // 提交类动作的 artifact_id 本来就是 NULL（提交不产新草稿），
        // 拿它去查必然查不到，比对会永远"一致"——这个用例锁住这一点。
        const p = { title: 'T', body_md: 'B', labels: [], repo: null };
        const seen = [];
        const pool = {
            async query(sql, params = []) {
                const s = sql.replace(/\s+/g, ' ').trim();
                if (/FROM ops_anomaly_action/.test(s)) {
                    return [[{ draft_digest: artifact.draftDigest(p),
                        draft_snapshot_json: JSON.stringify({ artifactId: 42, ...p }) }]];
                }
                if (/FROM ops_anomaly_artifact/.test(s)) {
                    seen.push(params[0]);
                    return [[{ payload_json: JSON.stringify({ ...p, body_md: '改了' }) }]];
                }
                return [[]];
            },
        };
        const r = await artifact.compareWithDispatched(pool, { actionId: 7 });
        expect(seen).toEqual([42]);
        expect(r.changed).toBe(true);
    });
});
