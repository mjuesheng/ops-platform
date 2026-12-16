/**
 * identity_guard.js — 身份/鉴权门禁（P-C / P05，方案 §7.2/§7.3）
 *
 * 提供：
 *  - requireVerifiedHuman：人工审核/批准须已验证身份（未验证生产登录 → REVIEW_AUTH_NOT_READY）
 *  - requireOpsService：受限服务回调（allowlist + 服务身份）
 *  - nonce 单次消费（幂等重放防护）
 *
 * 现状：平台**没有**强制角色校验，身份由客户端提交。本模块提供门禁原语并在
 * 生产未就绪时显式拒绝伪造（T16/T17），不臆造身份。
 */
const crypto = require('crypto');
const { getCurrentUser } = require('../api_server/modules/auth');

// 允许的运维服务身份 allowlist（可扩展）
const OPS_SERVICE_ALLOWLIST = new Set(
    (process.env.OPS_SERVICE_ALLOWLIST || 'ops-runner,ops-diagnose').split(',').map(s => s.trim())
);

// bypass IP 白名单用的 mock 身份（config/idtrust.yaml 的 bypass_mock_user）。
// 它不是真实登录，不能算"已验证身份"。
const IDTRUST_BYPASS_USERID = '99999';

/**
 * bypass 白名单发出的 mock 用户？从这些 IP 访问时服务端拿到的就是它，
 * 任何人只要落在白名单 IP 上都能"登录"成同一个 test/99999。
 */
function isBypassMockUser(user) {
    if (!user) return false;
    const id = String(user.userid ?? user.name ?? '');
    return id === IDTRUST_BYPASS_USERID && String(user.username || '') === 'test';
}

/**
 * 是否"已验证登录"。
 *
 * 先看显式开关，它是运维的硬开关：
 *   - '1' → 强制就绪（测试、手工调试用）
 *   - '0' → 强制不就绪（应急关闭所有人工审核入口）
 * 没设时按实际登录态判定：IDTrust OAuth 回调把真实用户信息写进
 * `idtrust_user` cookie，工号是纯数字、且不是 bypass mock 用户，就算已验证。
 *
 * 历史原因：这中间很长一段时间只看环境变量，而没有任何部署配置设置它，
 * 导致经验维护库/经验草稿审核/产品知识审核从上线起就一直是 403——
 * 哪怕人刚从 IDTrust 登录成功（真实工号在 cookie 里躺着）。
 */
function isVerifiedLoginReady(req) {
    const flag = process.env.OPS_REVIEW_AUTH_READY;
    if (flag === '0') return false;
    if (flag === '1') return true;
    return isVerifiedIdentity(req ? getCurrentUser(req) : null);
}

/**
 * 这个身份能否作为"确实由 IDTrust 认证过的人"。
 * 工号必须是纯数字（IDTrust 的 name 字段就是工号），且不能是 bypass mock。
 */
function isVerifiedIdentity(user) {
    if (!user || isBypassMockUser(user)) return false;
    const id = String(user.userid ?? user.name ?? '');
    return /^\d+$/.test(id) && String(user.username || '').trim() !== '';
}

/**
 * 人工审核/批准门禁。挂到需要人工身份的路由。
 * 未就绪 → 403 REVIEW_AUTH_NOT_READY（不静默放行，不让 AI 伪造批准）。
 */
function requireVerifiedHuman(req, res, next) {
    const user = getCurrentUser(req);
    if (!user || !(user.name || user.username)) {
        return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
    }
    // 走到这里仍被拒，只有两种可能：显式关了开关，或身份是 bypass mock。
    // 分开给原因，免得人看着"未就绪"猜是不是没登录成功。
    if (!isVerifiedLoginReady(req)) {
        if (isBypassMockUser(user)) {
            return res.status(403).json({ success: false, error: 'REVIEW_AUTH_BYPASS_MOCK',
                detail: '当前是内网免登录白名单的临时身份，不能代表真实操作人。请从 IDTrust 正式登录后再操作。' });
        }
        return res.status(403).json({ success: false, error: 'REVIEW_AUTH_NOT_READY',
            detail: '身份校验未就绪：人工审核入口已被关闭。请确认已通过 IDTrust 登录。' });
    }
    req.reviewer = user;
    next();
}

/**
 * 产品知识审核门禁（K03；方案 §9.11.7/§527）。
 * **必须组合在 requireVerifiedHuman 之后**（依赖其已设 req.reviewer 且已验证登录就绪）。
 * 校验调用者是否在 product_knowledge_reviewer 允许列表内；未列出 → 403 REVIEWER_NOT_AUTHORIZED。
 * 显式记录 req.reviewerScope={role,subject,product_ids}，产品范围在 K03 内逐草稿校验。
 * fail-closed：允许列表为空 → 无人可审。
 */
function requireProductKnowledgeReviewer(req, res, next) {
    const user = req.reviewer || getCurrentUser(req);
    const subject = user && (user.name || user.username);
    if (!subject) {
        return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
    }
    let rolesCfg;
    try {
        rolesCfg = require('../../config').loadRolesConfig();
    } catch (_) {
        rolesCfg = { roles: {}, allowed_product_ids: [] };
    }
    const allow = (rolesCfg.roles && rolesCfg.roles.product_knowledge_reviewer) || [];
    if (!allow.includes(subject)) {
        return res.status(403).json({ success: false, error: 'REVIEWER_NOT_AUTHORIZED',
            detail: '调用者不在 product_knowledge_reviewer 允许列表（simple 经验审核人不得审产品知识）。' });
    }
    req.reviewerScope = {
        role: 'product_knowledge_reviewer',
        subject,
        product_ids: rolesCfg.allowed_product_ids || [],
    };
    next();
}

/**
 * 受限服务回调门禁：allowlist + 服务主体。
 */
function requireOpsService(req, res, next) {
    const subject = req.get('x-ops-service') || (req.body && req.body.service_subject);
    if (!subject || !OPS_SERVICE_ALLOWLIST.has(subject)) {
        return res.status(403).json({ success: false, error: 'SERVICE_NOT_ALLOWED',
                                      subject: subject || null });
    }
    req.serviceSubject = subject;
    next();
}

// ---------- nonce 单次消费（内存 + DB 双重；此处提供 DB 持久版） ----------

async function consumeNonce(pool, key, ttlSeconds = 3600) {
    if (!key) return { ok: false, code: 'MISSING_NONCE' };
    try {
        await pool.query(
            `INSERT INTO ops_action_receipt (action_id, attempt_no, input_hash, result_hash,
              accepted_status, receipt_json)
             VALUES (?, -1, 'nonce', ?, 'nonce_consumed', ?)`,
            [String(key).slice(0, 36), crypto.createHash('sha256').update(String(key)).digest('hex'),
             JSON.stringify({ nonce: key, ttl: ttlSeconds })]);
        return { ok: true };
    } catch (e) {
        if (e && e.code === 'ER_DUP_ENTRY') return { ok: false, code: 'NONCE_REPLAY' };
        throw e;
    }
}

module.exports = {
    requireVerifiedHuman, requireProductKnowledgeReviewer, requireOpsService,
    isVerifiedLoginReady, isVerifiedIdentity, isBypassMockUser, consumeNonce,
    OPS_SERVICE_ALLOWLIST,
};
