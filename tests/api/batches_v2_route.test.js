'use strict';

/**
 * POST /api/testclaw/results/:resultId/batches-v2 的 id 归一。
 *
 * 页面是按 testclaw_results_new.id 寻址的（#testclaw-detail?id=31），
 * 而 ops_anomaly_item.result_id 存的是 report 里的字符串 id。路由不归一
 * 就会出现「前端明明看到 2 条待下发，后端却说 NOTHING_QUEUED」。
 */

jest.mock('../../Service/dfx_platform/review_batch', () => ({
    // 路由用这份列集拼 SQL（reviewBatch.V2_ROW_SELECT），替身必须给出同样形状的 SELECT，
    // 否则 SQL 会以 "undefined" 开头，桩取不到行、整条路由落到 500。
    V2_ROW_SELECT: `SELECT a.id, a.item_id, a.action, a.seq, a.group_id, a.state,
           i.id AS anomaly_id, i.result_id
      FROM ops_anomaly_action a
      JOIN ops_anomaly_item i ON i.id = a.item_id`,
    createV2Batch: jest.fn(async (pool, resultId, rows) => ({
        ok: true,
        batch: { id: 77, result_id: resultId, total: rows.length },
        rows,
        total: rows.length,
        review_count: 1,
    })),
    dispatchBatch: jest.fn(async () => ({ ok: true, status: 'delivered', threadId: 'cid-delivered' })),
}));

const express = require('express');
const request = require('supertest');
const api = require('../../Service/dfx_platform/anomaly_item_api');
const reviewBatch = require('../../Service/dfx_platform/review_batch');

const actionRow = {
    id: 63, item_id: 88, action: 'diagnose', seq: 0, group_id: 'g-1',
    state: 'queued', note: null, target_disposition: null, target_verdict: null,
    anomaly_id: 267, diagnose_state: 'none', source_item_key: 'uuid:abc',
    source_uuid: 'c06ed683-f809-46b4-938b-30d64f1dff10',
    anomaly_type: '宕机检查', description: '节点掉线', verdict: 'pending',
    disposition: null, batch_id: null,
};

function makePool(seen) {
    return {
        query: jest.fn(async (sql, params) => {
            const s = String(sql);
            if (/FROM testclaw_results_new WHERE id = \?/.test(s)) {
                seen.lookupParam = params[0];
                return [[{ result_id: 'task_20261102144100_fc59a7bb' }]];
            }
            if (/FROM ops_anomaly_action a/.test(s)) {
                seen.filterResultId = params[0];
                return [[actionRow]];
            }
            throw new Error('unexpected SQL: ' + s.slice(0, 80));
        }),
    };
}

function makeApp(pool) {
    const app = express();
    app.use(express.json());
    api.init(pool);
    app.use(api.router);
    return app;
}

describe('batches-v2 · resultId 归一', () => {
    beforeEach(() => jest.clearAllMocks());

    test('数字 id 先换成 report 的字符串 result_id', async () => {
        const seen = {};
        const app = makeApp(makePool(seen));
        const r = await request(app).post('/api/testclaw/results/31/batches-v2').send({});
        expect(r.status).toBe(200);
        expect(r.body.success).toBe(true);
        expect(seen.lookupParam).toBe('31');
        expect(seen.filterResultId).toBe('task_20261102144100_fc59a7bb');
        expect(reviewBatch.createV2Batch).toHaveBeenCalledWith(
            expect.anything(),
            'task_20261102144100_fc59a7bb',
            [expect.objectContaining({ id: 63 })],
            expect.anything());
    });

    test('已经是字符串 result_id 时原样使用', async () => {
        const seen = {};
        const app = makeApp(makePool(seen));
        const r = await request(app)
            .post('/api/testclaw/results/task_20261102144100_fc59a7bb/batches-v2')
            .send({});
        expect(r.status).toBe(200);
        expect(seen.lookupParam).toBeUndefined();
        expect(seen.filterResultId).toBe('task_20261102144100_fc59a7bb');
    });
});
