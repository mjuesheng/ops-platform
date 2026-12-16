/**
 * experience_draft.js — 经验草案与持久动作（P-C / P03-P04，方案 §6/§7/§10.2）
 *
 * 覆盖：
 *  - A01/A02 反馈事件（追加，不改机器结论）
 *  - A03/A04/A05/A06 草案生成/列表/内容/版本化编辑
 *  - A07 审核批准（创建发布任务）— 鉴权在 P05，本模块只做状态机
 *  - W01/W02/W03 动作领取/心跳/结果回调（以 action_type 选择 schema）
 *  - 渲染固定原字节：平台不二次渲染；仅存技能产出字节 + 展示预览
 *
 * 铁律：
 *  - 机器更新与人工结论分离：本模块**不**改 developer_outcome/root_cause_status；
 *  - 未审核草案不得被匹配器读取（A05 只对已登录审核人开放，draft 不进 release）；
 *  - 旧版本批准不能发布新版本（approved_version 绑定）；
 *  - 幂等：A03 依赖 generation_action_id；W08/W01 依赖 business_key。
 */
const express = require('express');
const crypto = require('crypto');
const { getCurrentUser } = require('../api_server/modules/auth');
const identity = require('./identity_guard');
const { canonicalHash, canonicalBytes } = require('./report_ingest');
const draftAi = require('./experience_draft_ai');
const productKb = require('./product_knowledge');
const expSync = require('./experience_sync');
const {
    normalizeChangePoints, validateExperienceDraftPayload, normalizeExperienceDraftPayload,
} = require('./item_action');

let pool = null;
let log = null;

function init(dbPool, logger) {
    pool = dbPool;
    log = logger;
    return router;
}

const router = express.Router();
require('./knowledge-product-scope').guardExperience(router, () => pool);

// ---------- 工具 ----------

function sha256Hex(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function draftContentOf(d) {
    return (d && d.draft_content_json) ? (safeJson(d.draft_content_json, {}) || {}) : {};
}
function draftOperationOf(d) {
    const c = draftContentOf(d);
    return (d.operation || c.operation) === 'update' ? 'update' : 'create';
}
function draftTargetOf(d) {
    const c = draftContentOf(d);
    return d.target_experience_id || c.target_experience_id || c.experience_id || null;
}
function draftChangePointsOf(d) {
    return normalizeChangePoints(draftContentOf(d).change_points) || [];
}

async function ensureFeedbackVersionConn(conn, anomalyId) {
    const [rows] = await conn.query(
        'SELECT feedback_version FROM testclaw_anomalies WHERE id = ? FOR UPDATE', [anomalyId]);
    return rows.length ? (rows[0].feedback_version || 0) : null;
}

// ---------- A01/A02 反馈事件 ----------

/**
 * A01 POST /api/testclaw/anomalies/:id/feedback-events
 * 追加意见、暂缓、外部引用或人工代录结论。默认**不改** developer_outcome。
 */
router.post('/api/testclaw/anomalies/:id/feedback-events', async (req, res) => {
    const anomalyId = Number(req.params.id);
    const { event_type, payload, judgment_subject, judgment_source, source_ref,
            expected_feedback_version } = req.body || {};
    const VALID = ['explain', 'defer', 'link_issue', 'link_td', 'confirm_ops_assessment',
                   'record_developer_outcome', 'record_root_cause', 'revise_outcome'];
    if (!VALID.includes(event_type)) {
        return res.status(400).json({ success: false, error: 'INVALID_EVENT_TYPE', valid: VALID });
    }
    const user = getCurrentUser(req);
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const curVer = await ensureFeedbackVersionConn(conn, anomalyId);
        if (curVer === null) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'ANOMALY_NOT_FOUND' });
        }
        // 并发控制：可选 expected_feedback_version
        if (expected_feedback_version != null && expected_feedback_version !== curVer) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'FEEDBACK_VERSION_CONFLICT',
                                          current: curVer });
        }

        await conn.query(
            `INSERT INTO anomaly_feedback_event
             (anomaly_id, event_type, payload_json, judgment_subject, judgment_source,
              source_ref, operator)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [anomalyId, event_type, payload ? JSON.stringify(payload) : null,
             judgment_subject || null, judgment_source || null, source_ref || null,
             (user && (user.name || user.username)) || null]);

        // 事件本身照常落 anomaly_feedback_event（审计价值还在），但**不再**
        // 往 testclaw_anomalies 上写 developer_outcome / root_cause_status /
        // feedback_state —— 这三列全仓零读取，写了没有任何人看，只是让同一件事
        // 有第二个真相。异常的对外状态现在是 lifecycle_state，由 lifecycle.close
        // 统一维护；人工结论走 review/correction 那两张过程表。
        //
        // `issue_url` / `td_url` 继续写：它们是闭环证据，`lifecycle.isClosed`
        // 会读 issue_url。
        const updates = { feedback_version: curVer + 1 };
        if (event_type === 'link_issue' && payload && payload.issue_url) updates.issue_url = payload.issue_url;
        if (event_type === 'link_td' && payload && payload.td_url) updates.td_url = payload.td_url;

        const sets = Object.keys(updates).map(k => `${k} = ?`).join(', ');
        await conn.query(`UPDATE testclaw_anomalies SET ${sets} WHERE id = ?`,
                         [...Object.values(updates), anomalyId]);

        await conn.commit();
        res.json({ success: true, anomaly_id: anomalyId, event_type,
                   feedback_version: updates.feedback_version });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        log && log.error('[feedback-event]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

/** A02 GET .../feedback-events */
router.get('/api/testclaw/anomalies/:id/feedback-events', async (req, res) => {
    const anomalyId = Number(req.params.id);
    const [rows] = await pool.query(
        'SELECT * FROM anomaly_feedback_event WHERE anomaly_id = ? ORDER BY created_at ASC, id ASC',
        [anomalyId]);
    res.json({ success: true, events: rows });
});

// ---------- A03 生成草案（持久动作 + 幂等） ----------

/**
 * A03 POST /api/testclaw/anomalies/:id/experience-drafts
 * 持久化生成动作，返回 202。幂等：同 anomaly 已有在飞生成动作 → 返回既有。
 */
router.post('/api/testclaw/anomalies/:id/experience-drafts', async (req, res) => {
    const anomalyId = Number(req.params.id);
    const user = getCurrentUser(req);
    const [anom] = await pool.query('SELECT * FROM testclaw_anomalies WHERE id = ?', [anomalyId]);
    if (!anom.length) return res.status(404).json({ success: false, error: 'ANOMALY_NOT_FOUND' });

    const idemKey = `generate_experience:${anomalyId}:${anom[0].source_hash || ''}`;
    // 幂等：已存在同 key 动作 → 返回其 action_id
    const [dupe] = await pool.query(
        'SELECT id, draft_id, status FROM ops_ai_action WHERE business_key = ? LIMIT 1', [idemKey]);
    if (dupe.length) {
        return res.status(202).json({ success: true, action_id: dupe[0].id,
                                      draft_id: dupe[0].draft_id, status: dupe[0].status,
                                      idempotent: true });
    }

    const actionId = crypto.randomUUID();
    const input = {
        anomaly_id: anomalyId,
        source_uuid: anom[0].source_uuid || null,
        source_hash: anom[0].source_hash || null,
        machine_revision: anom[0].machine_revision || 0,
        feedback_version: anom[0].feedback_version || 0,
    };
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        await conn.query(
            `INSERT INTO ops_ai_action
             (id, action_type, anomaly_id, status, execution_mode, requested_by,
              idempotency_key, input_json, input_hash, business_key)
             VALUES (?, 'generate_experience', ?, 'queued', 'execute', ?, ?, ?, ?, ?)`,
            [actionId, anomalyId, (user && user.name) || null, idemKey,
             JSON.stringify(input), canonicalHash(input), idemKey]);

        const [ins] = await conn.query(
            `INSERT INTO anomaly_experience_draft
             (anomaly_id, result_id, source_uuid, status, generation_action_id,
              source_hash, source_machine_revision, draft_version, created_by)
             VALUES (?, ?, ?, 'generating', ?, ?, ?, 0, ?)`,
            [anomalyId, anom[0].result_id || null, anom[0].source_uuid || null,
             actionId, anom[0].source_hash || null, anom[0].machine_revision || 0,
             (user && user.name) || null]);
        const draftId = ins.insertId;
        await conn.query('UPDATE ops_ai_action SET draft_id = ? WHERE id = ?', [draftId, actionId]);
        await conn.commit();
        // 平台侧异步用「用户运行时 AI」生成草案（fire-and-forget，不阻塞 202）
        // 产物写入 ops_ai_action.result_json，claim 时并入 input.draft_content 交 worker。
        draftAi.runGenerateDraft(pool, anomalyId, actionId, req.productCode)
            .catch(err => log && log.error('[draft-generate] AI 生成异常:', err.message));
        res.status(202).json({ success: true, action_id: actionId, draft_id: draftId,
                               status: 'generating' });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        // 并发同 key：查回既有动作（幂等），不报错
        if (e && e.code === 'ER_DUP_ENTRY') {
            const [dupe] = await pool.query(
                'SELECT id, draft_id, status FROM ops_ai_action WHERE business_key = ? LIMIT 1',
                [idemKey]);
            if (dupe.length) {
                return res.status(202).json({ success: true, action_id: dupe[0].id,
                                              draft_id: dupe[0].draft_id, status: dupe[0].status,
                                              idempotent: true });
            }
        }
        log && log.error('[draft-generate]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

/** A04 GET .../experience-drafts */
router.get('/api/testclaw/anomalies/:id/experience-drafts', async (req, res) => {
    const [rows] = await pool.query(
        `SELECT id, status, draft_version, experience_id, operation, target_experience_id,
                render_status, rendered_version, verification_required, created_at, updated_at
         FROM anomaly_experience_draft WHERE anomaly_id = ? ORDER BY created_at DESC`,
        [Number(req.params.id)]);
    res.json({ success: true, drafts: rows });
});

/** A05 GET /api/testclaw/experience-drafts/:draft_id */
router.get('/api/testclaw/experience-drafts/:draft_id', async (req, res) => {
    const [rows] = await pool.query(
        'SELECT * FROM anomaly_experience_draft WHERE id = ?', [Number(req.params.draft_id)]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'DRAFT_NOT_FOUND' });
    const d = rows[0];
    res.json({
        success: true,
        draft: {
            draft_id: d.id, status: d.status, draft_version: d.draft_version,
            experience_id: d.experience_id,
            operation: draftOperationOf(d),
            target_experience_id: draftTargetOf(d),
            change_points: draftChangePointsOf(d),
            experience_kind: d.draft_content_json ? safeJson(d.draft_content_json, {}).experience_kind : null,
            content: d.draft_content_json ? safeJson(d.draft_content_json, null) : null,
            content_hash: d.content_hash,
            render_status: d.render_status, rendered_version: d.rendered_version,
            renderer_version: d.renderer_version, renderer_artifact_hash: d.renderer_artifact_hash,
            markdown_preview: d.markdown_preview, markdown_hash: d.markdown_hash,
            verification_required: !!d.verification_required,
            verification_plan_hash: d.verification_plan_hash,
            source_hash: d.source_hash, source_machine_revision: d.source_machine_revision,
            approved_version: d.approved_version, approved_hash: d.approved_hash,
            publish_stage: d.publish_stage, knowledge_revision: d.knowledge_revision,
            // 允许动作：由状态机决定
            allowed_actions: allowedActions(d),
        },
    });
});

function allowedActions(d) {
    const a = [];
    if (d.status === 'draft' || d.status === 'failed') a.push('edit', 'review');
    if (d.status === 'approved') a.push('publish');
    if (d.status === 'publish_failed') a.push('publish'); // 失败恢复
    if (d.status === 'rejected') a.push('edit');
    return a;
}

/** A06 PATCH .../experience-drafts/:draft_id — 版本化编辑，旧批准失效 */
router.patch('/api/testclaw/experience-drafts/:draft_id', async (req, res) => {
    const draftId = Number(req.params.draft_id);
    const { content, expected_draft_version } = req.body || {};
    if (!content || typeof content !== 'object') {
        return res.status(400).json({ success: false, error: 'INVALID_CONTENT' });
    }
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [rows] = await conn.query(
            'SELECT * FROM anomaly_experience_draft WHERE id = ? FOR UPDATE', [draftId]);
        if (!rows.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'DRAFT_NOT_FOUND' });
        }
        const d = rows[0];
        if (expected_draft_version != null && expected_draft_version !== d.draft_version) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'DRAFT_VERSION_CONFLICT',
                                          current: d.draft_version });
        }
        // 编辑表单可能只改标题/正文；操作类型、目标和修改点沿用原草稿，避免被清空。
        const merged = normalizeExperienceDraftPayload({
            ...content,
            operation: content.operation || d.operation,
            experience_id: content.experience_id || d.experience_id,
            target_experience_id: content.target_experience_id || d.target_experience_id,
            change_points: content.change_points != null
                ? content.change_points : draftChangePointsOf(d),
        });
        const draftErr = validateExperienceDraftPayload(merged, 'content');
        if (!draftErr.ok) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: draftErr.code,
                                          message: draftErr.message });
        }
        const nextVer = d.draft_version + 1;
        const bytes = canonicalBytes(merged);
        await conn.query(
            `UPDATE anomaly_experience_draft SET
               draft_content_json = ?, canonical_content = ?, content_hash = ?,
               operation = ?, target_experience_id = ?,
               experience_id = COALESCE(experience_id, ?),
               draft_version = ?, status = 'draft',
               approved_version = NULL, approved_hash = NULL, approved_by = NULL,
               approved_at = NULL, approved_bundle_bytes = NULL, approved_bundle_hash = NULL,
               rendered_version = NULL, render_status = 'pending',
               markdown_bytes = NULL, markdown_hash = NULL
             WHERE id = ?`,
            [JSON.stringify(merged), bytes, sha256Hex(bytes),
                merged.operation, merged.target_experience_id,
                merged.experience_id || null, nextVer, draftId]);
        await conn.commit();
        res.json({ success: true, draft_id: draftId, draft_version: nextVer,
                   status: 'draft', render_status: 'pending',
                   note: '旧批准已失效，须重新渲染与审核' });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

/**
 * A06b POST /api/testclaw/experience-drafts/:draft_id/render
 * 请求渲染当前草案版本（创建 render_experience 持久动作，技能侧产出确定性 Markdown 字节）。
 * 幂等：同 draft + 同 draft_version 只建一个渲染动作。
 * 已就绪版本（render_status=ready 且 rendered_version==draft_version）→ 直接返回，不重复渲染。
 */
router.post('/api/testclaw/experience-drafts/:draft_id/render', async (req, res) => {
    const draftId = Number(req.params.draft_id);
    const user = getCurrentUser(req);
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [rows] = await conn.query(
            'SELECT * FROM anomaly_experience_draft WHERE id = ? FOR UPDATE', [draftId]);
        if (!rows.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'DRAFT_NOT_FOUND' });
        }
        const d = rows[0];
        if (!d.draft_content_json) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'DRAFT_CONTENT_MISSING' });
        }
        // 已就绪，无需重复渲染
        if (d.render_status === 'ready' && d.rendered_version === d.draft_version) {
            await conn.rollback();
            return res.json({ success: true, draft_id: draftId, render_status: 'ready',
                              rendered_version: d.rendered_version, idempotent: true });
        }
        const idemKey = `render_experience:${draftId}:${d.draft_version}`;
        const [dupe] = await conn.query(
            'SELECT id, status FROM ops_ai_action WHERE business_key = ? LIMIT 1', [idemKey]);
        if (dupe.length) {
            await conn.rollback();
            return res.status(202).json({ success: true, action_id: dupe[0].id,
                                          draft_id: draftId, status: dupe[0].status,
                                          idempotent: true });
        }
        const actionId = crypto.randomUUID();
        const input = {
            draft_id: draftId, draft_version: d.draft_version,
            content_hash: d.content_hash, experience_kind:
                (safeJson(d.draft_content_json, {}) || {}).experience_kind || null,
        };
        await conn.query(
            `INSERT INTO ops_ai_action
             (id, action_type, draft_id, draft_version, status, execution_mode, requested_by,
              idempotency_key, input_json, input_hash, business_key)
             VALUES (?, 'render_experience', ?, ?, 'queued', 'execute', ?, ?, ?, ?, ?)`,
            [actionId, draftId, d.draft_version, (user && user.name) || null, idemKey,
             JSON.stringify(input), canonicalHash(input), idemKey]);
        await conn.query(
            `UPDATE anomaly_experience_draft SET render_status = 'running',
               render_action_id = ?, renderer_version = NULL
             WHERE id = ?`, [actionId, draftId]);
        await conn.commit();
        res.status(202).json({ success: true, action_id: actionId, draft_id: draftId,
                               draft_version: d.draft_version, status: 'rendering' });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        if (e && e.code === 'ER_DUP_ENTRY') {
            const [dupe] = await pool.query(
                'SELECT id, status FROM ops_ai_action WHERE business_key = ? LIMIT 1',
                [`render_experience:${draftId}:${req.body && req.body.expected_draft_version}`]);
            if (dupe.length) {
                return res.status(202).json({ success: true, action_id: dupe[0].id,
                                              draft_id: draftId, idempotent: true });
            }
        }
        log && log.error('[draft-render]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

// ---------- A07 审核批准（创建发布任务） ----------

/**
 * A07 POST /api/testclaw/experience-drafts/:draft_id/review
 * 人工驳回或批准并创建发布任务。
 * 门禁：requireVerifiedHuman（未就绪 → REVIEW_AUTH_NOT_READY，不让 AI 代批）。
 * 批准绑定 approved_version/hash + renderer 版本 + artifact hash（旧版本批准不能发新版本）。
 */
router.post('/api/testclaw/experience-drafts/:draft_id/review',
    identity.requireVerifiedHuman, async (req, res) => {
    const draftId = Number(req.params.draft_id);
    const { decision, note, identity_assurance, approval_record_id } = req.body || {};
    if (!['approve', 'reject'].includes(decision)) {
        return res.status(400).json({ success: false, error: 'INVALID_DECISION' });
    }
    const reviewer = (req.reviewer && (req.reviewer.name || req.reviewer.username)) || null;
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [rows] = await conn.query(
            'SELECT * FROM anomaly_experience_draft WHERE id = ? FOR UPDATE', [draftId]);
        if (!rows.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'DRAFT_NOT_FOUND' });
        }
        const d = rows[0];
        if (d.render_status !== 'ready' || d.rendered_version !== d.draft_version) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'RENDER_NOT_READY',
                detail: { render_status: d.render_status, rendered_version: d.rendered_version,
                          draft_version: d.draft_version } });
        }

        if (decision === 'approve' && draftOperationOf(d) === 'update'
                && (!draftTargetOf(d) || !draftChangePointsOf(d).length)) {
            await conn.rollback();
            return res.status(409).json({
                success: false, error: 'DRAFT_MISSING_CHANGE_POINTS',
                message: '修改类经验必须带目标经验ID和非空修改点，请重新编辑或起草',
            });
        }

        if (decision === 'reject') {
            await conn.query(
                `UPDATE anomaly_experience_draft SET status = 'rejected', review_note = ?
                 WHERE id = ?`, [note || null, draftId]);
            await conn.commit();
            return res.json({ success: true, draft_id: draftId, status: 'rejected' });
        }

        // 批准：冻结当前版本 + 渲染器标识 + 计划 hash；生成不可变 approved-bundle.v2 封存件
        const approvedAt = new Date();
        const { bundle, bundleHash, bytes: bundleBytes } = buildApprovedBundle(d, {
            reviewer, identityAssurance: identity_assurance || 'verified_human',
            approvalRecordId: approval_record_id || null, approvedAt,
        });
        const actionId = crypto.randomUUID();
        const publishInput = {
            draft_id: draftId, draft_version: d.draft_version,
            experience_id: d.experience_id, operation: draftOperationOf(d),
            target_experience_id: draftTargetOf(d),
            change_points: draftChangePointsOf(d),
            markdown_hash: d.markdown_hash, content_hash: d.content_hash,
            renderer_version: d.renderer_version,
            renderer_artifact_hash: d.renderer_artifact_hash,
            verification_plan_hash: d.verification_plan_hash,
            approved_bundle_hash: bundleHash,
            expected_base_knowledge_revision: d.expected_base_knowledge_revision || null,
        };
        await conn.query(
            `INSERT INTO ops_ai_action
             (id, action_type, draft_id, draft_version, status, execution_mode, requested_by,
              input_json, input_hash, idempotency_key)
             VALUES (?, 'publish_experience', ?, ?, 'queued', 'execute', ?, ?, ?, ?)`,
            [actionId, draftId, d.draft_version, reviewer, JSON.stringify(publishInput),
             canonicalHash(publishInput), `publish_experience:${draftId}:${d.draft_version}`]);
        await conn.query(
            `UPDATE anomaly_experience_draft SET
               status = 'approved', approved_version = ?, approved_hash = ?,
               approved_by = ?, approved_at = ?, review_note = ?,
               approval_identity_assurance = ?, approval_record_id = ?,
               approved_bundle_bytes = ?, approved_bundle_hash = ?,
               publish_action_id = ?
             WHERE id = ?`,
            [d.draft_version, d.markdown_hash, reviewer, approvedAt, note || null,
             identity_assurance || 'verified_human', approval_record_id || null,
             bundleBytes, bundleHash, actionId, draftId]);
        await conn.commit();
        res.json({ success: true, draft_id: draftId, status: 'approved',
                   approved_version: d.draft_version, approved_bundle_hash: bundleHash,
                   publish_action_id: actionId });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        log && log.error('[draft-review]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

/** A08 POST .../publish — 已批准版本的手动发布或失败恢复。 */
router.post('/api/testclaw/experience-drafts/:draft_id/publish',
    identity.requireVerifiedHuman, async (req, res) => {
    const draftId = Number(req.params.draft_id);
    const [rows] = await pool.query(
        'SELECT * FROM anomaly_experience_draft WHERE id = ?', [draftId]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'DRAFT_NOT_FOUND' });
    const d = rows[0];
    // 旧版本批准不能发布新版本
    if (d.approved_version == null || d.approved_version !== d.draft_version) {
        return res.status(409).json({ success: false, error: 'APPROVAL_STALE',
            detail: { approved_version: d.approved_version, draft_version: d.draft_version } });
    }
    if (!['approved', 'publish_failed'].includes(d.status)) {
        return res.status(409).json({ success: false, error: 'NOT_PUBLISHABLE', status: d.status });
    }
    // 复用既有发布动作或新建（失败恢复 → 幂等重试）
    let actionId = d.publish_action_id;
    if (!actionId) {
        actionId = crypto.randomUUID();
        await pool.query(
            `INSERT INTO ops_ai_action (id, action_type, draft_id, draft_version, status,
               execution_mode, input_json, input_hash, idempotency_key)
             VALUES (?, 'publish_experience', ?, ?, 'queued', 'execute', '{}', ?, ?)`,
            [actionId, draftId, d.draft_version, canonicalHash({}), `publish:${draftId}:${d.draft_version}`]);
    } else {
        await pool.query(
            `UPDATE ops_ai_action SET status = 'queued', lease_owner = NULL,
               lease_expires_at = NULL, claim_request_id = NULL WHERE id = ?`, [actionId]);
    }
    await pool.query(`UPDATE anomaly_experience_draft SET status = 'publishing' WHERE id = ?`,
                     [draftId]);
    res.status(202).json({ success: true, draft_id: draftId, publish_action_id: actionId,
                           status: 'publishing' });
});

// ---------- W01/W02/W03 动作领取/心跳/结果 ----------

/**
 * W01 POST /api/testclaw/actions/:action_id/claim
 * 同 claim_request_id+owner 返回同租约；他人 → 409 ACTION_ALREADY_CLAIMED。
 */
router.post('/api/testclaw/actions/:action_id/claim', async (req, res) => {
    const actionId = req.params.action_id;
    const { claim_request_id, worker_id, mode } = req.body || {};
    if (!claim_request_id || !worker_id) {
        return res.status(400).json({ success: false, error: 'MISSING_CLAIM_FIELDS' });
    }
    if (mode && !['execute', 'reconcile'].includes(mode)) {
        return res.status(400).json({ success: false, error: 'INVALID_MODE' });
    }
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [rows] = await conn.query(
            'SELECT * FROM ops_ai_action WHERE id = ? FOR UPDATE', [actionId]);
        if (!rows.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'ACTION_NOT_FOUND' });
        }
        const act = rows[0];
        const effectiveMode = act.execution_mode || 'execute'; // 平台已存 mode 优先
        // 客户不可把 reconcile 改回 execute
        if (mode && mode !== effectiveMode) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'MODE_MISMATCH',
                                          platform_mode: effectiveMode });
        }
        // 同 claim_request_id + owner → 返回同租约
        if (act.claim_request_id === claim_request_id && act.lease_owner === worker_id) {
            await conn.rollback();
            const resp = claimResponse(act, effectiveMode);
            await attachProductAddendum(resp, act);
            await attachExperienceBundle(resp, act);
            return res.json(resp);
        }
        // 已被他人持租（未过期）→ 409
        if (act.lease_owner && act.lease_owner !== worker_id
            && act.lease_expires_at && new Date(act.lease_expires_at) > new Date()
            && act.status === 'running') {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'ACTION_ALREADY_CLAIMED',
                                          lease_owner: act.lease_owner });
        }
        const nextAttempt = (act.attempt_no || 0) + 1;
        const leaseToken = crypto.randomUUID();
        const leaseExpires = new Date(Date.now() + 10 * 60 * 1000);
        await conn.query(
            `UPDATE ops_ai_action SET
               status = ?, attempt_no = ?, claim_request_id = ?, lease_owner = ?,
               attempt_token_hash = ?, lease_expires_at = ?, execution_session_id = ?
             WHERE id = ?`,
            [effectiveMode === 'reconcile' ? 'reconciling' : 'running',
             nextAttempt, claim_request_id, worker_id, sha256Hex(leaseToken),
             leaseExpires, req.body.execution_session_id || null, actionId]);
        await conn.commit();
        const fresh = { ...act, attempt_no: nextAttempt, lease_token: leaseToken,
                        lease_expires_at: leaseExpires };
        const resp = claimResponse(fresh, effectiveMode);
        await attachProductAddendum(resp, fresh);
        await attachExperienceBundle(resp, fresh);
        res.json(resp);
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        log && log.error('[action-claim]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

/**
 * 构造经验批准封存件 approved-bundle.v2（方案 §7.4）。
 *
 * 铁律：发布只认这包不可变原件，不临时读「最新草案」（方案 :672）。
 * content 各字段照草案列取值，不臆造；传输用 base64、hash 针对规范原字节。
 * 首版经验无 target 配置 → required_targets / target_expectations 留空 []，
 * 对齐方案「离线 build 可空 target，结果最多 artifact_built」；expected_code_revision
 * 属试点 target 代码版本（P-D），首版留 null。
 *
 * @param {object} d 已渲染就绪的草案行（render_status='ready'）
 * @param {object} approval {reviewer, identityAssurance, approvalRecordId, approvedAt}
 * @returns {{bundle: object, bundleHash: string, bytes: Buffer}}
 */
function buildApprovedBundle(d, approval) {
    const content = {
        draft_id: d.id,
        draft_version: d.draft_version,
        experience_id: d.experience_id || null,
        operation: draftOperationOf(d),
        change_points: draftChangePointsOf(d),
        canonical_content_base64: d.canonical_content
            ? Buffer.from(d.canonical_content).toString('base64') : null,
        content_hash: d.content_hash || null,
        approved_markdown_base64: d.markdown_bytes
            ? Buffer.from(d.markdown_bytes).toString('base64') : null,
        markdown_hash: d.markdown_hash || null,
        renderer_version: d.renderer_version || null,
        renderer_artifact_hash: d.renderer_artifact_hash || null,
        verification_required: !!d.verification_required,
        verification_plan_bytes_base64: d.verification_plan_bytes
            ? Buffer.from(d.verification_plan_bytes).toString('base64') : null,
        verification_plan_hash: d.verification_plan_hash || null,
        plan_compiler_version: d.plan_compiler_version || null,
        plan_compiler_artifact_hash: d.plan_compiler_artifact_hash || null,
        source_hash: d.source_hash || null,
        source_machine_revision: d.source_machine_revision || null,
        // 试点 target 代码清单 hash（P-D）；首版无来源 → null
        expected_code_revision: null,
        source_feedback_version: d.source_feedback_version || null,
        expected_base_knowledge_revision: d.expected_base_knowledge_revision || null,
        target_experience_id: draftTargetOf(d),
    };
    const bundle = {
        schema_version: 'approved-bundle.v2',
        content,
        approval: {
            // 有平台批准记录 → cop；否则本地人工批准 envelope（同样不可变封存）
            approval_origin: approval.approvalRecordId ? 'cop' : 'local',
            approval_record_id: approval.approvalRecordId || null,
            reviewer_subject: approval.reviewer || null,
            identity_assurance: approval.identityAssurance || 'verified_human',
            approved_at: (approval.approvedAt instanceof Date)
                ? approval.approvedAt.toISOString() : approval.approvedAt,
        },
        // 首版经验无 target 配置；非空 target 门禁属 P-D
        required_targets: [],
        target_expectations: [],
    };
    const bytes = canonicalBytes(bundle);
    return { bundle, bundleHash: sha256Hex(bytes), bytes };
}

function claimResponse(act, mode) {
    const out = {
        action_id: act.id, attempt_no: act.attempt_no, lease_token: act.lease_token,
        lease_expires_at: act.lease_expires_at, input_hash: act.input_hash,
        input: safeJson(act.input_json, {}), mode,
    };
    // generate_experience：平台已用 AI 生成草案，产物在 result_json。
    // 并入 input.draft_content，交 worker 消费（worker 零改动）。
    if (act.action_type === 'generate_experience') {
        const result = safeJson(act.result_json, null);
        if (result && result.draft_content) {
            out.input = { ...out.input, draft_content: result.draft_content };
            if (result.verification_required !== undefined) {
                out.input.verification_required = result.verification_required;
            }
        }
    }
    // 注：经验发布动作的冻结 bundle（approved_bundle_base64 / approval_bundle_hash /
    // approved_content_hash，见实施方案 7.7）由 attachExperienceBundle 在 claim 时下发——
    // 需读草案表，故不在此同步函数内粘连。产品动作的冻结清单由 attachProductAddendum 下发。
    return { success: true, ...out };
}

/**
 * 产品动作在 claim 时并入专属附加物（approved bundle 清单等）。
 * 与经验 claimResponse 分离：只对 PRODUCT_ACTION_TYPES 生效，经验动作零影响。
 */
async function attachProductAddendum(resp, act) {
    if (!act || !productKb.PRODUCT_ACTION_TYPES.has(act.action_type)) return resp;
    try {
        const add = await productKb.loadClaimAddendum(act);
        if (add) resp.input = { ...resp.input, ...add };
    } catch (e) {
        log && log.error('[pk-claim-addendum]', e.message);
    }
    return resp;
}

/**
 * 经验发布动作在 claim 时下发冻结批准 bundle（方案 §7.4/:832-834）。
 *
 * 只对 publish_experience 生效（render/generate/安装/产品动作零影响）。封存件由 K03
 * 批准事务写入草案 approved_bundle_bytes；此处按 scheme 字段名转 base64 回传，
 * 供 COP adapter（P-D）校验「发布只认这包不可变原件」。未封存（bytes 为空）→ 不下发，
 * 不返回恒为 null 的键。
 */
async function attachExperienceBundle(resp, act) {
    if (!act || act.action_type !== 'publish_experience' || !act.draft_id) return resp;
    try {
        const [rows] = await pool.query(
            'SELECT approved_bundle_bytes, approved_bundle_hash, approved_hash'
            + ' FROM anomaly_experience_draft WHERE id = ?', [act.draft_id]);
        if (!rows.length) return resp;
        const d = rows[0];
        if (d.approved_bundle_bytes) {
            resp.approved_bundle_base64 = Buffer.from(d.approved_bundle_bytes).toString('base64');
            resp.approval_bundle_hash = d.approved_bundle_hash || null;
            resp.approved_content_hash = d.approved_hash || null;
        }
    } catch (e) {
        log && log.error('[exp-claim-bundle]', e.message);
    }
    return resp;
}

/** W02 POST .../heartbeat */
router.post('/api/testclaw/actions/:action_id/heartbeat', async (req, res) => {
    const { attempt_no, input_hash } = req.body || {};
    const [rows] = await pool.query('SELECT * FROM ops_ai_action WHERE id = ?', [req.params.action_id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'ACTION_NOT_FOUND' });
    const act = rows[0];
    if (attempt_no != null && attempt_no !== act.attempt_no) {
        return res.status(409).json({ success: false, error: 'ATTEMPT_MISMATCH' });
    }
    if (input_hash && act.input_hash && input_hash !== act.input_hash) {
        return res.status(409).json({ success: false, error: 'INPUT_HASH_MISMATCH' });
    }
    const leaseExpires = new Date(Date.now() + 10 * 60 * 1000);
    await pool.query('UPDATE ops_ai_action SET lease_expires_at = ? WHERE id = ?',
                     [leaseExpires, act.id]);
    res.json({ success: true, lease_expires_at: leaseExpires });
});

/**
 * W03 POST .../result — 按 action_type 选择 schema。
 * render → 固定原字节，平台**不**二次渲染。
 */
router.post('/api/testclaw/actions/:action_id/result', async (req, res) => {
    const actionId = req.params.action_id;
    const body = req.body || {};
    const { attempt_no, input_hash, status } = body;
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [rows] = await conn.query(
            'SELECT * FROM ops_ai_action WHERE id = ? FOR UPDATE', [actionId]);
        if (!rows.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'ACTION_NOT_FOUND' });
        }
        const act = rows[0];
        if (attempt_no != null && attempt_no !== act.attempt_no) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'ATTEMPT_MISMATCH' });
        }
        if (input_hash && act.input_hash && input_hash !== act.input_hash) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'INPUT_HASH_MISMATCH' });
        }

        // 保存回执（原 ACK）
        const resultHash = canonicalHash(body.result || {});
        await conn.query(
            `INSERT INTO ops_action_receipt
             (action_id, attempt_no, input_hash, result_hash, accepted_status, receipt_json)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [actionId, act.attempt_no, input_hash || act.input_hash, resultHash,
             status, JSON.stringify(body.result || {})]);

        if (status === 'succeeded' || (body.result && body.result.status === 'reconciled')) {
            if (productKb.PRODUCT_ACTION_TYPES.has(act.action_type)) {
                await productKb.applyProductActionSuccess(conn, act, body);
                await conn.query(
                    `UPDATE ops_ai_action SET status = 'succeeded', finished_at = NOW(),
                       result_json = ? WHERE id = ?`, [JSON.stringify(body.result || {}), actionId]);
            } else {
                await applySuccess(conn, act, body);
            }
        } else if (status === 'failed') {
            if (productKb.PRODUCT_ACTION_TYPES.has(act.action_type)) {
                await productKb.onActionFailed(conn, act, body);
            }
            await conn.query(
                `UPDATE ops_ai_action SET status = 'failed', error_code = ?,
                   error_message = ?, finished_at = NOW(), result_json = ? WHERE id = ?`,
                [body.error && body.error.code, body.error && body.error.message,
                 JSON.stringify(body.result || {}), actionId]);
            // 经验同步失败同样要落终态，否则派发门禁要白等满超时
            if (act.action_type === 'experience_sync') {
                await recordSyncOutcome(act, false, body.result || {},
                    (body.error && body.error.message) || null);
            }
        } else if (status === 'uncertain') {
            await conn.query(
                `UPDATE ops_ai_action SET status = 'reconciling', result_json = ? WHERE id = ?`,
                [JSON.stringify(body.result || {}), actionId]);
        }
        await conn.commit();
        res.json({ success: true, action_id: actionId, attempt_no: act.attempt_no,
                   accepted_status: status || 'succeeded' });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        // 显式拒绝（如 RENDER_HASH_MISMATCH）保留自身 httpStatus/code，不塌成 500
        if (e && e.httpStatus) {
            return res.status(e.httpStatus).json({ success: false, error: e.message });
        }
        log && log.error('[action-result]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

/** 按 action_type 落库成功结果。 */
async function applySuccess(conn, act, body) {
    const result = body.result || {};
    await conn.query(
      `UPDATE ops_ai_action SET status = 'succeeded', finished_at = NOW(), result_json = ?
       WHERE id = ?`, [JSON.stringify(result), act.id]);

    if (act.action_type === 'render_experience' && act.draft_id) {
        // 固定原字节：平台只存技能产出字节 + 展示预览，不二次渲染
        const mdBytes = result.markdown_bytes_base64
            ? Buffer.from(result.markdown_bytes_base64, 'base64') : null;
        const mdHash = mdBytes ? sha256Hex(mdBytes) : null;
        // hash 校验：声明的 markdown_hash 必须与字节一致
        if (result.markdown_hash && mdHash && result.markdown_hash !== mdHash) {
            throw Object.assign(new Error('RENDER_HASH_MISMATCH'), { httpStatus: 409 });
        }
        await conn.query(
            `UPDATE anomaly_experience_draft SET
               render_status = 'ready', rendered_version = draft_version,
               renderer_version = ?, renderer_artifact_hash = ?,
               markdown_bytes = ?, markdown_preview = ?, markdown_hash = ?,
               verification_required = ?, verification_support = ?,
               verification_plan_bytes = ?, verification_plan_hash = ?,
               plan_compiler_version = ?, plan_compiler_artifact_hash = ?,
               experience_id = COALESCE(experience_id, ?)
             WHERE id = ?`,
            [result.renderer_version || null, result.renderer_artifact_hash || null,
             mdBytes, result.markdown_preview || null, mdHash,
             result.verification_required ? 1 : 0, result.verification_support || null,
             result.verification_plan_bytes_base64
                ? Buffer.from(result.verification_plan_bytes_base64, 'base64') : null,
             result.verification_plan_hash || null, result.plan_compiler_version || null,
             result.plan_compiler_artifact_hash || null,
             act.experience_id || `exp:${act.draft_id}`, act.draft_id]);
    } else if (act.action_type === 'generate_experience' && act.draft_id) {
        // 生成结果：写入草案内容
        const draftContent = result.draft_content || result || {};
        const bytes = canonicalBytes(draftContent);
        await conn.query(
            `UPDATE anomaly_experience_draft SET
               draft_content_json = ?, canonical_content = ?, content_hash = ?,
               status = 'draft', draft_version = 1,
               verification_required = ?, experience_id = COALESCE(experience_id, ?)
             WHERE id = ?`,
            [JSON.stringify(draftContent), bytes, sha256Hex(bytes),
             result.verification_required ? 1 : 0, `exp:${act.draft_id}`, act.draft_id]);
    } else if (act.action_type && act.action_type.startsWith('publish') && act.draft_id) {
        await conn.query(
            `UPDATE anomaly_experience_draft SET status = 'published',
               publish_stage = ?, knowledge_revision = ?, source_commit = ?,
               artifact_id = ?, published_experience_id = ?
             WHERE id = ?`,
            [result.stage || 'observed_in_run', result.knowledge_revision || null,
             result.source_commit || null, result.artifact_id || null,
             result.experience_id || null, act.draft_id]);
        await closeAnomalyOnExperiencePublished(conn, act, result);
    } else if (act.action_type === 'experience_sync') {
        // 派发前同步的回执。经验同步请求的唯一终态写入口是 experience_sync.recordOutcome，
        // 此前没有任何代码调用它 → 同步请求永远停在 pending → waitForSync 必超时 →
        // gateBeforeDispatch 返回 SYNC_FAILED → POST /api/testclaw/tasks 恒 409。
        // recordOutcome 用模块级 pool（另一条连接），失败只记日志：
        // 不能因为它写不进去就把本次回执的事务一起回滚。
        await recordSyncOutcome(act, true, result, null);
    }
}

/**
 * 把一次 experience_sync 动作的结果写回 ops_experience_sync_request。
 * 独立 try/catch：这条 UPDATE 走的是另一条连接，失败不该影响调用方的事务。
 */
async function recordSyncOutcome(act, ok, result, errorMessage) {
    let inp = {};
    try {
        inp = typeof act.input_json === 'string'
            ? JSON.parse(act.input_json || '{}') : (act.input_json || {});
    } catch (_) { inp = {}; }
    const requestId = inp && inp.sync_request_id;
    if (!requestId) return;
    try {
        await expSync.recordOutcome(requestId, ok
            ? { ok: true, skills_version: inp.version_fingerprint || null }
            : { ok: false, error: errorMessage || 'SYNC_FAILED' });
    } catch (e) {
        if (log) log.error(`[experience_sync] 回执落库失败 request=${requestId}: ${e.message}`);
    }
}

/**
 * 经验发布成功后闭环异常。
 *
 * 为什么在这而不是在 publish 路由：publish 只建 `ops_ai_action`（`status='publishing'`），
 * 真正发布是外部 worker 领着干、结果回报到这里（`applySuccess`）。只有这里
 * 才知道"经验真的进仓库了"，路由那边只代表"请求发出去了"。
 *
 * 证据用 `result.experience_id`，没有就退回 `published_experience_id`——两者
 * 都是经验库里的真实 id，缺了任何一个就不闭环（`lifecycle.close` 会拒，
 * 这是有意的：没有证据的 done 就是假完成）。
 *
 * 连带把来源 artifact 推到 `published`（从 `submitted` 或直接 `proposed`），
 * 页面上那个按钮才不会一直挂着。
 */
async function closeAnomalyOnExperiencePublished(conn, act, result) {
    try {
        const [d] = await conn.query(
            'SELECT anomaly_id FROM anomaly_experience_draft WHERE id = ? LIMIT 1', [act.draft_id]);
        const anomalyId = d.length ? d[0].anomaly_id : null;
        if (!anomalyId) return;

        const experienceId = result.experience_id
            || (act.experience_id && !String(act.experience_id).startsWith('exp:') ? act.experience_id : null);
        if (!experienceId) {
            log && log.error(`[experience] 发布成功但没拿到 experience_id（draft=${act.draft_id}），不闭环`);
            return;
        }

        // 先取出要被推到 published 的产物 id：动作同步要按 id 找，
        // 而且得在 UPDATE 之前拿（更新后就分不出哪些是这次推的）。
        const [arts] = await conn.query(
            `SELECT id FROM ops_anomaly_artifact
              WHERE anomaly_id = ? AND kind = 'experience'
                AND status IN ('submitted', 'proposed')`, [anomalyId]);

        await conn.query(
            `UPDATE ops_anomaly_artifact
                SET status = 'published', external_url = ?
              WHERE anomaly_id = ? AND kind = 'experience'
                AND status IN ('submitted', 'proposed')`,
            [String(experienceId), anomalyId]);

        // 经验真的进仓库了 → 产生它的动作推到 exp_submitted。
        // 不做这一步，`deriveStage` 看到的还是 exp_draft_ready，
        // 页面悬在「通过待闭环」而经验其实已经发布了。
        const anomalyItem = require('./anomaly_item');
        for (const a of arts) {
            try {
                await anomalyItem.settleActionOfArtifact(conn, a.id, 'published');
            } catch (e) {
                log && log.error(`[experience] 动作同步失败 artifact=${a.id}: ${e && e.message}`);
            }
        }

        const lifecycle = require('./lifecycle');
        const closed = await lifecycle.close(conn, anomalyId, {
            reason: 'experience_published', experienceId: String(experienceId),
        });
        if (!closed.ok) {
            log && log.error(`[experience] 发布成功但闭环失败 anomaly=${anomalyId}: ${closed.message}`);
        }
    } catch (e) {
        // 闭环失败不该让已经成功的发布回报变成 500——经验真的进仓库了，
        // 回滚只会让 worker 重试一次真实的重复发布。
        log && log.error(`[experience] 发布后闭环异常: ${e && e.message}`);
    }
}

/** A09 GET /api/testclaw/actions/:action_id — 状态；受限 service 可按 attempt 查原回执。 */
router.get('/api/testclaw/actions/:action_id', async (req, res) => {
    const [rows] = await pool.query('SELECT * FROM ops_ai_action WHERE id = ?',
                                    [req.params.action_id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'ACTION_NOT_FOUND' });
    const act = rows[0];
    const out = {
        success: true, action_id: act.id, action_type: act.action_type,
        status: act.status, execution_mode: act.execution_mode,
        attempt_no: act.attempt_no, business_key: act.business_key,
        draft_id: act.draft_id, product_knowledge_draft_id: act.product_knowledge_draft_id,
        target_id: act.target_id,
        error_code: act.error_code, result: safeJson(act.result_json, null),
        created_at: act.created_at, finished_at: act.finished_at,
    };
    // 受限 service 按 attempt_no/result_hash 查询原接受回执
    if (req.query.attempt_no || req.query.result_hash) {
        out.receipts = await queryReceipts(act.id, req.query);
    }
    res.json(out);
});

async function queryReceipts(actionId, q) {
    const conds = ['action_id = ?'];
    const params = [actionId];
    if (q.attempt_no) { conds.push('attempt_no = ?'); params.push(Number(q.attempt_no)); }
    if (q.result_hash) { conds.push('result_hash = ?'); params.push(q.result_hash); }
    const [rows] = await pool.query(
        `SELECT attempt_no, input_hash, result_hash, accepted_status, accepted_at, receipt_json
         FROM ops_action_receipt WHERE ${conds.join(' AND ')} ORDER BY accepted_at DESC`, params);
    return rows.map(r => ({ ...r, receipt_json: safeJson(r.receipt_json, null) }));
}

/** A10 POST .../retry — 可恢复失败的幂等重试。 */
router.post('/api/testclaw/actions/:action_id/retry', async (req, res) => {
    const [rows] = await pool.query('SELECT * FROM ops_ai_action WHERE id = ?',
                                    [req.params.action_id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'ACTION_NOT_FOUND' });
    const act = rows[0];
    if (!['failed', 'reconciling'].includes(act.status)) {
        return res.status(409).json({ success: false, error: 'NOT_RETRYABLE',
                                      status: act.status });
    }
    await pool.query(
      `UPDATE ops_ai_action SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL,
         claim_request_id = NULL, error_code = NULL, error_message = NULL, result_json = NULL
       WHERE id = ?`,
      [act.id]);
    // generate_experience 重试：草案复位为 generating 并重新触发 AI 生成
    if (act.action_type === 'generate_experience' && act.draft_id) {
        await pool.query(
          `UPDATE anomaly_experience_draft SET status = 'generating', last_error_code = NULL,
             last_error_message = NULL, updated_at = NOW() WHERE id = ?`, [act.draft_id]);
        await pool.query('SELECT anomaly_id FROM anomaly_experience_draft WHERE id = ? LIMIT 1', [act.draft_id])
            .then(([d]) => {
                const anomalyId = d && d[0] && d[0].anomaly_id;
                if (anomalyId) {
                    draftAi.runGenerateDraft(pool, anomalyId, act.id, req.productCode)
                        .catch(err => log && log.error('[draft-generate] retry 生成异常:', err.message));
                }
            })
            .catch(err => log && log.warn('[draft-generate] retry 读取草案失败:', err.message));
    }
    res.json({ success: true, action_id: act.id, status: 'queued' });
});

function safeJson(s, dflt) {
    if (s == null) return dflt;
    if (typeof s === 'object') return s;
    try { return JSON.parse(s); } catch (_) { return dflt; }
}

module.exports = { init, router, allowedActions };
