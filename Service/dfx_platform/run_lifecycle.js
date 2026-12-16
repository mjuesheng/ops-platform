/**
 * run_lifecycle.js — 环境运维整轮 run 的生命周期与恢复（P-D / 7.9）
 *
 * 覆盖：
 *  - 派发时事务持久 run 身份/代次/授权（供 /api/testclaw/tasks 复用）
 *  - R01 POST /api/testclaw/run-status        里程碑/心跳（report_writer scope）
 *  - R02 GET  /api/testclaw/execution-targets/:target_id/runs  poll_host 拉取
 *  - R03 POST /api/testclaw/runs/:run_execution_id/claim       原子接纳
 *  - Q01 GET  /api/testclaw/request-receipts/:request_id       原请求回执查询
 *
 * 铁律（§7.9）：
 *  - run 生命周期复用 testclaw_results_new，不新增 diagnose 队列/表；
 *  - R01 是状态接口，不是增量报告，不写/删除异常条目；
 *  - heartbeat 不写 ops_run_event、不入序号域、不改终态；
 *  - 终态（completed/interrupted/failed/cancelled）后迟到里程碑只审计不覆盖；
 *  - 报告接受与送达状态分开：R01 finished ≠ 报告已保存 ≠ 环境健康。
 */
const express = require('express');
const crypto = require('crypto');
const { getCurrentUser } = require('../api_server/modules/auth');
const identity = require('./identity_guard');
const { canonicalHash } = require('./report_ingest');

let pool = null;
let log = null;

function init(dbPool, logger) {
    pool = dbPool;
    log = logger;
    return router;
}

const router = express.Router();

const TERMINAL_RUN_STATES = new Set(['completed', 'interrupted', 'failed', 'cancelled']);
const MILESTONE_KINDS = new Set(['accepted', 'stage_started', 'checkpoint', 'interrupted', 'finished']);
const RUN_STATES = new Set(['queued', 'running', 'checkpointing', 'interrupted',
                            'completed', 'failed', 'cancelled']);

function nowSql() { return new Date().toISOString().slice(0, 19).replace('T', ' '); }

/**
 * 派发前持久 run 身份与授权（§7.9.2）。在创建任务的同一事务里调用。
 * 返回 { run_execution_id, execution_epoch }。调用方负责事务提交。
 */
async function persistRunForDispatch(conn, { resultId, targetId, envName, deadline }) {
    const runExecutionId = resultId; // result_id 即 run 身份（一 run 一 result）
    const [rows] = await conn.query(
        'SELECT run_execution_id, execution_epoch FROM testclaw_results_new WHERE result_id = ? FOR UPDATE',
        [resultId]);
    if (!rows.length) throw Object.assign(new Error('RESULT_NOT_FOUND'), { httpStatus: 404 });
    const epoch = (rows[0].execution_epoch || 0);
    await conn.query(
        `UPDATE testclaw_results_new SET run_execution_id = ?, execution_epoch = ?,
           target_id = COALESCE(target_id, ?), run_state = 'queued', run_deadline = ?
         WHERE result_id = ?`,
        [runExecutionId, epoch, targetId || null, deadline || null, resultId]);
    return { run_execution_id: runExecutionId, execution_epoch: epoch };
}

/**
 * R01 POST /api/testclaw/run-status — 里程碑（report_writer scope）。
 * 心跳（event_kind=heartbeat）走同一入口但语义不同：不写 event、不入序号域、不改终态。
 */
router.post('/api/testclaw/run-status', identity.requireOpsService, async (req, res) => {
    const b = req.body || {};
    const { run_execution_id, execution_epoch, event_kind } = b;
    if (!run_execution_id) {
        return res.status(400).json({ success: false, error: 'MISSING_RUN_ID' });
    }
    if (!b.source_task_id && !b.source_run_id) {
        return res.status(400).json({ success: false, error: 'MISSING_SOURCE_ID' });
    }
    if (!MILESTONE_KINDS.has(event_kind) && event_kind !== 'heartbeat') {
        return res.status(400).json({ success: false, error: 'INVALID_EVENT_KIND' });
    }

    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [rows] = await conn.query(
            'SELECT * FROM testclaw_results_new WHERE run_execution_id = ? FOR UPDATE',
            [run_execution_id]);
        if (!rows.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'RUN_NOT_FOUND' });
        }
        const r = rows[0];
        // 代次必须匹配（失联核验不自动换 epoch）
        if (execution_epoch != null && Number(execution_epoch) !== Number(r.execution_epoch)) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'EPOCH_MISMATCH',
                expected: r.execution_epoch });
        }
        // 授权环境/目标：登记不够则不接受（不依据任意字符串覆盖其他环境）
        if (b.target_id && r.target_id && b.target_id !== r.target_id) {
            await conn.rollback();
            return res.status(403).json({ success: false, error: 'TARGET_NOT_AUTHORIZED' });
        }

        // ---- 心跳：不写 event、不占序号、不改终态 ----
        if (event_kind === 'heartbeat') {
            const observed = b.observed_at ? new Date(b.observed_at) : new Date();
            await conn.query(
                `UPDATE testclaw_results_new SET last_runtime_contact_at = ? WHERE run_execution_id = ?`,
                [observed, run_execution_id]);
            await conn.commit();
            return res.json({ success: true, request_id: b.heartbeat_request_id || null,
                              accepted_at: nowSql() });
        }

        // ---- 里程碑 ----
        const seq = Number(b.status_seq);
        if (!Number.isInteger(seq) || seq < 1) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: 'INVALID_STATUS_SEQ' });
        }
        const eventHash = b.event_hash
            || canonicalHash({ kind: event_kind, seq, state: b.run_state,
                               stage: b.stage || null, stop: b.stop_reason || null });
        const [dup] = await conn.query(
            `SELECT event_hash, body FROM ops_run_event
             WHERE run_execution_id = ? AND execution_epoch = ? AND status_seq = ?`,
            [run_execution_id, r.execution_epoch, seq]);
        if (dup.length) {
            // 同序号同正文 hash → 幂等；同序号异正文 → 冲突
            if (dup[0].event_hash === eventHash) {
                await conn.commit();
                return res.json({ success: true, idempotent: true, run_execution_id,
                                  execution_epoch: r.execution_epoch, status_seq: seq,
                                  event_hash: eventHash });
            }
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'SEQ_CONFLICT', status_seq: seq });
        }
        const terminal = TERMINAL_RUN_STATES.has(r.run_state);
        // 终态后迟到里程碑：只审计，不覆盖投影
        if (terminal) {
            await conn.query(
                `INSERT INTO ops_run_event (event_id, result_id, run_execution_id, execution_epoch,
                   status_seq, event_kind, event_hash, body, observed_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [crypto.randomUUID(), r.result_id, run_execution_id, r.execution_epoch, seq,
                 event_kind, eventHash, JSON.stringify(b), b.observed_at || null]);
            await conn.commit();
            return res.json({ success: true, audited_only: true, run_execution_id,
                              execution_epoch: r.execution_epoch, status_seq: seq,
                              event_hash: eventHash, run_state: r.run_state });
        }
        // 旧序号只审计不覆盖（连 event 也入表但不改投影）
        if (seq <= (r.run_status_seq || 0)) {
            await conn.query(
                `INSERT INTO ops_run_event (event_id, result_id, run_execution_id, execution_epoch,
                   status_seq, event_kind, event_hash, body, observed_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [crypto.randomUUID(), r.result_id, run_execution_id, r.execution_epoch, seq,
                 event_kind, eventHash, JSON.stringify(b), b.observed_at || null]);
            await conn.commit();
            return res.json({ success: true, stale_seq: true, run_status_seq: r.run_status_seq });
        }

        // 接受新里程碑：写 event + 同事务投影
        const newState = RUN_STATES.has(b.run_state) ? b.run_state : r.run_state || 'running';
        const observed = b.observed_at ? new Date(b.observed_at) : new Date();
        const progressChanged = (b.stage && b.stage !== r.stage)
            || (b.output_refs && Object.keys(b.output_refs).length);
        await conn.query(
            `INSERT INTO ops_run_event (event_id, result_id, run_execution_id, execution_epoch,
               status_seq, event_kind, event_hash, body, observed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [crypto.randomUUID(), r.result_id, run_execution_id, r.execution_epoch, seq,
             event_kind, eventHash, JSON.stringify(b), b.observed_at || null]);
        // 旧 observed_at 不能把联系时间刷成"当前活着"——只在更晚时才更新
        const contactAt = (r.last_runtime_contact_at && new Date(r.last_runtime_contact_at) > observed)
            ? r.last_runtime_contact_at : observed;
        await conn.query(
            `UPDATE testclaw_results_new SET run_status_seq = ?, run_state = ?,
               stage = COALESCE(?, stage), last_runtime_contact_at = ?,
               last_progress_at = ?, stop_reason = COALESCE(?, stop_reason),
               run_completion_source = COALESCE(?, run_completion_source)
             WHERE run_execution_id = ?`,
            [seq, newState, b.stage || null, contactAt,
             progressChanged ? observed : r.last_progress_at,
             b.stop_reason || null, b.completion_source || null, run_execution_id]);
        await conn.commit();
        res.json({ success: true, run_execution_id, execution_epoch: r.execution_epoch,
                   status_seq: seq, event_hash: eventHash, run_state: newState });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        log && log.error('[run-status]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

/**
 * R02 GET /api/testclaw/execution-targets/:target_id/runs?state=pending_or_owned
 * poll_host 拉取：仅本目标已授权 queued + 本 owner 未终态 run。
 */
router.get('/api/testclaw/execution-targets/:target_id/runs',
    identity.requireOpsService, async (req, res) => {
    const targetId = req.params.target_id;
    const owner = req.query.owner || req.get('x-ops-owner') || null;
    try {
        const [rows] = await pool.query(
            `SELECT result_id, run_execution_id, execution_epoch, target_id, env_name,
                    run_state, stage, run_status_seq, last_runtime_contact_at,
                    last_progress_at, check_completeness
             FROM testclaw_results_new
             WHERE target_id = ?
               AND ( run_state = 'queued'
                     OR (run_owner_ref = ? AND run_state NOT IN ('completed','interrupted','failed','cancelled')) )
             ORDER BY create_time ASC`, [targetId, owner]);
        res.json({ success: true, target_id: targetId, owner, runs: rows });
    } catch (e) {
        log && log.error('[run-list]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    }
});

/**
 * R03 POST /api/testclaw/runs/:run_execution_id/claim — 原子接纳（首版不换 owner/epoch）。
 * Body: { claim_request_id, owner, expected_epoch, input_hash }
 */
router.post('/api/testclaw/runs/:run_execution_id/claim',
    identity.requireOpsService, async (req, res) => {
    const runId = req.params.run_execution_id;
    const { claim_request_id, owner, expected_epoch, input_hash } = req.body || {};
    if (!claim_request_id || !owner) {
        return res.status(400).json({ success: false, error: 'MISSING_CLAIM_FIELDS' });
    }
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [rows] = await conn.query(
            'SELECT * FROM testclaw_results_new WHERE run_execution_id = ? FOR UPDATE', [runId]);
        if (!rows.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'RUN_NOT_FOUND' });
        }
        const r = rows[0];
        if (expected_epoch != null && Number(expected_epoch) !== Number(r.execution_epoch)) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'EPOCH_MISMATCH',
                expected: r.execution_epoch });
        }
        // 同 claim → 返回原输入/代次（幂等）
        if (r.run_claim_request_id === claim_request_id && r.run_owner_ref === owner) {
            await conn.rollback();
            return res.json({ success: true, idempotent: true, run_execution_id: runId,
                              execution_epoch: r.execution_epoch,
                              input_hash: r.run_input_hash, owner });
        }
        // 其他 owner 持有效 run → 冲突
        if (r.run_owner_ref && r.run_owner_ref !== owner
            && !TERMINAL_RUN_STATES.has(r.run_state) && r.run_state !== 'queued') {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'RUN_ALREADY_OWNED',
                owner: r.run_owner_ref });
        }
        const frozenHash = r.run_input_hash || input_hash
            || canonicalHash({ result_id: r.result_id, init_prompt: r.init_prompt || null });
        await conn.query(
            `UPDATE testclaw_results_new SET run_claim_request_id = ?, run_owner_ref = ?,
               run_input_hash = ?, run_state = 'running', recovery_state = 'owned'
             WHERE run_execution_id = ?`,
            [claim_request_id, owner, frozenHash, runId]);
        await conn.commit();
        res.json({ success: true, run_execution_id: runId, execution_epoch: r.execution_epoch,
                   input_hash: frozenHash, owner });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        log && log.error('[run-claim]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

/**
 * Q01 GET /api/testclaw/request-receipts/:request_id?domain=feedback|experience|product|maintenance
 * verified human 只能查自己的原请求。not_found 只表示尚无已提交回执。
 */
router.get('/api/testclaw/request-receipts/:request_id', async (req, res) => {
    const requestId = req.params.request_id;
    const domain = req.query.domain || 'experience';
    const user = getCurrentUser(req);
    if (!user || !(user.name || user.username)) {
        return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
    }
    const who = user.name || user.username;
    try {
        if (domain === 'experience') {
            // 从业务行派生（具唯一约束的 action 行），不经非事务缓存推断
            const [rows] = await pool.query(
                `SELECT id, action_type, status, draft_id, input_hash, requested_by, finished_at
                 FROM ops_ai_action WHERE idempotency_key = ? OR business_key = ? LIMIT 1`,
                [requestId, requestId]);
            if (!rows.length) {
                return res.json({ success: true, result: 'not_found', request_id: requestId,
                                  domain, detail: '尚无已提交回执，不证明无在途事务' });
            }
            const a = rows[0];
            if (a.requested_by && a.requested_by !== who) {
                return res.status(403).json({ success: false, error: 'NOT_YOUR_REQUEST' });
            }
            const accepted = a.status === 'succeeded';
            return res.json({ success: true,
                              result: accepted ? 'accepted' : (a.status === 'failed' ? 'rejected' : 'not_found'),
                              request_id: requestId, domain, action_id: a.id,
                              action_type: a.action_type, draft_id: a.draft_id,
                              status: a.status, input_hash: a.input_hash });
        }
        // 其他 domain 首版返回 not_found（未定义的回执来源不臆造）
        res.json({ success: true, result: 'not_found', request_id: requestId, domain,
                   detail: 'domain 回执来源未定义' });
    } catch (e) {
        log && log.error('[request-receipts]', e.message);
        res.status(503).json({ success: false, error: 'UNAVAILABLE' });
    }
});

module.exports = {
    init, router, persistRunForDispatch,
    TERMINAL_RUN_STATES, MILESTONE_KINDS,
};
