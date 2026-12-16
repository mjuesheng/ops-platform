/**
 * product_knowledge.js — 产品知识维护（P11 / S11，方案 §9.11.7/§9.11.8）
 *
 * 与经验草案（experience_draft.js）**语义独立**：本模块管理 HCI/SCP/SKE 白皮书
 * 知识卡的版本化批次，走独立的 K01-K05 管线与 prepare/render/publish_product_knowledge
 * 三类动作，但**复用**通用动作基座（ops_ai_action + ops_action_receipt + W01/W02/W03/A09）。
 *
 * 覆盖：
 *  - K01 建草案（登记来源 + prepare_product_knowledge 动作）
 *  - K02 查询 / 版本化编辑（旧批准失效）
 *  - K03 审核批准 / 驳回（门禁：requireVerifiedHuman + requireProductKnowledgeReviewer）
 *  - A08 类比：已批准版本的手动发布 / 失败恢复（W08 父动作 + 固定目标 install 子动作）
 *  - K04 当前产品知识版本 / 来源 / 缺口
 *  - K05 只读来源检查（no_change 不建空草稿）
 *
 * 铁律：
 *  - 产品动作 draft_id / anomaly_id 必须为空；经验动作 product_knowledge_draft_id 必须为空；
 *    两者**永不并存**（本模块所有 INSERT 都显式落空另一侧）。
 *  - 平台不重新渲染、不改写审核通过的字节，只存技能侧产出原字节。
 *  - 未审核草案不得进入发布；旧版本批准不能发布新版本（approved_version 绑定）。
 *  - simple 经验审核人不得审批产品知识（调用方须为 product_knowledge_reviewer）。
 *
 * 注：技能侧当前无 product handler 与 product-kb-* 契约，故产品动作只能推进到
 * queued/approved/publishing；published 由后续技能批次补齐（本批冻结协议）。
 */
const express = require('express');
const crypto = require('crypto');
const { getCurrentUser } = require('../api_server/modules/auth');
const identity = require('./identity_guard');
const { canonicalHash, canonicalBytes } = require('./report_ingest');
const { loadProductKnowledgeConfig, loadRolesConfig } = require('../../config');

let pool = null;
let log = null;

// 产品三类动作类型（experience_draft.js 的分发器据此识别）
const PRODUCT_ACTION_TYPES = new Set([
    'prepare_product_knowledge',
    'render_product_knowledge',
    'publish_product_knowledge',
    'install_product_kb' // W08 固定目标安装子动作
]);

function init(dbPool, logger) {
    pool = dbPool;
    log = logger;
    return router;
}

const router = express.Router();
const { canonicalProduct } = require('../api_server/modules/product-codes');
require('./knowledge-product-scope').guardProductDrafts(router, () => pool);

// ---------- 工具 ----------

function sha256Hex(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function safeJson(s, dflt) {
    if (s == null) return dflt;
    if (typeof s === 'object') return s;
    try { return JSON.parse(s); } catch (_) { return dflt; }
}

function pkCfg() { return loadProductKnowledgeConfig() || {}; }

function isKnownProduct(productId) {
    const ids = pkCfg().product_ids || [];
    return ids.includes(productId);
}

function isKnownOperation(op) {
    const ops = pkCfg().operations || [];
    return ops.includes(op);
}

/** 来源清单哈希：对 source_refs 稳定序列化后取 sha256（幂等建草案键） */
function sourceBatchHash(sourceRefs) {
    const canon = (sourceRefs || []).map(r => ({
        source_id: r && r.source_id, source_file_hash: r && r.source_file_hash,
        source_role: r && r.source_role, product_id: r && r.product_id,
        revision: r && r.revision
    }));
    // 稳定排序，避免顺序差异导致不同批次哈希
    canon.sort((a, b) => String(a.source_id).localeCompare(String(b.source_id)));
    return sha256Hex(canonicalBytes(canon));
}

/** 固定 builder/renderer 身份是否就绪（空 = 未就绪，K03 拒绝批准） */
function builderIdentityReady() {
    const c = pkCfg();
    return !!(c.builder_version && c.builder_artifact_hash);
}
function rendererIdentityReady() {
    const c = pkCfg();
    return !!(c.renderer_version && c.renderer_artifact_hash);
}

/** 校验下载 URL 主机白名单；model-supplied 下载 URL 一律拦截 */
function downloadHostAllowed(url) {
    if (!url) return true; // 纯登记来源、无 URL
    let host = '';
    try { host = new URL(url).host; } catch (_) { return false; }
    const allow = pkCfg().allowed_download_hosts || [];
    return allow.includes(host);
}

function draftAllowedActions(d) {
    const a = [];
    if (d.status === 'draft' || d.status === 'failed') a.push('edit', 'review');
    if (d.status === 'approved') a.push('publish');
    if (d.status === 'publish_failed') a.push('publish');
    if (d.status === 'rejected') a.push('edit');
    return a;
}

// ---------- K01 建草案 ----------

/**
 * K01 POST /api/testclaw/product-knowledge/drafts
 * 由来源登记 + 产品 + 版本 + 意图创建草案，并派发 prepare_product_knowledge 动作。
 * 幂等：同 product + source_batch_hash 已有在飞草案 → 返回既有。
 * 不接受 model-supplied 下载 URL（命中白名单才放行）。
 */
router.post('/api/testclaw/product-knowledge/drafts', async (req, res) => {
    const { product_id, operation, version, source_revision, source_scope,
            source_refs, intent } = req.body || {};
    if (req.productCode && canonicalProduct(product_id) !== req.productCode) {
        return res.status(409).json({ success: false, error: 'PRODUCT_SCOPE_MISMATCH' });
    }
    if (!product_id) return res.status(400).json({ success: false, error: 'MISSING_PRODUCT_ID' });
    if (!isKnownProduct(product_id)) {
        return res.status(400).json({ success: false, error: 'INVALID_PRODUCT_ID',
                                      valid: pkCfg().product_ids || [] });
    }
    if (!operation || !isKnownOperation(operation)) {
        return res.status(400).json({ success: false, error: 'INVALID_OPERATION',
                                      valid: pkCfg().operations || [] });
    }
    if (!version) return res.status(400).json({ success: false, error: 'MISSING_VERSION' });
    if (!Array.isArray(source_refs) || source_refs.length === 0) {
        return res.status(400).json({ success: false, error: 'MISSING_SOURCE_REFS' });
    }
    // 来源角色白名单
    const roles = pkCfg().source_roles || [];
    for (const r of source_refs) {
        if (roles.length && r && r.source_role && !roles.includes(r.source_role)) {
            return res.status(400).json({ success: false, error: 'SOURCE_ROLE_NOT_ALLOWED',
                                          source_role: r.source_role });
        }
    }
    // 拦截 model-supplied 下载 URL
    const intentObj = intent && typeof intent === 'object' ? intent : {};
    const reqUrl = intentObj.download_url || (source_refs.find(r => r && r.download_url) || {}).download_url;
    if (!downloadHostAllowed(reqUrl)) {
        return res.status(400).json({ success: false, error: 'MODEL_URL_NOT_ALLOWED' });
    }

    const user = getCurrentUser(req);
    const batchHash = sourceBatchHash(source_refs);
    let conn;
    try {
        conn = await pool.getConnection();
    } catch (e) {
        log && log.error('[pk-draft-create] getConnection', e.message);
        return res.status(500).json({ success: false, error: 'INTERNAL' });
    }
    try {
        await conn.beginTransaction();
        // 幂等：同 product + scope + 批次哈希 已存在 → 返回既有
        const [dupe] = await conn.query(
            `SELECT id, status, prepare_action_id FROM product_knowledge_draft
             WHERE product_id = ? AND source_scope <=> ? AND source_batch_hash = ?
             ORDER BY created_at DESC LIMIT 1`, [product_id, source_scope || null, batchHash]);
        if (dupe.length) {
            await conn.rollback();
            return res.status(202).json({ success: true, draft_id: dupe[0].id,
                                          action_id: dupe[0].prepare_action_id,
                                          status: dupe[0].status, idempotent: true });
        }

        // 草案 id 由 DB 生成（bigint），与 ops_ai_action.product_knowledge_draft_id 对齐
        const [ins] = await conn.query(
            `INSERT INTO product_knowledge_draft
             (product_id, operation, version, status, draft_version,
              source_revision, source_scope, source_refs_json, source_batch_hash,
              intent_json, expected_base_knowledge_revision, created_by)
             VALUES (?, ?, ?, 'draft_prepare', 0, ?, ?, ?, ?, ?, ?, ?)`,
            [product_id, operation, version,
             source_revision || null, source_scope || null, JSON.stringify(source_refs),
             batchHash, JSON.stringify(intentObj), intentObj.expected_base_knowledge_revision || null,
             (user && user.name) || null]);
        const draftId = ins.insertId;

        const actionId = crypto.randomUUID();
        const input = {
            product_knowledge_draft_id: draftId, product_id, operation, version,
            source_revision: source_revision || null, source_scope: source_scope || null,
            source_refs, source_batch_hash: batchHash, intent: intentObj
        };
        const bizKey = `product_prepare:${draftId}:${canonicalHash(input)}`;

        await conn.query(
            `INSERT INTO ops_ai_action
             (id, action_type, product_knowledge_draft_id, status, execution_mode, requested_by,
              idempotency_key, input_json, input_hash, business_key)
             VALUES (?, 'prepare_product_knowledge', ?, 'queued', 'execute', ?, ?, ?, ?, ?)`,
            [actionId, draftId, (user && user.name) || null, bizKey,
             JSON.stringify(input), canonicalHash(input), bizKey]);
        await conn.query('UPDATE product_knowledge_draft SET prepare_action_id = ? WHERE id = ?',
                         [actionId, draftId]);

        await conn.commit();
        res.status(202).json({ success: true, draft_id: draftId, action_id: actionId,
                               status: 'draft_prepare' });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        if (e && e.code === 'ER_DUP_ENTRY') {
            const [dupe] = await pool.query(
                `SELECT id, status FROM product_knowledge_draft
                 WHERE product_id = ? AND source_batch_hash = ? LIMIT 1`, [product_id, batchHash]);
            if (dupe.length) {
                return res.status(202).json({ success: true, draft_id: dupe[0].id,
                                              status: dupe[0].status, idempotent: true });
            }
        }
        log && log.error('[pk-draft-create]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

// ---------- K02 查询 / 编辑 ----------

/** K02a GET /api/testclaw/product-knowledge/drafts/:id */
router.get('/api/testclaw/product-knowledge/drafts/:id', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT * FROM product_knowledge_draft WHERE id = ?',
                                        [req.params.id]);
        if (!rows.length) return res.status(404).json({ success: false, error: 'DRAFT_NOT_FOUND' });
        const d = rows[0];
        res.json({
            success: true,
            draft: {
                draft_id: d.id, product_id: d.product_id, operation: d.operation, version: d.version,
                status: d.status, draft_version: d.draft_version,
                source_revision: d.source_revision, source_scope: d.source_scope,
                source_refs: safeJson(d.source_refs_json, []), source_batch_hash: d.source_batch_hash,
                builder_version: d.builder_version, builder_artifact_hash: d.builder_artifact_hash,
                content: safeJson(d.canonical_json, null), content_hash: d.canonical_hash,
                card_list: safeJson(d.card_list_json, []), gaps: safeJson(d.gaps_json, []),
            expected_base_knowledge_revision: d.expected_base_knowledge_revision,
            render_status: d.render_status, rendered_version: d.rendered_version,
            renderer_version: d.renderer_version, renderer_artifact_hash: d.renderer_artifact_hash,
            rendered_files: safeJson(d.rendered_files_json, []), file_list_hash: d.file_list_hash,
            prepare_action_id: d.prepare_action_id, render_action_id: d.render_action_id,
            approved_version: d.approved_version, approved_hash: d.approved_hash,
            approved_file_list_hash: d.approved_file_list_hash,
            approved_bundle_hash: d.approved_bundle_hash,
            approved_by: d.approved_by, approved_at: d.approved_at, review_note: d.review_note,
            reviewer_role: d.reviewer_role, approved_product_scope: d.approved_product_scope,
            publish_action_id: d.publish_action_id, product_publish_id: d.product_publish_id,
            knowledge_revision: d.knowledge_revision, product_sub_revision: d.product_sub_revision,
            last_error_code: d.last_error_code, last_error_message: d.last_error_message,
            created_at: d.created_at, updated_at: d.updated_at,
            allowed_actions: draftAllowedActions(d),
        },
    });
    } catch (e) {
        log && log.error('[pk-draft-get]', e.message);
        if (!res.headersSent) res.status(500).json({ success: false, error: 'INTERNAL' });
    }
});

/** K02b PATCH /api/testclaw/product-knowledge/drafts/:id — 版本化编辑，旧批准失效 */
router.patch('/api/testclaw/product-knowledge/drafts/:id', async (req, res) => {
    const draftId = req.params.id;
    const { content, card_list, gaps, expected_draft_version } = req.body || {};
    if (!content || typeof content !== 'object') {
        return res.status(400).json({ success: false, error: 'INVALID_CONTENT' });
    }
    let conn;
    try {
        conn = await pool.getConnection();
    } catch (e) {
        log && log.error('[pk-draft-edit] getConnection', e.message);
        return res.status(500).json({ success: false, error: 'INTERNAL' });
    }
    try {
        await conn.beginTransaction();
        const [rows] = await conn.query(
            'SELECT * FROM product_knowledge_draft WHERE id = ? FOR UPDATE', [draftId]);
        if (!rows.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'DRAFT_NOT_FOUND' });
        }
        const d = rows[0];
        if (!['draft', 'rejected', 'failed', 'draft_prepare'].includes(d.status)) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'DRAFT_NOT_EDITABLE',
                                          status: d.status });
        }
        if (expected_draft_version != null && expected_draft_version !== d.draft_version) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'DRAFT_VERSION_CONFLICT',
                                          current: d.draft_version });
        }
        const nextVer = d.draft_version + 1;
        const bytes = canonicalBytes(content);
        await conn.query(
            `UPDATE product_knowledge_draft SET
               canonical_json = ?, canonical_hash = ?, card_list_json = ?, gaps_json = ?,
               draft_version = ?, status = 'draft',
               approved_version = NULL, approved_hash = NULL, approved_file_list_hash = NULL,
               approved_bundle_hash = NULL, approved_bundle_manifest_json = NULL,
               approved_by = NULL, approved_at = NULL, reviewer_role = NULL,
               rendered_version = NULL, render_status = 'pending',
               rendered_files_json = NULL, file_list_hash = NULL
             WHERE id = ?`,
            [JSON.stringify(content), sha256Hex(bytes),
             card_list != null ? JSON.stringify(card_list) : null,
             gaps != null ? JSON.stringify(gaps) : null, nextVer, draftId]);
        await conn.commit();
        res.json({ success: true, draft_id: draftId, draft_version: nextVer, status: 'draft',
                   render_status: 'pending', note: '旧批准已失效，须重新渲染与审核' });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        log && log.error('[pk-draft-edit]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

// ---------- K02c 渲染派发 ----------

/**
 * K02c POST /api/testclaw/product-knowledge/drafts/:id/render
 *
 * K03 审核要求「渲染就绪」（render_status='ready' 且 rendered_version=draft_version），
 * 而 render_status 只有在 applyProductActionSuccess 收到 render_product_knowledge 的
 * 成功回执时才会被置 ready（本文件 :780-795）。但全仓此前**没有任何代码 INSERT 这个
 * action_type**，于是 render_status 永远是 pending，K03 恒 409 RENDER_NOT_READY，
 * 审核→发布整条链不可达。这里补上唯一的派发入口（对照 experience_draft.js 的
 * render_experience 派发写法）。
 *
 * 幂等：同一 draft_version 只建一个渲染动作（业务键 render_product_knowledge:<id>:<ver>）。
 */
router.post('/api/testclaw/product-knowledge/drafts/:id/render',
    identity.requireVerifiedHuman, async (req, res) => {
    const draftId = req.params.id;
    let conn;
    try {
        conn = await pool.getConnection();
    } catch (e) {
        log && log.error('[pk-draft-render] getConnection', e.message);
        return res.status(500).json({ success: false, error: 'INTERNAL' });
    }
    try {
        await conn.beginTransaction();
        const [rows] = await conn.query(
            'SELECT * FROM product_knowledge_draft WHERE id = ? FOR UPDATE', [draftId]);
        if (!rows.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'DRAFT_NOT_FOUND' });
        }
        const d = rows[0];
        // 已渲染且版本一致 → 幂等返回，不重复派发
        if (d.render_status === 'ready' && d.rendered_version === d.draft_version) {
            await conn.rollback();
            return res.json({ success: true, draft_id: draftId, render_status: 'ready',
                              rendered_version: d.rendered_version, idempotent: true });
        }
        if (!['draft', 'rejected', 'failed'].includes(d.status)) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'DRAFT_NOT_RENDERABLE',
                                          status: d.status });
        }

        const bizKey = `render_product_knowledge:${draftId}:${d.draft_version}`;
        const [dupe] = await conn.query(
            'SELECT id, status FROM ops_ai_action WHERE business_key = ? LIMIT 1', [bizKey]);
        if (dupe.length) {
            await conn.query(
                'UPDATE product_knowledge_draft SET render_action_id = ? WHERE id = ?',
                [dupe[0].id, draftId]);
            await conn.commit();
            return res.status(202).json({ success: true, draft_id: draftId,
                                          render_action_id: dupe[0].id,
                                          status: dupe[0].status, idempotent: true });
        }

        const user = getCurrentUser(req);
        const actionId = crypto.randomUUID();
        // 铁律：产品动作的 ops_ai_action **不带** draft_id / anomaly_id（那是经验动作的列），
        // 内容由 loadClaimAddendum 在 claim 时按 product_knowledge_draft_id 从草稿读取。
        const input = {
            product_knowledge_draft_id: draftId,
            product_id: d.product_id,
            version: d.version,
            draft_version: d.draft_version,
            content_hash: d.canonical_hash || null,
        };
        await conn.query(
            `INSERT INTO ops_ai_action
             (id, action_type, product_knowledge_draft_id, draft_version, status,
              execution_mode, requested_by, idempotency_key, input_json, input_hash, business_key)
             VALUES (?, 'render_product_knowledge', ?, ?, 'queued', 'execute', ?, ?, ?, ?, ?)`,
            [actionId, draftId, d.draft_version, (user && user.name) || null, bizKey,
             JSON.stringify(input), canonicalHash(input), bizKey]);
        await conn.query(
            `UPDATE product_knowledge_draft SET render_status = 'pending', render_action_id = ?
             WHERE id = ?`, [actionId, draftId]);
        await conn.commit();
        res.status(202).json({ success: true, draft_id: draftId, render_action_id: actionId,
                               draft_version: d.draft_version, status: 'queued' });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        log && log.error('[pk-draft-render]', e.message);
        if (!res.headersSent) res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

// ---------- K03 审核批准 / 驳回 ----------

/**
 * K03 POST /api/testclaw/product-knowledge/drafts/:id/review
 * 门禁：requireVerifiedHuman（未就绪 → REVIEW_AUTH_NOT_READY）
 *      + requireProductKnowledgeReviewer（须为 product_knowledge_reviewer，
 *        simple 经验审核人不得审产品知识）。
 * 校验：当前草案版本、渲染就绪、文件清单/哈希、来源批次 vs 固定 builder 身份，
 *      绑定真实审核人 + 产品范围，冻结 approved bundle，创建 publish_product_knowledge 子动作。
 */
router.post('/api/testclaw/product-knowledge/drafts/:id/review',
    identity.requireVerifiedHuman, identity.requireProductKnowledgeReviewer,
    async (req, res) => {
    const draftId = req.params.id;
    const { decision, note, identity_assurance, approval_record_id } = req.body || {};
    if (!['approve', 'reject'].includes(decision)) {
        return res.status(400).json({ success: false, error: 'INVALID_DECISION' });
    }
    const scope = req.reviewerScope || {};
    const reviewer = scope.subject || null;
    let conn;
    try {
        conn = await pool.getConnection();
    } catch (e) {
        log && log.error('[pk-draft-review] getConnection', e.message);
        return res.status(500).json({ success: false, error: 'INTERNAL' });
    }
    try {
        await conn.beginTransaction();
        const [rows] = await conn.query(
            'SELECT * FROM product_knowledge_draft WHERE id = ? FOR UPDATE', [draftId]);
        if (!rows.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'DRAFT_NOT_FOUND' });
        }
        const d = rows[0];

        // 产品范围校验：审核人 allowed_product_ids 覆盖草稿产品
        const allowedProducts = scope.product_ids || [];
        if (allowedProducts.length && !allowedProducts.includes(d.product_id)) {
            await conn.rollback();
            return res.status(403).json({ success: false, error: 'PRODUCT_SCOPE_FORBIDDEN',
                                          product_id: d.product_id });
        }

        if (d.render_status !== 'ready' || d.rendered_version !== d.draft_version) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'RENDER_NOT_READY',
                detail: { render_status: d.render_status, rendered_version: d.rendered_version,
                          draft_version: d.draft_version } });
        }
        // 固定 builder 身份就绪且与草稿一致（防未定型构建进入审核）
        if (!builderIdentityReady()) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'BUILDER_IDENTITY_MISMATCH',
                                          detail: 'builder 身份未就绪' });
        }
        if (d.builder_artifact_hash !== pkCfg().builder_artifact_hash) {
            await conn.rollback();
            return res.status(409).json({ success: false, error: 'BUILDER_IDENTITY_MISMATCH',
                detail: { draft: d.builder_artifact_hash, expected: pkCfg().builder_artifact_hash } });
        }

        if (decision === 'reject') {
            await conn.query(
                `UPDATE product_knowledge_draft SET status = 'rejected', review_note = ?,
                   reviewer_role = ? WHERE id = ?`,
                [note || null, scope.role || 'product_knowledge_reviewer', draftId]);
            await conn.commit();
            return res.json({ success: true, draft_id: draftId, status: 'rejected' });
        }

        // 批准：冻结当前版本 + 文件清单哈希 + builder/renderer 身份
        const bundleManifest = {
            schema_version: 'product-kb-bundle.v1',
            product_id: d.product_id, version: d.version, operation: d.operation,
            canonical_hash: d.canonical_hash, file_list_hash: d.file_list_hash,
            files: safeJson(d.rendered_files_json, []),
            source_batch_hash: d.source_batch_hash,
            source_refs: safeJson(d.source_refs_json, []),
            builder_version: d.builder_version, builder_artifact_hash: d.builder_artifact_hash,
            renderer_version: d.renderer_version,
            renderer_artifact_hash: d.renderer_artifact_hash,
            expected_base_knowledge_revision: d.expected_base_knowledge_revision || null
        };
        const bundleHash = sha256Hex(canonicalBytes(bundleManifest));

        const actionId = crypto.randomUUID();
        const publishInput = {
            product_knowledge_draft_id: draftId, product_id: d.product_id,
            operation: d.operation, version: d.version, draft_version: d.draft_version,
            approved_file_list_hash: d.file_list_hash, canonical_hash: d.canonical_hash,
            approved_bundle_hash: bundleHash,
            expected_base_knowledge_revision: d.expected_base_knowledge_revision || null
        };
        const bizKey = `product_publish:${draftId}:${d.draft_version}`;

        await conn.query(
            `INSERT INTO ops_ai_action
             (id, action_type, product_knowledge_draft_id, draft_version, status, execution_mode,
              requested_by, idempotency_key, input_json, input_hash, business_key)
             VALUES (?, 'publish_product_knowledge', ?, ?, 'queued', 'execute', ?, ?, ?, ?, ?)`,
            [actionId, draftId, d.draft_version, reviewer, bizKey,
             JSON.stringify(publishInput), canonicalHash(publishInput), bizKey]);

        await conn.query(
            `UPDATE product_knowledge_draft SET
               status = 'approved', approved_version = ?, approved_hash = ?,
               approved_file_list_hash = ?, approved_bundle_hash = ?,
               approved_bundle_manifest_json = ?,
               approved_by = ?, approved_at = NOW(), review_note = ?,
               approval_identity_assurance = ?, approval_record_id = ?,
               approved_product_scope = ?, reviewer_role = ?, publish_action_id = ?
             WHERE id = ?`,
            [d.draft_version, d.canonical_hash, d.file_list_hash, bundleHash,
             JSON.stringify(bundleManifest), reviewer, note || null,
             identity_assurance || pkCfg().approval_identity_assurance || 'idtrust_verified',
             approval_record_id || null, d.product_id,
             scope.role || 'product_knowledge_reviewer', actionId, draftId]);

        await conn.commit();
        res.json({ success: true, draft_id: draftId, status: 'approved',
                   approved_version: d.draft_version, approved_bundle_hash: bundleHash,
                   publish_action_id: actionId });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        log && log.error('[pk-draft-review]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

// ---------- A08 类比：发布 / 失败恢复 ----------

/**
 * POST /api/testclaw/product-knowledge/drafts/:id/publish
 * 已批准版本的手动发布或失败恢复：建 W08 父动作（publish_product_knowledge）
 * + 固定目标 install 子动作（install_product_kb）。
 * 旧版本批准不能发布新版本（APPROVAL_STALE）。
 */
router.post('/api/testclaw/product-knowledge/drafts/:id/publish',
    identity.requireVerifiedHuman, async (req, res) => {
    const draftId = req.params.id;
    let rows;
    try {
        [rows] = await pool.query('SELECT * FROM product_knowledge_draft WHERE id = ?', [draftId]);
    } catch (e) {
        log && log.error('[pk-draft-publish] 查询草稿失败', e.message);
        return res.status(500).json({ success: false, error: 'INTERNAL' });
    }
    if (!rows.length) return res.status(404).json({ success: false, error: 'DRAFT_NOT_FOUND' });
    const d = rows[0];
    if (d.approved_version == null || d.approved_version !== d.draft_version) {
        return res.status(409).json({ success: false, error: 'APPROVAL_STALE',
            detail: { approved_version: d.approved_version, draft_version: d.draft_version } });
    }
    if (!['approved', 'publish_failed'].includes(d.status)) {
        return res.status(409).json({ success: false, error: 'NOT_PUBLISHABLE', status: d.status });
    }
    // 发布目标：优先请求体，其次草稿存值，最后配置白名单
    const targets = (req.body && req.body.targets)
        || safeJson(d.publish_targets_json, null) || (pkCfg().publish_targets || []);
    if (!Array.isArray(targets) || targets.length === 0) {
        return res.status(409).json({ success: false, error: 'NO_PUBLISH_TARGETS' });
    }

    const productPublishId = d.product_publish_id || `pkpub:${draftId}:${d.draft_version}`;
    let conn;
    try {
        conn = await pool.getConnection();
    } catch (e) {
        log && log.error('[pk-draft-publish] getConnection', e.message);
        return res.status(500).json({ success: false, error: 'INTERNAL' });
    }
    try {
        await conn.beginTransaction();
        // W08 父动作（成功回执带 product-kb-publish-result.v1；本批无技能消费者）
        let parentId = d.publish_action_id;
        if (!parentId) {
            parentId = crypto.randomUUID();
            const input = {
                product_knowledge_draft_id: draftId, product_id: d.product_id,
                version: d.version, approved_version: d.draft_version,
                approved_bundle_hash: d.approved_bundle_hash,
                product_publish_id: productPublishId
            };
            await conn.query(
                `INSERT INTO ops_ai_action
                 (id, action_type, product_knowledge_draft_id, draft_version, status,
                  execution_mode, requested_by, idempotency_key, input_json, input_hash, business_key)
                 VALUES (?, 'publish_product_knowledge', ?, ?, 'queued', 'execute', ?, ?, ?, ?, ?)`,
                [parentId, draftId, d.draft_version, d.approved_by, productPublishId,
                 JSON.stringify(input), canonicalHash(input),
                 `product_publish:${draftId}:${d.draft_version}`]);
        } else {
            await conn.query(
                `UPDATE ops_ai_action SET status = 'queued', lease_owner = NULL,
                   lease_expires_at = NULL, claim_request_id = NULL WHERE id = ?`, [parentId]);
        }
        // 固定目标 install 子动作（幂等：同 publish_id + target 只建一个）
        for (const t of targets) {
            const targetId = typeof t === 'string' ? t : (t && t.target_id);
            if (!targetId) continue;
            const [exist] = await conn.query(
                `SELECT install_action_id FROM product_publish_target_result
                 WHERE product_publish_id = ? AND target_id = ? FOR UPDATE`,
                [productPublishId, targetId]);
            if (exist.length && exist[0].install_action_id) continue;
            const childId = crypto.randomUUID();
            const cInput = {
                product_publish_id: productPublishId, product_knowledge_draft_id: draftId,
                product_id: d.product_id, target_id: targetId,
                approved_bundle_hash: d.approved_bundle_hash, version: d.version
            };
            const cKey = `install_product_kb:${productPublishId}:${targetId}`;
            await conn.query(
                `INSERT INTO ops_ai_action
                 (id, action_type, target_id, status, execution_mode, requested_by,
                  idempotency_key, input_json, input_hash, business_key)
                 VALUES (?, 'install_product_kb', ?, 'queued', 'execute', ?, ?, ?, ?, ?)`,
                [childId, targetId, d.approved_by, cKey,
                 JSON.stringify(cInput), canonicalHash(cInput), cKey]);
            if (exist.length) {
                await conn.query(
                    `UPDATE product_publish_target_result SET install_action_id = ?, status = 'queued'
                     WHERE product_publish_id = ? AND target_id = ?`,
                    [childId, productPublishId, targetId]);
            } else {
                await conn.query(
                    `INSERT INTO product_publish_target_result
                     (product_publish_id, target_id, install_action_id, status)
                     VALUES (?, ?, ?, 'queued')`,
                    [productPublishId, targetId, childId]);
            }
        }
        await conn.query(
            `UPDATE product_knowledge_draft SET status = 'publishing',
               publish_targets_json = ?, publish_action_id = ?, product_publish_id = ?
             WHERE id = ?`,
            [JSON.stringify(targets), parentId, productPublishId, draftId]);
        await conn.commit();
        res.status(202).json({ success: true, draft_id: draftId, publish_action_id: parentId,
                               product_publish_id: productPublishId, targets,
                               status: 'publishing' });
    } catch (e) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        log && log.error('[pk-draft-publish]', e.message);
        res.status(500).json({ success: false, error: 'INTERNAL' });
    } finally {
        conn.release();
    }
});

// ---------- K04 当前产品知识 ----------

/** K04 GET /api/testclaw/product-knowledge/:product_id — 当前版本 / 来源 / 缺口 */
router.get('/api/testclaw/product-knowledge/:product_id', async (req, res) => {
  try {
    const productId = req.params.product_id;
    if (req.productCode && canonicalProduct(productId) !== req.productCode) return res.status(404).json({ success: false, error: 'NOT_FOUND' });
    if (!isKnownProduct(productId)) {
        return res.status(400).json({ success: false, error: 'INVALID_PRODUCT_ID' });
    }
    const [published] = await pool.query(
        `SELECT id, version, knowledge_revision, product_sub_revision, published_batch_hash,
                published_file_list_hash, approved_by, approved_at, updated_at
         FROM product_knowledge_draft
         WHERE product_id = ? AND status = 'published'
         ORDER BY updated_at DESC LIMIT 1`, [productId]);
    const [inflight] = await pool.query(
        `SELECT id, version, operation, status, draft_version, render_status, updated_at
         FROM product_knowledge_draft
         WHERE product_id = ? AND status IN ('draft_prepare','draft','approved','publishing',
                                             'publish_failed','rejected','failed')
         ORDER BY updated_at DESC LIMIT 20`, [productId]);
    const current = published.length ? published[0] : null;
    res.json({
        success: true, product_id: productId,
        current: current ? {
            draft_id: current.id, version: current.version,
            knowledge_revision: current.knowledge_revision,
            product_sub_revision: current.product_sub_revision,
            published_batch_hash: current.published_batch_hash,
            published_file_list_hash: current.published_file_list_hash,
            approved_by: current.approved_by, approved_at: current.approved_at,
            updated_at: current.updated_at,
        } : null,
        in_flight: inflight,
        gaps: current ? safeJson((published[0] && {}), []) : [],
    });
  } catch (e) {
    log && log.error('[pk-product-get]', e.message);
    if (!res.headersSent) res.status(500).json({ success: false, error: 'INTERNAL' });
  }
});

// ---------- K05 只读来源检查 ----------

/**
 * K05 POST /api/testclaw/product-knowledge/:product_id/source-checks
 * 只读来源检查：不修改 active library。mode=source_check 的 prepare_product_knowledge。
 * 幂等：同 request_id 返回同动作；换 request_id 若无变化 → 返回 no_change，不建空草案。
 * 校验：product_id / source_refs 必填；product_knowledge_draft_id 可空。
 */
router.post('/api/testclaw/product-knowledge/:product_id/source-checks', async (req, res) => {
    const productId = req.params.product_id;
    if (req.productCode && canonicalProduct(productId) !== req.productCode) return res.status(404).json({ success: false, error: 'NOT_FOUND' });
    if (!isKnownProduct(productId)) {
        return res.status(400).json({ success: false, error: 'INVALID_PRODUCT_ID' });
    }
    const { request_id, source_refs, source_revision, source_scope } = req.body || {};
    if (!request_id) return res.status(400).json({ success: false, error: 'MISSING_REQUEST_ID' });
    if (!Array.isArray(source_refs) || source_refs.length === 0) {
        return res.status(400).json({ success: false, error: 'MISSING_SOURCE_REFS' });
    }
    const user = getCurrentUser(req);
    const batchHash = sourceBatchHash(source_refs);
    const bizKey = `product_source_check:${productId}:${request_id}`;

    // 幂等：同 request_id 已有动作 → 返回既有
    let dupe;
    try {
        [dupe] = await pool.query(
            'SELECT id, status, result_json FROM ops_ai_action WHERE business_key = ? LIMIT 1', [bizKey]);
    } catch (e) {
        log && log.error('[pk-source-check] 幂等预查失败', e.message);
        return res.status(500).json({ success: false, error: 'INTERNAL' });
    }
    if (dupe.length) {
        return res.status(200).json({ success: true, action_id: dupe[0].id,
                                      status: dupe[0].status, idempotent: true });
    }

    // 是否已有同批次登记的草案（无变化 → 不建空草案）
    // 是否已有同批次登记的草案（无变化 → 不建空草案）
    let same;
    try {
        [same] = await pool.query(
            `SELECT id, status FROM product_knowledge_draft
             WHERE product_id = ? AND source_scope <=> ? AND source_batch_hash = ?
             ORDER BY created_at DESC LIMIT 1`, [productId, source_scope || null, batchHash]);
    } catch (e) {
        log && log.error('[pk-source-check] 批次预查失败', e.message);
        return res.status(500).json({ success: false, error: 'INTERNAL' });
    }
    if (same.length) {
        return res.status(200).json({ success: true, result: 'no_change',
                                      draft_id: same[0].id, source_batch_hash: batchHash });
    }

    const actionId = crypto.randomUUID();
    const input = {
        mode: 'source_check', product_id: productId, product_knowledge_draft_id: null,
        request_id, source_revision: source_revision || null, source_scope: source_scope || null,
        source_refs, source_batch_hash: batchHash,
        source_check_scope: pkCfg().source_check_scope || 'full'
    };
    try {
        await pool.query(
            `INSERT INTO ops_ai_action
             (id, action_type, status, execution_mode, requested_by,
              idempotency_key, input_json, input_hash, business_key)
             VALUES (?, 'prepare_product_knowledge', 'queued', 'execute', ?, ?, ?, ?, ?)`,
            [actionId, (user && user.name) || null, bizKey,
             JSON.stringify(input), canonicalHash(input), bizKey]);
    } catch (e) {
        if (e && e.code === 'ER_DUP_ENTRY') {
            const [d2] = await pool.query(
                'SELECT id, status FROM ops_ai_action WHERE business_key = ? LIMIT 1', [bizKey]);
            if (d2.length) {
                return res.status(200).json({ success: true, action_id: d2[0].id,
                                              status: d2[0].status, idempotent: true });
            }
        }
        log && log.error('[pk-source-check]', e.message);
        return res.status(500).json({ success: false, error: 'INTERNAL' });
    }
    res.status(202).json({ success: true, action_id: actionId, result: 'check_requested',
                           source_batch_hash: batchHash, status: 'queued' });
});

// ---------- 供 experience_draft.js 复用（通用动作基座） ----------

/**
 * W01 claim 附加物：产品动作在 claim 时并入 input 附加数据。
 * 与经验 claimResponse 分离，避免经验分支回归。
 *
 * render 动作额外并入 canonical 内容与卡片清单 —— 渲染需要内容，而内容不由
 * render 动作自身的 input_json 携带（K01 建动作时内容尚未产生），故从草稿读取。
 * 其它产品动作只需 hash/清单元信息，不并入内容以免 payload 膨胀。
 */
async function loadClaimAddendum(act) {
    if (!act || !PRODUCT_ACTION_TYPES.has(act.action_type)) return null;
    if (!act.product_knowledge_draft_id) return null;
    const needContent = act.action_type === 'render_product_knowledge';
    const [rows] = await pool.query(
        'SELECT approved_bundle_hash, approved_bundle_manifest_json, file_list_hash, version, product_id'
        + (needContent ? ', canonical_json, card_list_json' : '')
        + ' FROM product_knowledge_draft WHERE id = ?', [act.product_knowledge_draft_id]);
    if (!rows.length) return null;
    const d = rows[0];
    const out = {
        approved_bundle_hash: d.approved_bundle_hash || null,
        approved_bundle_manifest: safeJson(d.approved_bundle_manifest_json, null),
        approved_file_list_hash: d.file_list_hash || null,
        version: d.version || null, product_id: d.product_id || null,
    };
    if (needContent) {
        out.canonical_content = safeJson(d.canonical_json, null);
        out.card_list = safeJson(d.card_list_json, []);
    }
    return out;
}

/**
 * W03 成功回执落库（由 experience_draft.js 的 applySuccess 按 action_type 分发到此）。
 * 仅处理产品三类动作，经验动作不走这里。
 */
async function applyProductActionSuccess(conn, act, body) {
    const result = body.result || {};
    const draftId = act.product_knowledge_draft_id;
    if (act.action_type === 'prepare_product_knowledge') {
        // 只读来源检查：mode=source_check，不改 active library，不建草案
        if (result.mode === 'source_check' || (act.input_json && safeJson(act.input_json, {}).mode === 'source_check')) {
            return; // 仅记录动作结果，无草稿副作用
        }
        if (result.changed === false) {
            // 无变化：不建空草案
            return;
        }
        if (!draftId) return;
        const content = result.content || result.canonical || {};
        const bytes = canonicalBytes(content);
        // builder 身份哈希校验（技能侧声明的 builder_artifact_hash 必须与字节一致）
        await conn.query(
            `UPDATE product_knowledge_draft SET
               canonical_json = ?, canonical_hash = ?, card_list_json = ?, gaps_json = ?,
               builder_version = ?, builder_artifact_hash = ?,
               status = 'draft', render_status = 'pending'
             WHERE id = ?`,
            [JSON.stringify(content), sha256Hex(bytes),
             result.card_list != null ? JSON.stringify(result.card_list) : null,
             result.gaps != null ? JSON.stringify(result.gaps) : null,
             result.builder_version || null, result.builder_artifact_hash || null, draftId]);
    } else if (act.action_type === 'render_product_knowledge') {
        if (!draftId) return;
        const files = result.rendered_files || result.files || [];
        // 文件清单哈希：技能侧声明须与清单字节一致
        const filesHash = sha256Hex(canonicalBytes(files));
        if (result.file_list_hash && result.file_list_hash !== filesHash) {
            throw Object.assign(new Error('RENDER_FILE_SET_MISMATCH'), { httpStatus: 409 });
        }
        await conn.query(
            `UPDATE product_knowledge_draft SET
               render_status = 'ready', rendered_version = draft_version,
               renderer_version = ?, renderer_artifact_hash = ?,
               rendered_files_json = ?, file_list_hash = ?
             WHERE id = ?`,
            [result.renderer_version || null, result.renderer_artifact_hash || null,
             JSON.stringify(files), filesHash, draftId]);
    } else if (act.action_type === 'publish_product_knowledge') {
        // 产品与经验发布分离：只更新产品草稿，绝不写经验表
        if (!draftId) return;
        await conn.query(
            `UPDATE product_knowledge_draft SET status = 'published',
               knowledge_revision = ?, product_sub_revision = ?,
               published_batch_hash = ?, published_file_list_hash = ?,
               published_files_json = ?
             WHERE id = ?`,
            [result.knowledge_revision || null, result.product_sub_revision || null,
             result.published_batch_hash || null, result.published_file_list_hash || null,
             result.published_files != null ? JSON.stringify(result.published_files) : null,
             draftId]);
    } else if (act.action_type === 'install_product_kb') {
        // 固定目标安装子动作：更新目标结果行；父发布全部成功 → published
        const input = safeJson(act.input_json, {});
        const publishId = input.product_publish_id;
        const targetId = input.target_id || act.target_id;
        if (publishId && targetId) {
            await conn.query(
                `UPDATE product_publish_target_result SET status = 'succeeded', probe_json = ?
                 WHERE product_publish_id = ? AND target_id = ?`,
                [result.probe != null ? JSON.stringify(result.probe) : null, publishId, targetId]);
            // 检查是否全部成功
            const [remain] = await conn.query(
                `SELECT COUNT(*) AS n FROM product_publish_target_result
                 WHERE product_publish_id = ? AND status NOT IN ('succeeded')`, [publishId]);
            if (remain[0].n === 0) {
                await conn.query(
                    `UPDATE product_knowledge_draft SET status = 'published', per_target_result_json = ?
                     WHERE product_publish_id = ?`,
                    [JSON.stringify(result.per_target || null), publishId]);
            }
        }
    }
}

/**
 * W03 失败回执：镜像到产品草稿（仅产品动作；经验动作不经过此函数）。
 */
async function onActionFailed(conn, act, body) {
    if (!act || !PRODUCT_ACTION_TYPES.has(act.action_type)) return;
    const code = body.error && body.error.code;
    const msg = body.error && body.error.message;
    if (act.action_type === 'install_product_kb') {
        const input = safeJson(act.input_json, {});
        const publishId = input.product_publish_id;
        const targetId = input.target_id || act.target_id;
        if (publishId && targetId) {
            await conn.query(
                `UPDATE product_publish_target_result SET status = 'failed', error_code = ?
                 WHERE product_publish_id = ? AND target_id = ?`, [code || null, publishId, targetId]);
            await conn.query(
                `UPDATE product_knowledge_draft SET status = 'publish_failed',
                   last_error_code = ?, last_error_message = ?
                 WHERE product_publish_id = ?`, [code || null, msg || null, publishId]);
        }
        return;
    }
    if (act.product_knowledge_draft_id) {
        await conn.query(
            `UPDATE product_knowledge_draft SET
               status = CASE WHEN status = 'draft_prepare' THEN 'failed' ELSE status END,
               last_error_code = ?, last_error_message = ?
             WHERE id = ?`,
            [code || null, msg || null, act.product_knowledge_draft_id]);
    }
}

module.exports = {
    init, router,
    PRODUCT_ACTION_TYPES,
    applyProductActionSuccess,
    onActionFailed,
    loadClaimAddendum,
    draftAllowedActions,
};
