/**
 * experience_sync.js — 下发前同步技能与经验（经验共享 · 阶段 6）
 *
 * 同步单元 = **hub 上的技能条目**，不是 git commit。技能与经验在同一仓库同一 commit，
 * hub 同步时一起带下来，所以仍然不存在"代码与经验是否兼容"的问题。
 * 执行机侧由 cs-cloud skillhub 把它落到 $CODEX_HOME/skills/，也就是运行时真正加载的位置。
 *
 * 流程（挂在 POST /api/testclaw/tasks 派发前）：
 *   ① 比对 target 的 knowledge_revision（已装技能版本基线）与平台最新版本
 *      一致 → 直接派发（零开销，常见路径）
 *      不一致 → ② 派 experience_sync 子动作（带技能列表 + 期望版本），等回执
 *                通过 → ③ 放行派发
 *                失败/超时 → **拒绝派发 SYNC_FAILED**（fail fast）
 *
 * 铁律：
 *  - 同步是派发的**前置条件**，不是后台任务；未同步不得下发（用户确认 A）；
 *  - 只同步本次要用的 target，不要求全目标一致；
 *  - 不后台轮询、不悄悄重试；失败要可诊断（回执带失败阶段）。
 */
const crypto = require('crypto');
const cfg = require('../../config');
const repo = require('./experience_repo');

let pool = null;
let log = null;

const SYNC_STATUS = { PENDING: 'pending', SUCCEEDED: 'succeeded',
                      FAILED: 'failed', TIMEOUT: 'timeout' };

function init(dbPool, logger) {
    pool = dbPool;
    log = logger || { info() {}, error() {}, warn() {} };
    repo.init(log);
    return module.exports;
}

/** 平台当前最新的技能版本（hub 上的 slug → version）。取不到则抛错。 */
async function platformVersion(slugs, opts = {}) {
    return require('./skillhub_client').latestVersions(slugs, opts);
}

/** 读 target 的当前 revision。 */
async function targetRevision(targetId) {
    const [rows] = await pool.query(
        'SELECT target_id, knowledge_revision, knowledge_synced_at FROM ops_skill_target WHERE target_id = ?',
        [targetId]);
    return rows.length ? rows[0] : null;
}

/**
 * 首次派发时把已存在的运行时补登记为技能目标。
 *
 * 生产上 ops_skill_target 可能为空（从未走过 A11 登记）。此时 assess 会一直
 * 返回 TARGET_UNKNOWN、门禁空转，执行机上的老版本技能永远得不到同步。
 * 只登记真实存在的运行时，避免探针/脏 target_id 写入垃圾行。
 */
async function autoRegisterTarget(targetId) {
    try {
        const [rt] = await pool.query(
            'SELECT id FROM ops_workspace_agent_runtime WHERE id = ? LIMIT 1', [targetId]);
        if (!rt.length) return null;
        await pool.query(
            `INSERT INTO ops_skill_target (target_id, management_mode, status, created_by)
             VALUES (?, 'managed', 'pending', 'dfx-ops-console')
             ON DUPLICATE KEY UPDATE updated_at = updated_at`,
            [targetId]);
        return await targetRevision(targetId);
    } catch (e) {
        log && log.warn('[experience-sync] 自动登记 target 失败:', e.message);
        return null;
    }
}

/**
 * 判断是否需要同步。
 *
 * 比对对象是 **技能版本**（hub 上 slug 的 version），不是 commit sha。
 * knowledge_revision 里存的是一个版本指纹：`slug@version` 用逗号连接、按 slug 排序，
 * 这样多技能的场景也能用一个字段表达"当前基线"。
 *
 * @param {string} targetId
 * @param {object} [opts] { slugs, token, workspaceId }
 * @returns {{needsSync:boolean, reason:string, wanted?:object, targetRevision?:string}}
 */
async function assess(targetId, opts = {}) {
    if (!targetId) return { needsSync: false, reason: 'NO_TARGET' };
    let t = await targetRevision(targetId);
    // 首次派发：把真实存在的运行时补登记，否则门禁永远 TARGET_UNKNOWN 空转。
    if (!t && opts.autoRegister) t = await autoRegisterTarget(targetId);
    if (!t) return { needsSync: false, reason: 'TARGET_UNKNOWN' };

    const slugs = opts.slugs && opts.slugs.length ? opts.slugs : defaultSlugs();
    let latest;
    try {
        latest = await platformVersion(slugs, { token: opts.token, workspaceId: opts.workspaceId });
    } catch (e) {
        // 平台自己拿不到最新版本 → 不阻断派发（同步能力不可用不等于版本落后）
        log && log.warn('[experience-sync] 取 hub 版本失败，跳过比对:', e.message);
        return { needsSync: false, reason: 'PLATFORM_HEAD_UNAVAILABLE', error: e.message };
    }
    if (!latest || !Object.keys(latest).length) {
        return { needsSync: false, reason: 'PLATFORM_HEAD_UNAVAILABLE',
                 error: 'hub 上未找到目标技能' };
    }
    const cur = t.knowledge_revision || null;
    const want = fingerprint(latest);
    if (cur === want) {
        return { needsSync: false, reason: 'UP_TO_DATE', wanted: latest, targetRevision: cur };
    }
    return { needsSync: true, reason: cur ? 'BEHIND' : 'NEVER_SYNCED',
             wanted: latest, targetRevision: cur };
}

/**
 * 版本指纹：slug 排序后拼 `slug@version`，再取 sha256 前 40 位十六进制。
 *
 * 为什么取摘要而不是原串：这个值要落三处定宽列 ——
 *   ops_experience_sync_request.request_key VARCHAR(191)、target_sha CHAR(40)、
 *   ops_skill_target.knowledge_revision CHAR(40)，
 * 以及 ops_ai_action.business_key VARCHAR(191)。
 * 内置模板 11 个技能时原串约 280 字符：严格模式 INSERT 直接报 1406（同步必失败），
 * 非严格模式被截断（指纹永不相等，每次派发都重同步）。40 位摘要能落进所有定宽列。
 */
function fingerprint(versions) {
    const raw = Object.keys(versions).sort()
        .map(s => `${s}@${versions[s]}`).join(',');
    return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 40);
}

/** 默认要同步的技能（可在 shenma.yaml 里覆盖）。 */
function defaultSlugs() {
    const c = cfg.loadShenmaConfig();
    return c.sync_skills || ['env-ops'];
}

/**
 * 为一个 target 同步技能到执行机。
 *
 * 幂等：request_key = `${target_id}:${版本指纹}`，重复派发复用同一请求，
 * 不会给同一 target 同一版本重复下发动作。
 *
 * ⚠ 2026-11-30 改：原实现是「派发 experience_sync 动作 → 等外部 worker 回执」。
 * 但整台机器上没有任何 worker 会领这个动作（表里 0 条记录、代码里 0 处 claim 调用），
 * 于是每次都空等 60 秒超时，派发门禁恒返回 SYNC_FAILED。
 * 现在改为：派发动作仅作留痕（万一将来有 worker 也能用），**同步本身由平台自己做**
 * —— 复用 skill_sync.syncSkills（workspace_auto_update 已在用的同一套能力）。
 *
 * @param {string} targetId
 * @param {Record<string,string>|string} wanted 期望版本（slug→version）或版本指纹
 * @param {object} [opts]
 * @returns {{ok:boolean, status:string, phase?:string, error?:string, requestId?:number}}
 */
async function syncTarget(targetId, wanted, opts = {}) {
    const versions = typeof wanted === 'string' ? null : (wanted || {});
    const fingerprintValue = typeof wanted === 'string' ? wanted : fingerprint(versions || {});
    const key = `${targetId}:${fingerprintValue}`;

    // 幂等复用：已有同 key 的成功记录 → 直接放行（不重复下发）
    const [prior] = await pool.query(
        'SELECT id, status, phase, error_detail FROM ops_experience_sync_request WHERE request_key = ?',
        [key]);
    if (prior.length && prior[0].status === SYNC_STATUS.SUCCEEDED) {
        return { ok: true, status: SYNC_STATUS.SUCCEEDED, requestId: prior[0].id,
                 reused: true };
    }

    let requestId = prior.length ? prior[0].id : null;
    if (!requestId) {
        try {
            const [ins] = await pool.query(
                `INSERT INTO ops_experience_sync_request
                 (request_key, target_id, target_sha, status) VALUES (?, ?, ?, 'pending')`,
                [key, targetId, fingerprintValue]);
            requestId = ins.insertId;
        } catch (e) {
            if (e.code !== 'ER_DUP_ENTRY') throw e;
            const [again] = await pool.query(
                'SELECT id FROM ops_experience_sync_request WHERE request_key = ?', [key]);
            requestId = again.length ? again[0].id : null;
        }
    }

    // 派发动作：仅留痕（外部 worker 若存在仍可领取），失败不阻断下面的平台内同步
    let actionId = null;
    try {
        actionId = await dispatchSyncAction(targetId, versions, fingerprintValue, requestId);
    } catch (e) {
        log && log.warn('[experience-sync] 派发动作失败（不影响平台内同步）:', e.message);
    }

    // 平台内同步：直接调 skill_sync，成功/失败立即写终态
    const done = await runSyncInProcess(targetId, versions, requestId);
    return { ...done, requestId, actionId };
}

/**
 * 平台自己把技能同步到执行机（替代「等外部 worker 回执」）。
 *
 * 数据来源：
 *   - target_id 实为 ops_workspace_agent_runtime.id → 取其 employee_id / cloud_ip
 *   - SSH 口令取该用户的 CSC 绑定（user_config.csc_cloud_password，与其它注入链路同源）
 *
 * 无论成功失败都写 ops_experience_sync_request 终态，避免请求永远停在 pending。
 */
async function runSyncInProcess(targetId, versions, requestId) {
    const fail = async (code, message) => {
        try {
            await recordOutcome(requestId, { ok: false, error: `${code}: ${message}` });
        } catch (e) {
            log && log.warn('[experience-sync] 写失败终态出错:', e.message);
        }
        return { ok: false, status: SYNC_STATUS.FAILED, phase: code, error: message };
    };

    try {
        const [rt] = await pool.query(
            'SELECT id, employee_id, cloud_ip FROM ops_workspace_agent_runtime WHERE id = ? LIMIT 1',
            [targetId]);
        if (!rt.length) return await fail('TARGET_NOT_FOUND', '执行机上没有这个工作区运行时');

        // 延迟 require：避免与 workspace_agent / skill_sync 在模块装载期互相牵扯
        const workspaceAgent = require('./workspace_agent');
        const skillSync = require('./skill_sync');

        const row = rt[0];
        const cred = await workspaceAgent.getSshCredential(row.employee_id);
        const cloudIp = row.cloud_ip || cred.cloud_ip;
        const password = cred.password;
        if (!cloudIp || !password) {
            return await fail('NO_CREDENTIAL',
                '没有找到该执行机的登录信息，请先在设置页完成 CSC 初始化');
        }

        const slugs = Object.keys(versions || {}).sort();
        const r = await skillSync.syncSkills({
            cloudIp,
            password,
            items: slugs.map(s => ({ slug: s })),
            expected: versions || {},
            force: false,
        });
        if (!r || !r.ok) {
            return await fail('SYNC_FAILED',
                (r && (r.reason || r.error)) || '技能同步失败');
        }
        await recordOutcome(requestId, { ok: true });
        return { ok: true, status: SYNC_STATUS.SUCCEEDED };
    } catch (e) {
        return await fail('SYNC_ERROR', e.message || String(e));
    }
}

/** 写一条 experience_sync 动作，供 worker 按 action_id 领取。 */
async function dispatchSyncAction(targetId, versions, fingerprintValue, requestId) {
    const actionId = crypto.randomUUID();
    const input = {
        target_id: targetId,
        skills: Object.keys(versions || {}).sort(),
        expected_versions: versions || {},
        version_fingerprint: fingerprintValue,
        sync_request_id: requestId,
    };
    const inputHash = crypto.createHash('sha256')
        .update(JSON.stringify(input)).digest('hex');
    const businessKey = `experience_sync:${targetId}:${fingerprintValue}`;
    try {
        await pool.query(
            `INSERT INTO ops_ai_action
             (id, action_type, status, target_id, input_json, input_hash, business_key,
              requested_by, execution_mode, created_at, updated_at)
             VALUES (?, 'experience_sync', 'queued', ?, ?, ?, ?, 'dfx-ops-console', 'execute',
                     NOW(), NOW())`,
            [actionId, targetId, JSON.stringify(input), inputHash, businessKey]);
    } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') {
            const [rows] = await pool.query(
                'SELECT id FROM ops_ai_action WHERE business_key = ?', [businessKey]);
            if (rows.length) return rows[0].id;
        }
        throw e;
    }
    return actionId;
}

/**
 * 派发前门禁：版本不一致则同步；同步失败 → 返回拒绝。
 *
 * @returns {{allowed:boolean, code?:string, detail?:object}}
 */
async function gateBeforeDispatch(targetId, opts = {}) {
    // 派发前的门禁是唯一能自愈的时机：target 未登记时在这里补登记并同步。
    const a = await assess(targetId, { ...opts, autoRegister: true });
    if (!a.needsSync) {
        return { allowed: true, sync: { skipped: true, reason: a.reason } };
    }
    let res;
    try {
        res = await syncTarget(targetId, a.wanted, opts);
    } catch (e) {
        log && log.error('[experience-sync] 同步发起失败:', e.message);
        return { allowed: false, code: 'SYNC_FAILED',
                 detail: { reason: 'DISPATCH_ERROR', error: repo.sanitize(e.message),
                           wanted: a.wanted, target_revision: a.targetRevision } };
    }
    if (!res.ok) {
        return { allowed: false, code: 'SYNC_FAILED',
                 detail: { reason: res.status, phase: res.phase, error: res.error,
                           wanted: a.wanted, target_revision: a.targetRevision,
                           request_id: res.requestId } };
    }
    return { allowed: true, sync: { ok: true, request_id: res.requestId,
                                   target_revision: fingerprint(a.wanted || {}) } };
}

// ---------- 回执处理（由 worker 提交结果后调用） ----------

/**
 * 记录一次同步的结果。
 * @param {number} requestId
 * @param {{ok:boolean, phase?:string, error?:string}} outcome
 */
async function recordOutcome(requestId, outcome) {
    // 兼容两种调用形状：老调用传 {ok, phase, error}；回执路径传 {status, skills_version}。
    const ok = outcome.ok !== undefined ? !!outcome.ok
        : outcome.status === SYNC_STATUS.SUCCEEDED || outcome.status === 'done'
          || outcome.status === 'succeeded';
    const status = ok ? SYNC_STATUS.SUCCEEDED : SYNC_STATUS.FAILED;
    await pool.query(
        `UPDATE ops_experience_sync_request
         SET status = ?, phase = ?, error_detail = ?, finished_at = NOW(),
             attempts = attempts + 1
         WHERE id = ?`,
        [status, outcome.phase || null,
         ok ? null : String(outcome.error || '').slice(0, 2000), requestId]);

    if (ok) {
        // 同步成功 → 更新 target 的当前版本基线（target_sha 现在存的是版本指纹）
        const [rows] = await pool.query(
            'SELECT target_id, target_sha FROM ops_experience_sync_request WHERE id = ?',
            [requestId]);
        if (rows.length) {
            const rev = outcome.skills_version || rows[0].target_sha;
            await pool.query(
                `UPDATE ops_skill_target
                 SET knowledge_revision = ?, knowledge_synced_at = NOW(), updated_at = NOW()
                 WHERE target_id = ?`,
                [rev, rows[0].target_id]);
        }
    }
    return { status };
}

/** 查 target 的知识版本状态（供 A18 knowledge-status）。 */
async function knowledgeStatus(targetId, opts = {}) {
    const t = await targetRevision(targetId);
    if (!t) return null;
    let versions = null;
    let err = null;
    try {
        const slugs = opts.slugs && opts.slugs.length ? opts.slugs : defaultSlugs();
        versions = await platformVersion(slugs, opts);
    } catch (e) {
        err = repo.sanitize(e.message);
    }
    const cur = t.knowledge_revision || null;
    const want = versions && Object.keys(versions).length ? fingerprint(versions) : null;
    return {
        target_id: targetId,
        target_revision: cur,
        platform_revision: want,
        installed_versions: versions,
        in_sync: want ? cur === want : null,
        synced_at: t.knowledge_synced_at || null,
        error: err,
    };
}

module.exports = {
    init,
    SYNC_STATUS,
    assess,
    syncTarget,
    runSyncInProcess,
    gateBeforeDispatch,
    recordOutcome,
    knowledgeStatus,
    platformVersion,
    fingerprint,
    dispatchSyncAction,
};
