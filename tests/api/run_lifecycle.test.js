'use strict';

/**
 * P-D / 7.9：run 生命周期与恢复（R01/R02/R03/Q01）。
 * 覆盖 T77-T88：序号幂等/冲突/旧序号只审计、heartbeat 不入序号域、终态后迟到只审计、
 * claim 幂等与其他 owner 冲突、Q01 原请求回执。
 */
const request = require('supertest');
const express = require('express');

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

const runLifecycle = require('../../Service/dfx_platform/run_lifecycle');

function makePool() {
    const state = { row: null, events: [] };
    const conn = {
        query: jest.fn(async (sql, params) => {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (/FROM testclaw_results_new WHERE run_execution_id = \? FOR UPDATE/.test(s)) {
                return [[state.row ? { ...state.row } : null].filter(Boolean), []];
            }
            if (/FROM ops_run_event WHERE run_execution_id = \? AND execution_epoch = \? AND status_seq = \?/.test(s)) {
                const e = state.events.find(x => x.status_seq === params[2]);
                return [e ? [{ event_hash: e.event_hash, body: e.body }] : [], []];
            }
            if (/INSERT INTO ops_run_event/.test(s)) {
                state.events.push({ status_seq: params[4], event_hash: params[6], body: params[7] });
                return [{ insertId: state.events.length }];
            }
            if (/UPDATE testclaw_results_new SET/.test(s)) {
                if (state.row) {
                    if (/run_status_seq = \?/.test(s)) {
                        state.row.run_status_seq = params[0];
                        state.row.run_state = params[1];
                    }
                    if (/run_owner_ref = \?/.test(s)) {
                        state.row.run_claim_request_id = params[0];
                        state.row.run_owner_ref = params[1];
                        state.row.run_input_hash = params[2];
                        state.row.run_state = 'running';
                    }
                    if (/last_runtime_contact_at = \? WHERE run_execution_id = \?/.test(s) && !/run_status_seq/.test(s)) {
                        state.row.last_runtime_contact_at = params[0];
                    }
                }
                return [{ affectedRows: 1 }];
            }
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
        query: async (sql, params) => {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (/FROM testclaw_results_new\s+WHERE target_id/.test(s)) {
                return [state.row ? [{ result_id: state.row.result_id, run_execution_id: state.row.run_execution_id,
                    execution_epoch: state.row.execution_epoch, target_id: state.row.target_id,
                    run_state: state.row.run_state, stage: state.row.stage,
                    run_status_seq: state.row.run_status_seq, run_owner_ref: state.row.run_owner_ref }] : [], []];
            }
            if (/FROM ops_ai_action WHERE idempotency_key/.test(s)) {
                return [[{ id: 'act-1', action_type: 'render_experience', status: 'succeeded',
                           draft_id: 3, input_hash: 'ih', requested_by: 'reviewer-1' }], []];
            }
            return [[], []];
        },
        _conn: conn,
    };
}

function setRow(pool, over = {}) {
    pool._state.row = Object.assign({
        result_id: 'run-1', run_execution_id: 'run-1', execution_epoch: 0,
        target_id: 'tgt-1', run_state: 'queued', stage: null, run_status_seq: 0,
        run_claim_request_id: null, run_owner_ref: null, run_input_hash: null,
        last_runtime_contact_at: null, last_progress_at: null,
    }, over);
}

const SVC = { 'x-ops-service': 'ops-runner' };

describe('run_lifecycle 模块', () => {
    let app, pool;

    beforeAll(() => {
        app = express();
        app.use(express.json());
        pool = makePool();
        runLifecycle.init(pool, { info: jest.fn(), error: jest.fn() });
        app.use(runLifecycle.router);
    });

    beforeEach(() => {
        jest.clearAllMocks();
        pool._state.row = null;
        pool._state.events = [];
        process.env.OPS_SERVICE_ALLOWLIST = 'ops-runner,ops-diagnose';
    });

    describe('R01 run-status 里程碑', () => {
        test('缺 run_id → 400', async () => {
            const r = await request(app).post('/api/testclaw/run-status').set(SVC)
                .send({ source_run_id: 'x', event_kind: 'accepted', status_seq: 1 });
            expect(r.status).toBe(400);
            expect(r.body.error).toBe('MISSING_RUN_ID');
        });

        test('缺 source_task_id/source_run_id → 400', async () => {
            const r = await request(app).post('/api/testclaw/run-status').set(SVC)
                .send({ run_execution_id: 'run-1', event_kind: 'accepted', status_seq: 1 });
            expect(r.status).toBe(400);
            expect(r.body.error).toBe('MISSING_SOURCE_ID');
        });

        test('epoch 不符 → 409 EPOCH_MISMATCH', async () => {
            setRow(pool, { execution_epoch: 2 });
            const r = await request(app).post('/api/testclaw/run-status').set(SVC)
                .send({ run_execution_id: 'run-1', execution_epoch: 1, source_run_id: 'run-1',
                        event_kind: 'accepted', status_seq: 1 });
            expect(r.status).toBe(409);
            expect(r.body.error).toBe('EPOCH_MISMATCH');
        });

        test('target 不符 → 403', async () => {
            setRow(pool);
            const r = await request(app).post('/api/testclaw/run-status').set(SVC)
                .send({ run_execution_id: 'run-1', execution_epoch: 0, target_id: 'other',
                        source_run_id: 'run-1', event_kind: 'accepted', status_seq: 1 });
            expect(r.status).toBe(403);
        });

        test('新里程碑 → 接受并投影', async () => {
            setRow(pool, { run_state: 'running' });
            const r = await request(app).post('/api/testclaw/run-status').set(SVC)
                .send({ run_execution_id: 'run-1', execution_epoch: 0, target_id: 'tgt-1',
                        source_run_id: 'run-1', event_kind: 'stage_started', status_seq: 1,
                        run_state: 'running', stage: 'all_check' });
            expect(r.status).toBe(200);
            expect(r.body.status_seq).toBe(1);
            expect(r.body.run_state).toBe('running');
        });

        test('同序号同正文 → 幂等；同序号异正文 → 409 SEQ_CONFLICT', async () => {
            setRow(pool, { run_state: 'running' });
            await request(app).post('/api/testclaw/run-status').set(SVC)
                .send({ run_execution_id: 'run-1', execution_epoch: 0, source_run_id: 'run-1',
                        event_kind: 'checkpoint', status_seq: 2, run_state: 'checkpointing', stage: 'match' });
            const idem = await request(app).post('/api/testclaw/run-status').set(SVC)
                .send({ run_execution_id: 'run-1', execution_epoch: 0, source_run_id: 'run-1',
                        event_kind: 'checkpoint', status_seq: 2, run_state: 'checkpointing', stage: 'match' });
            expect(idem.body.idempotent).toBe(true);
            const conf = await request(app).post('/api/testclaw/run-status').set(SVC)
                .send({ run_execution_id: 'run-1', execution_epoch: 0, source_run_id: 'run-1',
                        event_kind: 'checkpoint', status_seq: 2, run_state: 'running', stage: 'verify' });
            expect(conf.status).toBe(409);
            expect(conf.body.error).toBe('SEQ_CONFLICT');
        });

        test('终态后迟到里程碑 → 只审计不覆盖', async () => {
            setRow(pool, { run_state: 'completed', run_status_seq: 3 });
            const r = await request(app).post('/api/testclaw/run-status').set(SVC)
                .send({ run_execution_id: 'run-1', execution_epoch: 0, source_run_id: 'run-1',
                        event_kind: 'checkpoint', status_seq: 5, run_state: 'running', stage: 'diagnose' });
            expect(r.status).toBe(200);
            expect(r.body.audited_only).toBe(true);
            expect(r.body.run_state).toBe('completed');
        });

        test('heartbeat → 不进序号域、返回 request_id', async () => {
            setRow(pool, { run_state: 'running', run_status_seq: 3 });
            const r = await request(app).post('/api/testclaw/run-status').set(SVC)
                .send({ run_execution_id: 'run-1', source_run_id: 'run-1',
                        event_kind: 'heartbeat', heartbeat_request_id: 'hb-9',
                        observed_at: '2026-10-15 07:10:30' });
            expect(r.status).toBe(200);
            expect(r.body.request_id).toBe('hb-9');
            expect(pool._state.events.length).toBe(0);
        });
    });

    describe('R02 拉取', () => {
        test('返回本目标 run', async () => {
            setRow(pool, { run_state: 'queued' });
            const r = await request(app).get('/api/testclaw/execution-targets/tgt-1/runs').set(SVC);
            expect(r.status).toBe(200);
            expect(r.body.runs.length).toBe(1);
        });
    });

    describe('R03 claim', () => {
        test('缺字段 → 400', async () => {
            const r = await request(app).post('/api/testclaw/runs/run-1/claim').set(SVC).send({});
            expect(r.status).toBe(400);
            expect(r.body.error).toBe('MISSING_CLAIM_FIELDS');
        });

        test('首次 claim → 绑定并冻结输入 hash', async () => {
            setRow(pool, { run_state: 'queued' });
            const r = await request(app).post('/api/testclaw/runs/run-1/claim').set(SVC)
                .send({ claim_request_id: 'cr-1', owner: 'owner-A', expected_epoch: 0 });
            expect(r.status).toBe(200);
            expect(r.body.input_hash).toBeTruthy();
        });

        test('同 claim 幂等', async () => {
            setRow(pool, { run_state: 'running', run_claim_request_id: 'cr-1',
                           run_owner_ref: 'owner-A', run_input_hash: 'ih' });
            const r = await request(app).post('/api/testclaw/runs/run-1/claim').set(SVC)
                .send({ claim_request_id: 'cr-1', owner: 'owner-A', expected_epoch: 0 });
            expect(r.body.idempotent).toBe(true);
        });

        test('其他 owner → 409 RUN_ALREADY_OWNED', async () => {
            setRow(pool, { run_state: 'running', run_claim_request_id: 'cr-1', run_owner_ref: 'owner-A' });
            const r = await request(app).post('/api/testclaw/runs/run-1/claim').set(SVC)
                .send({ claim_request_id: 'cr-2', owner: 'owner-B', expected_epoch: 0 });
            expect(r.status).toBe(409);
            expect(r.body.error).toBe('RUN_ALREADY_OWNED');
        });
    });

    describe('Q01 原请求回执', () => {
        test('无登录 → 401', async () => {
            const auth = require('../../Service/api_server/modules/auth');
            auth.getCurrentUser.mockReturnValueOnce(null);
            const r = await request(app).get('/api/testclaw/request-receipts/act-1?domain=experience');
            expect(r.status).toBe(401);
        });

        test('命中业务行 → 返回 accepted', async () => {
            const r = await request(app).get('/api/testclaw/request-receipts/act-1?domain=experience')
                .set('Cookie', 'x=1');
            expect(r.status).toBe(200);
            expect(r.body.result).toBe('accepted');
        });
    });

    describe('服务 allowlist', () => {
        test('未授权服务 → 403 SERVICE_NOT_ALLOWED', async () => {
            const r = await request(app).post('/api/testclaw/run-status')
                .set('x-ops-service', 'evil').send({ run_execution_id: 'run-1', source_run_id: 'r',
                    event_kind: 'accepted', status_seq: 1 });
            expect(r.status).toBe(403);
        });
    });
});
