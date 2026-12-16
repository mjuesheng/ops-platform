'use strict';

const request = require('supertest');
const express = require('express');
const crypto = require('crypto');

jest.mock('../../Service/export_service', () => ({
  opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
  hardwareDb: { pool: null },
}));

jest.mock('../../config', () => ({
  getApiPort: () => 8099,
  setDebugMode: jest.fn(),
  getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'test' }),
}));

jest.mock('../../Service/api_server/modules/auth', () => ({
  getCurrentUser: jest.fn(() => ({ name: 'reviewer-1', username: 'reviewer-1' })),
}));

const experienceDraft = require('../../Service/dfx_platform/experience_draft');

/** 构造一个行为可控的 mock pool（按 SQL 片段返回）。 */
function makePool() {
    const state = { draft: null, action: null, receipts: [] };
    const conn = {
        query: jest.fn(async (sql, params) => {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (/FROM testclaw_anomalies WHERE id = \? FOR UPDATE/.test(s)) {
                return [[{ id: params[0], feedback_version: 0, source_hash: 'h1',
                           machine_revision: 1, result_id: 'r1', source_uuid: null }], []];
            }
            if (/FROM testclaw_anomalies WHERE id = \?/.test(s)) {
                return [[{ id: params[0], source_hash: 'h1', machine_revision: 1,
                           result_id: 'r1', source_uuid: null, feedback_version: 0 }], []];
            }
            if (/UPDATE testclaw_anomalies SET/.test(s)) return [{ affectedRows: 1 }];
            if (/INSERT INTO anomaly_feedback_event/.test(s)) return [{ insertId: 1 }];
            if (/INSERT INTO ops_ai_action/.test(s)) return [{ insertId: 1 }];
            if (/INSERT INTO anomaly_experience_draft/.test(s)) { state.draft = { id: 7 }; return [{ insertId: 7 }]; }
            // render 入队：business_key 幂等查询
            if (/SELECT id, status FROM ops_ai_action WHERE business_key = \? LIMIT 1/.test(s)) {
                return [state.dupeAction ? [state.dupeAction] : [], []];
            }
            if (/UPDATE ops_ai_action SET draft_id/.test(s)) return [{ affectedRows: 1 }];
            if (/SELECT \* FROM ops_ai_action WHERE id = \? FOR UPDATE/.test(s)) {
                return [[state.action ? { ...state.action } : null].filter(Boolean), []];
            }
            if (/FROM ops_ai_action WHERE id = \?/.test(s)) {
                return [[state.action ? { ...state.action } : null].filter(Boolean), []];
            }
            if (/UPDATE ops_ai_action SET/.test(s)) return [{ affectedRows: 1 }];
            if (/SELECT \* FROM anomaly_experience_draft WHERE id = \? FOR UPDATE/.test(s)) {
                return [[state.draft ? { ...state.draft } : null].filter(Boolean), []];
            }
            if (/SELECT \* FROM anomaly_experience_draft WHERE id = \?/.test(s)) {
                return [[state.draft ? { ...state.draft } : null].filter(Boolean), []];
            }
            if (/UPDATE anomaly_experience_draft SET/.test(s)) {
                state.lastDraftUpdate = { sql: s, params };
                return [{ affectedRows: 1 }];
            }
            // claim 经验 bundle 附加物：按草案列投影
            if (/SELECT approved_bundle_bytes, approved_bundle_hash, approved_hash/.test(s)) {
                const d = state.draft;
                return [[d ? { approved_bundle_bytes: d.approved_bundle_bytes || null,
                               approved_bundle_hash: d.approved_bundle_hash || null,
                               approved_hash: d.approved_hash || null } : null].filter(Boolean), []];
            }
            if (/INSERT INTO ops_action_receipt/.test(s)) return [{ insertId: 1 }];
            if (/FROM ops_action_receipt/.test(s)) return [state.receipts, []];
            return [[], []];
        }),
        beginTransaction: jest.fn().mockResolvedValue(),
        commit: jest.fn().mockResolvedValue(),
        rollback: jest.fn().mockResolvedValue(),
        release: jest.fn(),
    };
    return {
        _state: state,
        getConnection: jest.fn().mockResolvedValue(conn),
        query: conn.query,
        _conn: conn,
    };
}

/** 设置当前动作（用于 W01/W02/W03）。 */
function setAction(pool, over = {}) {
    pool._state.action = Object.assign({
        id: 'act-1', action_type: 'render_experience', draft_id: 7, draft_version: 1,
        status: 'queued', execution_mode: 'execute', attempt_no: 0, input_hash: 'ih1',
        claim_request_id: null, lease_owner: null, lease_expires_at: null,
        input_json: '{}', experience_id: 'exp:7',
    }, over);
}

describe('experience_draft 模块', () => {
    let app, pool;

    beforeAll(() => {
        app = express();
        app.use(express.json());
        pool = makePool();
        experienceDraft.init(pool, { info: jest.fn(), error: jest.fn() });
        app.use(experienceDraft.router);
    });

    beforeEach(() => {
        jest.clearAllMocks();
        pool._state.draft = null;
        pool._state.action = null;
        pool._state.dupeAction = null;
        pool._state.lastDraftUpdate = null;
    });

    describe('A07 审核门禁（T16：AI 伪造批准被拒）', () => {
        test('生产登录未就绪 → 403 REVIEW_AUTH_NOT_READY（不让 AI 代批）', async () => {
            delete process.env.OPS_REVIEW_AUTH_READY;
            pool._state.draft = { id: 7, draft_version: 1, rendered_version: 1,
                                  render_status: 'ready', experience_id: 'exp:7' };
            const res = await request(app)
                .post('/api/testclaw/experience-drafts/7/review')
                .send({ decision: 'approve' });
            expect(res.status).toBe(403);
            expect(res.body.error).toBe('REVIEW_AUTH_NOT_READY');
        });

        test('渲染未就绪 → 409 RENDER_NOT_READY', async () => {
            process.env.OPS_REVIEW_AUTH_READY = '1';
            pool._state.draft = { id: 7, draft_version: 2, rendered_version: 1,
                                  render_status: 'ready', experience_id: 'exp:7' };
            const res = await request(app)
                .post('/api/testclaw/experience-drafts/7/review')
                .send({ decision: 'approve' });
            expect(res.status).toBe(409);
            expect(res.body.error).toBe('RENDER_NOT_READY');
            delete process.env.OPS_REVIEW_AUTH_READY;
        });
    });

    describe('A06b 渲染入队', () => {
        test('内容缺失 → 409 DRAFT_CONTENT_MISSING', async () => {
            pool._state.draft = { id: 7, draft_version: 1, render_status: 'pending' };
            const res = await request(app)
                .post('/api/testclaw/experience-drafts/7/render').send({});
            expect(res.status).toBe(409);
            expect(res.body.error).toBe('DRAFT_CONTENT_MISSING');
        });

        test('已就绪同版本 → 幂等返回，不重复渲染', async () => {
            pool._state.draft = { id: 7, draft_version: 1, render_status: 'ready',
                                  rendered_version: 1, draft_content_json: '{}' };
            const res = await request(app)
                .post('/api/testclaw/experience-drafts/7/render').send({});
            expect(res.status).toBe(200);
            expect(res.body.idempotent).toBe(true);
        });

        test('有内容未就绪 → 202 建渲染动作', async () => {
            pool._state.draft = { id: 7, draft_version: 1, render_status: 'pending',
                                  draft_content_json: '{"experience_kind":"simple"}' };
            pool._state.dupeAction = null;
            const res = await request(app)
                .post('/api/testclaw/experience-drafts/7/render').send({});
            expect(res.status).toBe(202);
            expect(res.body.status).toBe('rendering');
            expect(res.body.action_id).toBeTruthy();
        });

        test('同版本已存在动作 → 202 幂等', async () => {
            pool._state.draft = { id: 7, draft_version: 1, render_status: 'running',
                                  draft_content_json: '{}' };
            pool._state.dupeAction = { id: 'act-existing', status: 'queued' };
            const res = await request(app)
                .post('/api/testclaw/experience-drafts/7/render').send({});
            expect(res.status).toBe(202);
            expect(res.body.idempotent).toBe(true);
            expect(res.body.action_id).toBe('act-existing');
        });
    });

    describe('W01 领取（T17/T20）', () => {
        test('同 claim_request_id+owner → 同租约', async () => {
            setAction(pool, { lease_owner: 'w1', claim_request_id: 'c1', attempt_no: 1,
                              status: 'running' });
            const res = await request(app).post('/api/testclaw/actions/act-1/claim')
                .send({ claim_request_id: 'c1', worker_id: 'w1', mode: 'execute' });
            expect(res.status).toBe(200);
            expect(res.body.action_id).toBe('act-1');
        });

        test('他人持租未过期 → 409 ACTION_ALREADY_CLAIMED', async () => {
            setAction(pool, { lease_owner: 'other', claim_request_id: 'cx',
                              lease_expires_at: new Date(Date.now() + 600000), status: 'running' });
            const res = await request(app).post('/api/testclaw/actions/act-1/claim')
                .send({ claim_request_id: 'c2', worker_id: 'w2', mode: 'execute' });
            expect(res.status).toBe(409);
            expect(res.body.error).toBe('ACTION_ALREADY_CLAIMED');
        });

        test('客户端不得把 reconcile 改回 execute → 409 MODE_MISMATCH', async () => {
            setAction(pool, { execution_mode: 'reconcile', status: 'reconciling' });
            const res = await request(app).post('/api/testclaw/actions/act-1/claim')
                .send({ claim_request_id: 'c3', worker_id: 'w3', mode: 'execute' });
            expect(res.status).toBe(409);
            expect(res.body.error).toBe('MODE_MISMATCH');
        });
    });

    describe('W02 心跳冲突', () => {
        test('attempt 不符 → 409 ATTEMPT_MISMATCH', async () => {
            setAction(pool, { attempt_no: 2 });
            const res = await request(app).post('/api/testclaw/actions/act-1/heartbeat')
                .send({ attempt_no: 9 });
            expect(res.status).toBe(409);
            expect(res.body.error).toBe('ATTEMPT_MISMATCH');
        });
    });

    describe('W03 render 固定原字节（T35）', () => {
        test('markdown_hash 与字节不符 → 拒绝', async () => {
            setAction(pool, { attempt_no: 1, input_hash: 'ih1', action_type: 'render_experience' });
            const md = Buffer.from('# t\n', 'utf8');
            const res = await request(app).post('/api/testclaw/actions/act-1/result')
                .send({
                    attempt_no: 1, input_hash: 'ih1', status: 'succeeded',
                    result: {
                        markdown_bytes_base64: md.toString('base64'),
                        markdown_hash: 'deadbeef'.repeat(8), // 错
                        renderer_version: 'experience-renderer.1',
                    },
                });
            // applySuccess 抛 RENDER_HASH_MISMATCH → 显式 409 拒绝（不塌成 500）
            expect(res.status).toBe(409);
            expect(res.body.error).toBe('RENDER_HASH_MISMATCH');
        });

        test('hash 一致 → 存原字节', async () => {
            setAction(pool, { attempt_no: 1, input_hash: 'ih1', action_type: 'render_experience' });
            const md = Buffer.from('# t\n', 'utf8');
            const h = crypto.createHash('sha256').update(md).digest('hex');
            const res = await request(app).post('/api/testclaw/actions/act-1/result')
                .send({
                    attempt_no: 1, input_hash: 'ih1', status: 'succeeded',
                    result: { markdown_bytes_base64: md.toString('base64'), markdown_hash: h,
                              renderer_version: 'experience-renderer.1' },
                });
            expect(res.status).toBe(200);
            expect(res.body.accepted_status).toBe('succeeded');
        });
    });

    /**
     * P6：`developer_outcome` / `root_cause_status` / `feedback_state` 停写。
     *
     * 这三列全仓零读取——写了没有任何人看，只让同一件事有第二个真相。
     * 事件本身照常落 `anomaly_feedback_event`（审计价值还在），
     * `issue_url` 继续写（它是闭环证据，`lifecycle.isClosed` 会读）。
     */
    describe('P6 死字段停写', () => {
        function spyUpdates(p) {
            const seen = [];
            const orig = p._conn.query;
            p._conn.query = jest.fn(async (sql, params) => {
                const s = String(sql).replace(/\s+/g, ' ').trim();
                if (/^UPDATE testclaw_anomalies SET/.test(s)) seen.push(s);
                return orig(sql, params);
            });
            return seen;
        }

        const cases = [
            ['record_developer_outcome', { developer_outcome: 'product_bug' }],
            ['revise_outcome', { developer_outcome: 'env_issue' }],
            ['record_root_cause', { root_cause_status: 'confirmed' }],
            ['defer', {}],
            ['explain', {}],
        ];

        test.each(cases)('%s 事件不再写三列', async (type, payload) => {
            const seen = spyUpdates(pool);
            const res = await request(app)
                .post('/api/testclaw/anomalies/101/feedback-events')
                .send({ event_type: type, payload });
            expect(res.status).toBeLessThan(400);
            const upd = seen.filter(s => /UPDATE testclaw_anomalies/.test(s));
            for (const s of upd) {
                expect(s).not.toMatch(/developer_outcome/);
                expect(s).not.toMatch(/root_cause_status/);
                expect(s).not.toMatch(/feedback_state/);
            }
        });

        test('link_issue 仍然写 issue_url（闭环证据不能停）', async () => {
            const seen = spyUpdates(pool);
            await request(app)
                .post('/api/testclaw/anomalies/101/feedback-events')
                .send({ event_type: 'link_issue', payload: { issue_url: 'https://git/x/-/issues/9' } });
            const upd = seen.find(s => /UPDATE testclaw_anomalies/.test(s));
            expect(upd).toBeTruthy();
            expect(upd).toContain('issue_url');
        });
    });

    describe('A05 允许动作（状态机）', () => {
        test('approved 只允许 publish', () => {
            expect(experienceDraft.allowedActions({ status: 'approved' })).toEqual(['publish']);
        });
        test('draft 允许 edit/review', () => {
            expect(experienceDraft.allowedActions({ status: 'draft' })).toEqual(['edit', 'review']);
        });
    });

    /**
     * 经验发布后的闭环（P4）。
     *
     * 发布是外部 worker 干的，平台只在结果回报里知道"真的进去了"。
     * 所以回写 `anomaly.experience_id` + 把 artifact 推到 `published`
     * 必须发生在这里，而不是 publish 路由（那边只代表请求发出去了）。
     */
    describe('K04 经验发布成功 → 异常闭环', () => {
        function seedPublish(p, draftAnomalyId) {
            p._state.action = {
                id: 'act-9', action_type: 'publish_experience', draft_id: 7,
                attempt_no: 1, input_hash: 'ih9', status: 'running',
                input_json: '{}', experience_id: 'exp:7',
            };
            p._state.draft = { id: 7, status: 'approved', draft_version: 2,
                anomaly_id: draftAnomalyId, experience_id: 'exp:7' };
        }

        /** 在原 query 前插一层观察，只改接 draft→anomaly 的查询。 */
        function spyQuery(p, extra) {
            const seen = [];
            const orig = p._conn.query;
            p._conn.query = jest.fn(async (sql, params) => {
                const s = String(sql).replace(/\s+/g, ' ').trim();
                seen.push({ s, params });
                const hit = extra && extra(s);
                if (hit) return hit;
                return orig(sql, params);
            });
            return seen;
        }

        const mapDraft = (s) => (/^SELECT anomaly_id FROM anomaly_experience_draft WHERE id = \? LIMIT 1/.test(s)
            ? [[{ anomaly_id: 101 }]] : null);

        test('带 experience_id → 写 done + experience_id，artifact 推 published', async () => {
            seedPublish(pool, 101);
            const seen = spyQuery(pool, mapDraft);

            const res = await request(app).post('/api/testclaw/actions/act-9/result')
                .send({ attempt_no: 1, input_hash: 'ih9', status: 'succeeded',
                        result: { experience_id: 'exp_vstone_42', knowledge_revision: 'kr1' } });
            expect(res.status).toBe(200);

            const upd = seen.find(q => /^UPDATE testclaw_anomalies SET lifecycle_state = \?/.test(q.s));
            expect(upd).toBeTruthy();
            expect(upd.s).toContain('done_reason');
            expect(upd.s).toContain('experience_id = ?');
            expect(upd.params).toContain('done');
            expect(upd.params).toContain('experience_published');
            expect(upd.params).toContain('exp_vstone_42');
            expect(upd.params).toContain(101);

            const art = seen.find(q => /^UPDATE ops_anomaly_artifact SET status = 'published'/.test(q.s));
            expect(art).toBeTruthy();
            expect(art.params).toContain('exp_vstone_42');
        });

        test('没有 experience_id → 不闭环（没有证据的 done 是假完成）', async () => {
            seedPublish(pool, 101);
            const seen = spyQuery(pool, mapDraft);
            // act.experience_id='exp:7' 是草稿占位，不是经验库真 id，不能被当成证据
            const res = await request(app).post('/api/testclaw/actions/act-9/result')
                .send({ attempt_no: 1, input_hash: 'ih9', status: 'succeeded', result: {} });
            expect(res.status).toBe(200);
            expect(seen.some(q => /^UPDATE testclaw_anomalies SET lifecycle_state = \?/.test(q.s))).toBe(false);
        });

        test('闭环阶段抛异常 → 不影响发布回报（经验真的进仓库了，不该回滚）', async () => {
            seedPublish(pool, 101);
            spyQuery(pool, (s) => {
                if (/^SELECT anomaly_id FROM anomaly_experience_draft WHERE id = \? LIMIT 1/.test(s)) {
                    throw new Error('boom');
                }
                return null;
            });
            const res = await request(app).post('/api/testclaw/actions/act-9/result')
                .send({ attempt_no: 1, input_hash: 'ih9', status: 'succeeded',
                        result: { experience_id: 'exp_x' } });
            expect(res.status).toBe(200);
        });
    });

    describe('K03 批准封存 approved-bundle.v2（P05 补）', () => {
        const readyDraft = (over = {}) => Object.assign({
            id: 7, draft_version: 2, draft_version_before: 1, rendered_version: 2,
            render_status: 'ready', experience_id: 'exp:7', operation: 'create',
            canonical_content: Buffer.from('{"a":1}', 'utf8'),
            content_hash: 'c'.repeat(64),
            markdown_bytes: Buffer.from('# md\n', 'utf8'),
            markdown_hash: 'm'.repeat(64),
            renderer_version: 'experience-renderer.1',
            renderer_artifact_hash: 'r'.repeat(64),
            verification_required: 1, verification_plan_bytes: Buffer.from('plan', 'utf8'),
            verification_plan_hash: 'v'.repeat(64), plan_compiler_version: 'vpc.1',
            plan_compiler_artifact_hash: 'p'.repeat(64),
            source_hash: 's'.repeat(64), source_machine_revision: 2, source_feedback_version: 1,
            expected_base_knowledge_revision: 'kr_x', target_experience_id: null,
        }, over);

        test('批准 → 写 approved_bundle_bytes/hash，响应带 bundle hash', async () => {
            process.env.OPS_REVIEW_AUTH_READY = '1';
            pool._state.draft = readyDraft();
            const res = await request(app)
                .post('/api/testclaw/experience-drafts/7/review')
                .send({ decision: 'approve' });
            expect(res.status).toBe(200);
            expect(res.body.status).toBe('approved');
            expect(res.body.approved_bundle_hash).toMatch(/^[0-9a-f]{64}$/);

            // UPDATE 写入 approved_bundle_bytes/hash
            const up = pool._state.lastDraftUpdate;
            expect(up).toBeTruthy();
            expect(up.sql).toMatch(/approved_bundle_bytes = \?, approved_bundle_hash = \?/);
            const bytes = up.params.find((p) => Buffer.isBuffer(p));
            expect(bytes).toBeTruthy();
            const bundle = JSON.parse(bytes.toString('utf8'));
            expect(bundle.schema_version).toBe('approved-bundle.v2');
            expect(bundle.content.draft_version).toBe(2);
            expect(bundle.content.markdown_hash).toBe('m'.repeat(64));
            expect(bundle.content.expected_code_revision).toBeNull();  // P-D 前留空
            expect(bundle.content.target_experience_id).toBeNull();
            expect(bundle.approval.reviewer_subject).toBe('reviewer-1');
            expect(bundle.approval.approval_origin).toBe('local');    // 无批准记录
            expect(bundle.required_targets).toEqual([]);              // 首版无 target
            expect(bundle.target_expectations).toEqual([]);
            // 声明 hash == sha256(规范字节)
            const hash = crypto.createHash('sha256').update(bytes).digest('hex');
            expect(res.body.approved_bundle_hash).toBe(hash);
            delete process.env.OPS_REVIEW_AUTH_READY;
        });

        test('有批准记录 → approval_origin=cop', async () => {
            process.env.OPS_REVIEW_AUTH_READY = '1';
            pool._state.draft = readyDraft();
            await request(app).post('/api/testclaw/experience-drafts/7/review')
                .send({ decision: 'approve', approval_record_id: 'rec-9' });
            const up = pool._state.lastDraftUpdate;
            const bundle = JSON.parse(up.params.find((p) => Buffer.isBuffer(p)).toString('utf8'));
            expect(bundle.approval.approval_origin).toBe('cop');
            expect(bundle.approval.approval_record_id).toBe('rec-9');
            delete process.env.OPS_REVIEW_AUTH_READY;
        });

        test('发布动作 claim → 回传三字段，hash 与封存自洽', async () => {
            const bundle = { schema_version: 'approved-bundle.v2', content: {}, approval: {},
                             required_targets: [], target_expectations: [] };
            const bytes = Buffer.from(JSON.stringify(bundle), 'utf8');
            const bh = crypto.createHash('sha256').update(bytes).digest('hex');
            pool._state.draft = { id: 7, approved_bundle_bytes: bytes,
                                  approved_bundle_hash: bh, approved_hash: 'a'.repeat(64) };
            setAction(pool, { action_type: 'publish_experience', draft_id: 7,
                              claim_request_id: 'c1', lease_owner: 'w1', attempt_no: 1,
                              status: 'running' });
            const res = await request(app).post('/api/testclaw/actions/act-1/claim')
                .send({ claim_request_id: 'c1', worker_id: 'w1', mode: 'execute' });
            expect(res.status).toBe(200);
            expect(res.body.approval_bundle_hash).toBe(bh);
            expect(res.body.approved_content_hash).toBe('a'.repeat(64));
            const rt = Buffer.from(res.body.approved_bundle_base64, 'base64');
            expect(crypto.createHash('sha256').update(rt).digest('hex')).toBe(bh);
        });

        test('未封存（bytes 空）→ 不下发三字段（不返回恒 null 键）', async () => {
            pool._state.draft = { id: 7, approved_bundle_bytes: null,
                                  approved_bundle_hash: null, approved_hash: null };
            setAction(pool, { action_type: 'publish_experience', draft_id: 7,
                              claim_request_id: 'c1', lease_owner: 'w1', attempt_no: 1,
                              status: 'running' });
            const res = await request(app).post('/api/testclaw/actions/act-1/claim')
                .send({ claim_request_id: 'c1', worker_id: 'w1', mode: 'execute' });
            expect(res.status).toBe(200);
            expect(res.body.approved_bundle_base64).toBeUndefined();
            expect(res.body.approval_bundle_hash).toBeUndefined();
        });

        test('render_experience claim → 不含经验 bundle 三字段（只 publish 生效）', async () => {
            pool._state.draft = { id: 7, approved_bundle_bytes: Buffer.from('x'),
                                  approved_bundle_hash: 'h'.repeat(64), approved_hash: 'a'.repeat(64) };
            setAction(pool, { action_type: 'render_experience', draft_id: 7,
                              claim_request_id: 'c1', lease_owner: 'w1', attempt_no: 1,
                              status: 'running' });
            const res = await request(app).post('/api/testclaw/actions/act-1/claim')
                .send({ claim_request_id: 'c1', worker_id: 'w1', mode: 'execute' });
            expect(res.status).toBe(200);
            expect(res.body.approved_bundle_base64).toBeUndefined();
        });

        test('产品动作 claim → 不含经验 bundle 三字段（隔离）', async () => {
            pool._state.draft = { id: 7, approved_bundle_bytes: Buffer.from('x'),
                                  approved_bundle_hash: 'h'.repeat(64), approved_hash: 'a'.repeat(64) };
            setAction(pool, { action_type: 'publish_product_knowledge', draft_id: null,
                              product_knowledge_draft_id: 3,
                              claim_request_id: 'c1', lease_owner: 'w1', attempt_no: 1,
                              status: 'running' });
            const res = await request(app).post('/api/testclaw/actions/act-1/claim')
                .send({ claim_request_id: 'c1', worker_id: 'w1', mode: 'execute' });
            expect(res.status).toBe(200);
            expect(res.body.approved_bundle_base64).toBeUndefined();
            expect(res.body.approval_bundle_hash).toBeUndefined();
        });
    });
});
