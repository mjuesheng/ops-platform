'use strict';

/**
 * P-D / P09：执行端登记与制品元数据（A11/A12/A13 + W05/W08）。
 * 覆盖 T49-T55：目标登记幂等、制品 hash 冲突、登记关系、probe recovery_ready、委派安装幂等。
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

const skillRegistry = require('../../Service/dfx_platform/skill_registry');

function makePool() {
    const state = { targets: {}, artifacts: {}, enrollments: [], enrollmentIds: {}, actions: {} };
    return {
        _state: state,
        query: jest.fn(async (sql, params) => {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (/FROM ops_skill_target WHERE target_id = \?/.test(s)) {
                return [state.targets[params[0]] ? [state.targets[params[0]]] : [], []];
            }
            if (/UPDATE ops_skill_target SET capabilities_json/.test(s)) {
                if (state.targets[params[1]]) state.targets[params[1]].capabilities = params[0];
                return [{ affectedRows: 1 }];
            }
            if (/UPDATE ops_skill_target SET/.test(s)) {
                if (state.targets[params[params.length - 1]]) {
                    Object.assign(state.targets[params[params.length - 1]], { touched: true });
                }
                return [{ affectedRows: 1 }];
            }
            if (/INSERT INTO ops_skill_target/.test(s)) {
                state.targets[params[0]] = { target_id: params[0], status: 'active' };
                return [{ insertId: 1 }];
            }
            if (/FROM ops_skill_artifact WHERE artifact_id = \?/.test(s)) {
                return [state.artifacts[params[0]] ? [state.artifacts[params[0]]] : [], []];
            }
            if (/INSERT INTO ops_skill_artifact/.test(s)) {
                state.artifacts[params[0]] = { artifact_id: params[0], manifest_hash: params[5] };
                return [{ insertId: 1 }];
            }
            if (/SELECT enrollment_id, status FROM ops_skill_enrollment WHERE enrollment_id = \?/.test(s)) {
                return [state.enrollmentIds[params[0]] ? [state.enrollmentIds[params[0]]] : [], []];
            }
            if (/INSERT INTO ops_skill_enrollment/.test(s)) {
                state.enrollments.push({ enrollment_id: params[0], target_id: params[1] });
                return [{ insertId: 1 }];
            }
            if (/FROM ops_skill_enrollment/.test(s)) return [state.enrollments, []];
            if (/SELECT id, status FROM ops_ai_action WHERE business_key = \? LIMIT 1/.test(s)) {
                return [state.actions[params[0]] ? [state.actions[params[0]]] : [], []];
            }
            if (/INSERT INTO ops_ai_action/.test(s)) {
                state.actions[params[8]] = { id: params[0], status: 'queued' };
                return [{ insertId: 1 }];
            }
            return [[], []];
        }),
    };
}

const SVC = { 'x-ops-service': 'ops-runner' };

describe('skill_registry 模块', () => {
    let app, pool;

    beforeAll(() => {
        app = express();
        app.use(express.json());
        pool = makePool();
        skillRegistry.init(pool, { info: jest.fn(), error: jest.fn() });
        app.use(skillRegistry.router);
        process.env.OPS_SERVICE_ALLOWLIST = 'ops-runner,ops-diagnose';
    });

    beforeEach(() => { jest.clearAllMocks(); pool._state.targets = {}; pool._state.artifacts = {}; pool._state.enrollmentIds = {}; pool._state.actions = {}; });

    describe('A11 执行目标', () => {
        test('缺 target_id → 400', async () => {
            const r = await request(app).post('/api/testclaw/skill-targets').set(SVC).send({});
            expect(r.status).toBe(400);
        });
        test('登记新建 → success', async () => {
            const r = await request(app).post('/api/testclaw/skill-targets').set(SVC)
                .send({ target_id: 'tgt-1', env_name: 'hci' });
            expect(r.status).toBe(200);
            expect(r.body.target_id).toBe('tgt-1');
        });
        test('查询未登记 → 404', async () => {
            const r = await request(app).get('/api/testclaw/skill-targets/nope').set(SVC);
            expect(r.status).toBe(404);
        });
    });

    describe('A12 制品元数据', () => {
        test('缺字段 → 400', async () => {
            const r = await request(app).post('/api/testclaw/skill-artifacts').set(SVC).send({ artifact_id: 'a1' });
            expect(r.status).toBe(400);
        });
        test('新建 → 201', async () => {
            const r = await request(app).post('/api/testclaw/skill-artifacts').set(SVC)
                .send({ artifact_id: 'a1', manifest_hash: 'h1' });
            expect(r.status).toBe(201);
        });
        test('同 hash 重复 → 幂等', async () => {
            pool._state.artifacts['a2'] = { artifact_id: 'a2', manifest_hash: 'h2' };
            const r = await request(app).post('/api/testclaw/skill-artifacts').set(SVC)
                .send({ artifact_id: 'a2', manifest_hash: 'h2' });
            expect(r.body.idempotent).toBe(true);
        });
        test('异 hash → 409 ARTIFACT_HASH_CONFLICT', async () => {
            pool._state.artifacts['a3'] = { artifact_id: 'a3', manifest_hash: 'h3' };
            const r = await request(app).post('/api/testclaw/skill-artifacts').set(SVC)
                .send({ artifact_id: 'a3', manifest_hash: 'other' });
            expect(r.status).toBe(409);
        });
    });

    describe('A13 技能登记关系', () => {
        test('缺字段 → 400', async () => {
            const r = await request(app).post('/api/testclaw/skill-enrollments').set(SVC).send({ backend_id: 'b' });
            expect(r.status).toBe(400);
        });
        test('登记 → success', async () => {
            const r = await request(app).post('/api/testclaw/skill-enrollments').set(SVC)
                .send({ target_id: 'tgt-1', backend_id: 'b1' });
            expect(r.status).toBe(200);
        });
        test('同 enrollment_id → 幂等', async () => {
            pool._state.enrollmentIds['e1'] = { enrollment_id: 'e1', status: 'pending' };
            const r = await request(app).post('/api/testclaw/skill-enrollments').set(SVC)
                .send({ target_id: 'tgt-1', enrollment_id: 'e1' });
            expect(r.body.idempotent).toBe(true);
        });
    });

    describe('W05 probe', () => {
        test('回报 recovery_ready 能力', async () => {
            pool._state.targets['tgt-1'] = { target_id: 'tgt-1' };
            const r = await request(app).post('/api/testclaw/skill-targets/tgt-1/probe').set(SVC)
                .send({ recovery_ready: true, persistent_dir_writable: true });
            expect(r.status).toBe(200);
            expect(r.body.capabilities.recovery_ready).toBe(true);
        });
    });

    describe('W08 委派安装', () => {
        test('非法操作 → 400', async () => {
            const r = await request(app).post('/api/testclaw/skill-targets/tgt-1/delegate-install').set(SVC)
                .send({ artifact_id: 'a1', operation: 'explode' });
            expect(r.status).toBe(400);
        });
        test('委派 install → 202 建动作', async () => {
            const r = await request(app).post('/api/testclaw/skill-targets/tgt-1/delegate-install').set(SVC)
                .send({ artifact_id: 'a1', operation: 'install' });
            expect(r.status).toBe(202);
            expect(r.body.action_id).toBeTruthy();
        });
        test('同 key 重复 → 幂等', async () => {
            pool._state.actions['delegate_install:tgt-9:a9:install'] = { id: 'act-9', status: 'queued' };
            const r = await request(app).post('/api/testclaw/skill-targets/tgt-9/delegate-install').set(SVC)
                .send({ artifact_id: 'a9', operation: 'install', business_key: 'delegate_install:tgt-9:a9:install' });
            expect(r.body.idempotent).toBe(true);
        });
    });
});
