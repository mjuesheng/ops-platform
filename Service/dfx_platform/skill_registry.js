/**
 * skill_registry.js — 执行端登记与制品元数据（P-D / P09，方案 §6.6）
 *
 * 覆盖：
 *  - A11 登记/更新执行目标（ops_skill_target）
 *  - A12 登记/查询技能制品（ops_skill_artifact）
 *  - A13 登记/查询技能登记关系（ops_skill_enrollment）
 *  - W05 目标探测（recovery_ready 等能力）；W08 委派安装/回退
 *
 * 铁律（§7.1）：
 *  - 服务 scope 分离：同进程也不能省 scope；正确租约但服务身份不符仍拒绝；
 *  - 服务凭据不写业务正文；
 *  - 表结构以 pc03 建表为准（capabilities_json / framework / storage_key 等）。
 */
const express = require('express');
const crypto = require('crypto');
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

function jsonOrNull(v) { return v == null ? null : JSON.stringify(v); }

// ---------- A11 执行目标 ----------

/** A11 POST /api/testclaw/skill-targets — 登记/更新执行目标（upsert by target_id）。 */
router.post('/api/testclaw/skill-targets', identity.requireOpsService, async (req, res) => {
    const b = req.body || {};
    const targetId = b.target_id;
    if (!targetId) return res.status(400).json({ success: false, error: 'MISSING_TARGET_ID' });
    const caps = jsonOrNull(b.capabilities);
    try {
        const [rows] = await pool.query(
            'SELECT target_id FROM ops_skill_target WHERE target_id = ?', [targetId]);
        if (rows.length) {
            await pool.query(
                `UPDATE ops_skill_target SET
                   backend_id = COALESCE(?, backend_id),
                   framework = COALESCE(?, framework),
                   adapter_version = COALESCE(?, adapter_version),
                   management_mode = COALESCE(?, management_mode),
                   capabilities_json = COALESCE(?, capabilities_json),
                   service_subject_ref = COALESCE(?, service_subject_ref),
                   status = 'active', updated_at = NOW()
                 WHERE target_id = ?`,
                [b.backend_id || null, b.framework || null, b.adapter_version || null,
                 b.management_mode || null, caps, b.service_subject_ref || null, targetId]);
        } else {
            await pool.query(
                `INSERT INTO ops_skill_target
                 (target_id, backend_id, framework, adapter_version, management_mode,
                  status, capabilities_json, service_subject_ref, created_by, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, NOW(), NOW())`,
                [targetId, b.backend_id || null, b.framework || null, b.adapter_version || null,
                 b.management_mode || 'managed', caps, b.service_subject_ref || null,
                 b.created_by || 'ops-service']);
        }
        res.json({ success: true, target_id: targetId });
    } catch (e) {
        log && log.error('[skill-target]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    }
});

/** A11 GET /api/testclaw/skill-targets/:target_id */
router.get('/api/testclaw/skill-targets/:target_id', async (req, res) => {
    try {
        const [rows] = await pool.query(
            'SELECT * FROM ops_skill_target WHERE target_id = ?', [req.params.target_id]);
        if (!rows.length) return res.status(404).json({ success: false, error: 'TARGET_NOT_FOUND' });
        res.json({ success: true, target: rows[0] });
    } catch (e) {
        res.status(500).json({ success: false, error: 'INTERNAL' });
    }
});

// ---------- A12 制品元数据 ----------

/** A12 POST /api/testclaw/skill-artifacts — 登记制品元数据（幂等 by artifact_id + manifest_hash）。 */
router.post('/api/testclaw/skill-artifacts', identity.requireOpsService, async (req, res) => {
    const b = req.body || {};
    const { artifact_id, manifest_hash, byte_size } = b;
    if (!artifact_id || !manifest_hash) {
        return res.status(400).json({ success: false, error: 'MISSING_ARTIFACT_FIELDS' });
    }
    try {
        const [rows] = await pool.query(
            'SELECT artifact_id, manifest_hash FROM ops_skill_artifact WHERE artifact_id = ?',
            [artifact_id]);
        if (rows.length) {
            if (rows[0].manifest_hash === manifest_hash) {
                return res.json({ success: true, idempotent: true, artifact_id });
            }
            return res.status(409).json({ success: false, error: 'ARTIFACT_HASH_CONFLICT' });
        }
        await pool.query(
            `INSERT INTO ops_skill_artifact
             (artifact_id, package_id, code_revision, knowledge_revision, source_refs_json,
              manifest_hash, byte_size, storage_key, verify_status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
            [artifact_id, b.package_id || null, b.code_revision || null,
             b.knowledge_revision || null, jsonOrNull(b.source_refs), manifest_hash,
             byte_size || b.size_bytes || null, b.storage_key || null,
             b.verify_status || 'unverified']);
        res.status(201).json({ success: true, artifact_id });
    } catch (e) {
        if (e && e.code === 'ER_DUP_ENTRY') {
            return res.json({ success: true, idempotent: true, artifact_id });
        }
        log && log.error('[skill-artifact]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    }
});

/** A12 GET /api/testclaw/skill-artifacts/:artifact_id */
router.get('/api/testclaw/skill-artifacts/:artifact_id', async (req, res) => {
    try {
        const [rows] = await pool.query(
            'SELECT * FROM ops_skill_artifact WHERE artifact_id = ?', [req.params.artifact_id]);
        if (!rows.length) return res.status(404).json({ success: false, error: 'ARTIFACT_NOT_FOUND' });
        res.json({ success: true, artifact: rows[0] });
    } catch (e) {
        res.status(500).json({ success: false, error: 'INTERNAL' });
    }
});

// ---------- A13 技能登记关系 ----------

/** A13 POST /api/testclaw/skill-enrollments — 登记 技能×目标×制品 关系。 */
router.post('/api/testclaw/skill-enrollments', identity.requireOpsService, async (req, res) => {
    const b = req.body || {};
    const enrollmentId = b.enrollment_id || crypto.randomUUID();
    const targetId = b.target_id;
    if (!targetId) {
        return res.status(400).json({ success: false, error: 'MISSING_ENROLLMENT_FIELDS' });
    }
    try {
        if (b.enrollment_id) {
            const [rows] = await pool.query(
                'SELECT enrollment_id, status FROM ops_skill_enrollment WHERE enrollment_id = ?',
                [b.enrollment_id]);
            if (rows.length) {
                return res.json({ success: true, idempotent: true,
                                  enrollment_id: b.enrollment_id, status: rows[0].status });
            }
        }
        await pool.query(
            `INSERT INTO ops_skill_enrollment
             (enrollment_id, target_id, backend_id, requested_by, code_hash, seed_artifact_id,
              expires_at, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NOW())`,
            [enrollmentId, targetId, b.backend_id || null, b.requested_by || null,
             b.code_hash || null, b.seed_artifact_id || b.artifact_id || null,
             b.expires_at || null]);
        res.json({ success: true, enrollment_id: enrollmentId });
    } catch (e) {
        if (e && e.code === 'ER_DUP_ENTRY') {
            return res.json({ success: true, idempotent: true, enrollment_id: enrollmentId });
        }
        log && log.error('[skill-enrollment]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    }
});

/** A13 GET /api/testclaw/skill-enrollments?target_id=&backend_id= */
router.get('/api/testclaw/skill-enrollments', async (req, res) => {
    const { target_id, backend_id } = req.query;
    try {
        const cond = [];
        const params = [];
        if (target_id) { cond.push('target_id = ?'); params.push(target_id); }
        if (backend_id) { cond.push('backend_id = ?'); params.push(backend_id); }
        const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
        const [rows] = await pool.query(
            `SELECT * FROM ops_skill_enrollment ${where} ORDER BY created_at DESC LIMIT 200`, params);
        res.json({ success: true, enrollments: rows });
    } catch (e) {
        res.status(500).json({ success: false, error: 'INTERNAL' });
    }
});

// ---------- W05 目标探测 ----------

/**
 * W05 POST /api/testclaw/skill-targets/:target_id/probe — 目标探测，回报能力与 recovery_ready。
 * §7.9.4：无真实停止 adapter 时仍可封存报告，但旧执行残留须标 needs_manual。
 */
router.post('/api/testclaw/skill-targets/:target_id/probe', identity.requireOpsService, async (req, res) => {
    const targetId = req.params.target_id;
    const b = req.body || {};
    try {
        const [rows] = await pool.query(
            'SELECT target_id FROM ops_skill_target WHERE target_id = ?', [targetId]);
        if (!rows.length) {
            return res.status(404).json({ success: false, error: 'TARGET_NOT_FOUND' });
        }
        const caps = {
            recovery_ready: !!b.recovery_ready,
            supervisor_entry: b.supervisor_entry || null,
            session_observe: !!b.session_observe,
            session_stop: !!b.session_stop,
            persistent_dir_writable: !!b.persistent_dir_writable,
            unique_writer_guard: !!b.unique_writer_guard,
            report_fallback: !!b.report_fallback,
        };
        await pool.query(
            `UPDATE ops_skill_target SET capabilities_json = ?, last_probe_at = NOW(),
               status = 'active', updated_at = NOW() WHERE target_id = ?`,
            [JSON.stringify(caps), targetId]);
        res.json({ success: true, target_id: targetId, capabilities: caps });
    } catch (e) {
        log && log.error('[skill-probe]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    }
});

/**
 * W08 POST /api/testclaw/skill-targets/:target_id/delegate-install
 * publisher/target_manager 委派安装/回退子动作。首版只登记委派并回报，不真的安装。
 */
router.post('/api/testclaw/skill-targets/:target_id/delegate-install',
    identity.requireOpsService, async (req, res) => {
    const targetId = req.params.target_id;
    const b = req.body || {};
    const { artifact_id, operation, business_key } = b;
    if (!artifact_id || !['install', 'rollback'].includes(operation)) {
        return res.status(400).json({ success: false, error: 'INVALID_DELEGATION' });
    }
    const actionId = crypto.randomUUID();
    const input = { target_id: targetId, artifact_id, operation };
    const idemKey = business_key || `delegate_install:${targetId}:${artifact_id}:${operation}`;
    try {
        const [dupe] = await pool.query(
            'SELECT id, status FROM ops_ai_action WHERE business_key = ? LIMIT 1', [idemKey]);
        if (dupe.length) {
            return res.status(202).json({ success: true, action_id: dupe[0].id,
                                          status: dupe[0].status, idempotent: true });
        }
        await pool.query(
            `INSERT INTO ops_ai_action
             (id, action_type, target_id, status, execution_mode, idempotency_key,
              input_json, input_hash, business_key)
             VALUES (?, ?, ?, 'queued', 'execute', ?, ?, ?, ?)`,
            [actionId, operation === 'rollback' ? 'skill_rollback' : 'skill_install', targetId,
             idemKey, JSON.stringify(input), canonicalHash(input), idemKey]);
        res.status(202).json({ success: true, action_id: actionId, status: 'queued' });
    } catch (e) {
        if (e && e.code === 'ER_DUP_ENTRY') {
            return res.status(202).json({ success: true, idempotent: true });
        }
        log && log.error('[skill-delegate]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    }
});

module.exports = { init, router };
