/**
 * anomaly_review_api.js — 异常定性趋向的人工审核接口
 *
 * 页面拿到的是"这次检查"的一组待审异常 + 一个会话：
 *   人打开报告 → 逐条看趋向/证据 → 在同一次检查的会话里问 AI → 裁决。
 */
const express = require('express');
const logger = require('../utils/logger');
const log = logger.createLogger('anomaly_review_api');
const { getCurrentUser } = require('../api_server/modules/auth');
const review = require('./anomaly_review');
const reviewBatch = require('./review_batch');
const correction = require('./anomaly_correction');
const ia = require('./item_action');
const aiSession = require('./ai_session');
const shenma = require('./shenma');
const workspaceAgent = require('./workspace_agent');
const artifact = require('./anomaly_artifact');
const credentialStore = require('./credential_store');
// 裁决带动作时要往队列里写动作行（唯一语义来源在 item_action）
const itemSvc = require('./anomaly_item');

let pool = null;

function init(dbPool) {
    pool = dbPool;
    return router;
}

/** 审核行 → 它对应的问题项。动作要挂在问题项上（ops_anomaly_action.item_id）。 */
async function loadItemOfReview(reviewId) {
    const [rows] = await pool.query(
        `SELECT i.* FROM ops_anomaly_review r
           JOIN ops_anomaly_item i
             ON i.result_id = r.result_id AND i.anomaly_id = r.anomaly_id
          WHERE r.id = ? LIMIT 1`, [reviewId]);
    return rows[0] || null;
}

/**
 * 解析「这次检查」的会话，没有就新建一个。
 *
 * 会话按**环境**共用，不按 result 各建一个：同一台机器（cluster_ip）跑多次检查，
 * 审核问答和批次处理都是同一件持续的事，分开建会话会把上下文割裂成一堆碎片。
 * 所以查找顺序是：
 *   1. 本结果的 codex_thread_id（平台下发的检查，带完整原始上下文）；
 *   2. **同 cluster_ip 下最近一个有会话的结果**——环境共用，新检查直接接上；
 *   3. 都没有 → 在设备上新建一个，回填到本结果。
 *
 * 会话挂在执行机的运行时上，所以要知道"谁的机器"：
 *   `run_owner_ref`（平台下发时有）优先；非平台下发没有，退回**审核人自己**的
 *   runtime——人是从平台点审核的，他本来就有一台执行机。
 * 两者都没有才如实失败。
 *
 * @returns {{ok:true, threadId, reused, created, owner, daemonId, token, baseUrl}}
 *        | {ok:false, code, message, detail}
 */
async function resolveCheckSession(resultId, employeeId) {
    return resolveCheckSessionOn(pool, resultId, employeeId);
}

/** 同上，但 pool 显式传入（测试用；生产走上面的包装） */
async function resolveCheckSessionOn(pool, resultId, employeeId) {
    const [rows] = await pool.query(
        `SELECT result_id, cluster_ip, run_owner_ref, codex_thread_id
           FROM testclaw_results_new WHERE result_id = ?`, [resultId]);
    if (!rows.length) return { ok: false, code: 'RESULT_NOT_FOUND', message: '结果不存在' };
    const r = rows[0];

    // 环境级复用：同集群其它检查已经开过会
    let threadId = r.codex_thread_id || null;
    let reusedFrom = threadId ? 'this_result' : null;
    if (!threadId && r.cluster_ip) {
        const [sib] = await pool.query(
            `SELECT codex_thread_id FROM testclaw_results_new
              WHERE cluster_ip = ? AND codex_thread_id IS NOT NULL AND codex_thread_id <> ''
              ORDER BY id DESC LIMIT 1`, [r.cluster_ip]);
        if (sib.length) { threadId = sib[0].codex_thread_id; reusedFrom = 'same_env'; }
    }

    const owner = r.run_owner_ref || (employeeId ? String(employeeId) : '') || null;
    if (!owner) {
        return { ok: false, code: 'NO_OWNER',
                 message: '结果上没有执行机所有者，也没有当前审核人，无法定位会话所在机器' };
    }
    const chosen = await workspaceAgent.getMyRuntime(
        await resolveBuiltinAgentId(), String(owner));
    if (!chosen || !chosen.daemon_id) {
        return { ok: false, code: 'NO_RUNTIME',
                 message: `执行机 ${owner} 的工作区未就绪，无法投递（需先在设置页初始化执行机）` };
    }
    const base = await shenma.getValidToken(pool, String(owner));
    if (!base || !base.token) {
        return { ok: false, code: 'NO_TOKEN', message: `执行机 ${owner} 无可用 token` };
    }
    const ctx = { owner: String(owner), daemonId: chosen.daemon_id,
                  token: base.token, baseUrl: base.baseUrl,
                  workspacePath: chosen.workspace_path || null };

    // 库里没记录时，回执行机按目录反查巡检会话（历史数据只有这条活路）。
    // 匹配靠首条消息是不是巡检提示词，而不是会话标题——标题会被设备改写。
    // 找到就补写回本结果，之后都走正常复用。
    if (!threadId) {
        const found = await findRunSessionOnDevice(ctx);
        if (found) {
            await pool.query(
                `UPDATE testclaw_results_new SET codex_thread_id = ?
                  WHERE result_id = ? AND (codex_thread_id IS NULL OR codex_thread_id = '')`,
                [found, resultId]);
            threadId = found;
            reusedFrom = 'device_lookup';
            log.info(`[Review] 反查到 ${resultId} 的巡检会话 ${found}，已补写回结果`);
        }
    }

    if (threadId) {
        return Object.assign({ ok: true, threadId, reused: true, created: false,
                               reusedFrom, hasContext: reusedFrom === 'this_result' }, ctx);
    }

    // 新建会话**必须带 directory**（运行时绑定的 workspace_path）：不传设备直接 400，
    // 传空/传错则会落到设备默认目录，之后按目录过滤就找不到自己刚建的会话。
    if (!ctx.workspacePath) {
        return { ok: false, code: 'NO_WORKSPACE_PATH',
                 message: `执行机 ${owner} 的运行时没有工作目录，无法新建会话` };
    }
    const resp = await aiSession.proxyToDevice(
        chosen.daemon_id, '/api/v1/conversations',
        { method: 'POST', token: base.token, base_url: base.baseUrl,
          body: { directory: ctx.workspacePath } });
    if (resp.status !== 200 && resp.status !== 201) {
        return { ok: false, code: 'CREATE_SESSION_FAILED',
                 message: `创建设备会话失败（HTTP ${resp.status}）`, detail: resp.json || resp.text };
    }
    const j = resp.json || {};
    const newId = j.id || j.session_id || j.cid
        || (j.data && (j.data.id || j.data.session_id || j.data.cid));
    if (!newId) {
        return { ok: false, code: 'CREATE_SESSION_FAILED',
                 message: '设备返回里没有会话 id', detail: j };
    }

    // 新建的审核会话**不回写 codex_thread_id**。
    //
    // 那一列属于运维巡检自己的会话（原始上下文在那里：环境信息、测试套、
    // 全部账号），列表的「AI 会话」也指向它。以前这里把新建的审核会话写进去、
    // 还顺手扩散到同集群所有空行，等于用空会话顶替了有上下文的运维会话——
    // 列表点开是审核会话，AI 下发时也丢了原始上下文。
    //
    // 审核会话只用于这一次投递（批次/裁决），靠返回值使用，不落库。
    // 根因是巡检下发时没把会话 id 记下来，已在 ai.js 的 chat 路径里修掉。
    log.warn(`[Review] ${resultId}（${r.cluster_ip || '-'}）没有运维会话记录，` +
        `临时新建审核会话 ${newId}；该会话不写入 codex_thread_id`);
    return Object.assign({ ok: true, threadId: String(newId), reused: false, created: true,
                           reusedFrom: 'created', hasContext: false }, ctx);
}

/**
 * 往指定会话发一条消息（会话与 token 由 resolveCheckSession 给出）。
 *
 * 请求体必须是 `{parts:[{type:'text',text}], agent}`——设备只认这个结构，
 * 传 `{prompt}` 会被直接 400。`agent` 取配置里的 ai_agent（默认 Default）。
 */
/**
 * 回设备上按目录找这条检查的巡检会话。
 *
 * 历史数据（本修复之前下发的巡检）没有把会话 id 记到结果上，只能这样找回来。
 * 判据是**首条用户消息**是不是巡检提示词，不用标题——设备会把标题改写成
 * 「【审核结论】…」这类摘要，按标题匹配会挑错（这正是之前的坑）。
 * 同一目录可能有多次巡检，取会话本身最新的那条。
 */
async function findRunSessionOnDevice(ctx) {
    if (!ctx.workspacePath) return null;
    let list;
    try {
        const resp = await aiSession.proxyToDevice(
            ctx.daemonId, '/api/v1/conversations?directory=' + encodeURIComponent(ctx.workspacePath),
            { method: 'GET', token: ctx.token, base_url: ctx.baseUrl });
        if (resp.status !== 200) return null;
        const j = resp.json || {};
        list = Array.isArray(j) ? j : (j.data || j.items || j.conversations || []);
    } catch (e) {
        log.warn(`[Review] 列会话失败 ${ctx.workspacePath}: ${e.message}`);
        return null;
    }
    const rows = (list || []).filter(c => c && c.id).sort((a, b) =>
        (Number(b.createdAt || b.created_at || 0) - Number(a.createdAt || a.created_at || 0)));
    for (const c of rows) {
        try {
            const mr = await aiSession.proxyToDevice(
                ctx.daemonId, `/api/v1/conversations/${encodeURIComponent(c.id)}/messages`,
                { method: 'GET', token: ctx.token, base_url: ctx.baseUrl });
            if (mr.status !== 200) continue;
            const mj = mr.json || {};
            const msgs = Array.isArray(mj) ? mj : (mj.messages || mj.data || mj.items || []);
            const firstUser = (msgs || []).find(m => ((m.info && m.info.role) || m.role) === 'user');
            const text = firstUser
                ? ((firstUser.parts || []).map(p => p.text || p.content || '').join('')
                   || firstUser.text || firstUser.content || '')
                : '';
            if (/env-ops/.test(String(text))) return String(c.id);
        } catch (e) {
            /* 单个会话读失败不影响其它候选 */
        }
    }
    return null;
}

async function promptThread(ctx, text) {
    // 先问一句会话空不空。
    //
    // 设备的 prompt/async 对正在跑的会话也回 200 accepted，但它开新一轮时
    // 会**打断当前 turn**（rollout 里是 `turn_aborted reason=interrupted`）。
    // 只信投递返回码的话，平台会记成"已下发"，而执行机上那一轮被冲掉、
    // 新提示词所在的 turn 又是被中断的，永远不会产生回执——人看到的就是
    // "点了下发，什么都没发生"。宁可在这里拒掉，让人稍后重投。
    const probe = await aiSession.conversationBusy(ctx.daemonId, ctx.threadId,
        { token: ctx.token, base_url: ctx.baseUrl });
    if (probe.ok && probe.busy) {
        // 指引写到文案里：state 卡在 active 时平台没有解除手段，能动手的地方
        // 只有 shenma 平台（可在那里中断会话）。不说清楚，人只会反复重试。
        return { ok: false, code: 'THREAD_BUSY',
                 message: `执行机会话仍在运行上一轮（state=${probe.state}），本次未下发以免打断它。`
                     + '若确实需要中断那一轮，请到 shenma.sangfor.com.cn 处理后再重投',
                 detail: { threadId: ctx.threadId, state: probe.state } };
    }
    // 探不到忙闲不等于空闲，但也不能因此让整批永远发不出去：
    // 记一笔日志后照常投递，由回执/超时回收兜底。
    if (!probe.ok) {
        log.warn(`[Review] 会话忙闲探测失败（${probe.reason}），仍按原样投递 ${ctx.threadId}`);
    }
    const resp = await aiSession.proxyToDevice(
        ctx.daemonId,
        `/api/v1/conversations/${encodeURIComponent(ctx.threadId)}/prompt/async`,
        { method: 'POST', token: ctx.token, base_url: ctx.baseUrl,
          body: { parts: [{ type: 'text', text }],
                  agent: require('../../config').loadShenmaConfig().ai_agent || 'Default' } });
    if (resp.status !== 200 && resp.status !== 202) {
        return { ok: false, code: 'DEVICE_REJECTED',
                 message: `设备拒绝投递（HTTP ${resp.status}）`, detail: resp.json || resp.text };
    }
    return { ok: true, threadId: ctx.threadId };
}

/**
 * 往「这次检查」的会话发一条消息，供裁决投递使用。
 * 没有会话时自动按环境新建（见 resolveCheckSession），不再直接报 NO_SESSION。
 */
async function sendPromptToCheck(resultId, text, employeeId) {
    const ctx = await resolveCheckSession(resultId, employeeId);
    if (!ctx.ok) return ctx;
    log.info(`[Review] 投递到会话 ${ctx.threadId}（${ctx.reused ? '复用' + ctx.reusedFrom : '新建'}）`);
    const r = await promptThread(ctx, text);
    return Object.assign(r, { threadId: ctx.threadId, created: ctx.created });
}

/** 预置工作区模板 id（会话/daemon 绑定在它上面） */
let builtinAgentIdCache = null;
async function resolveBuiltinAgentId() {
    if (builtinAgentIdCache) return builtinAgentIdCache;
    const t = await workspaceAgent.getBuiltinTemplate();
    builtinAgentIdCache = t ? Number(t.id) : null;
    return builtinAgentIdCache;
}

const router = express.Router();

/**
 * 路由上的 :resultId 允许是自增 id 或 result_id 字符串。
 *
 * 前端详情页拿的是 `#testclaw-detail?id=<自增id>`（和它调别的接口一致），
 * 而审核数据是按 result_id 关联的；在这里统一归一，前端不用记两套 id。
 */
async function resolveResultId(param) {
    if (!param || !/^\d+$/.test(param)) return param;
    const [rows] = await pool.query(
        'SELECT result_id FROM testclaw_results_new WHERE id = ?', [param]);
    return rows.length ? rows[0].result_id : param;
}

function actor(req) {
    try {
        const u = getCurrentUser(req);
        return u ? { id: String(u.employeeId || u.userid || u.id || '') , raw: u } : null;
    } catch (_) {
        return null;
    }
}

/**
 * 下发给执行机的回执地址前缀。
 * 优先用配置（生产是 http://cop.sangfor.com）；没配就按当前请求的 Host 推，
 * 避免提示词里出现 `{PLATFORM_BASE}` 让执行机自己猜（猜错就是 404）。
 */
function platformBaseUrl(req) {
    const configured = String(
        (require('../../config').loadShenmaConfig() || {}).dfx_ops_console_base_url || '').trim();
    if (configured) return configured.replace(/\/+$/, '');
    const first = (v) => String(v || '').split(',')[0].trim();
    const proto = first(req.headers['x-forwarded-proto']) || req.protocol || 'http';
    const host = first(req.headers['x-forwarded-host']) || first(req.headers.host);
    return host ? `${proto}://${host}` : '';
}

/**
 * 把请求体里的动作输入统一成 decide() 要的结构。
 *
 * `action` 有两种形态：
 *   1. 完整对象 {action:[...], note, target_disposition, review_before_submit}
 *   2. 裸数组 ['diagnose', ...]
 * 旧代码只按形态 2 解析，形态 1 会把整个对象当动作名，
 * 报 "未知动作 [object Object]"。这里两种都认。
 */
function normalizeActionInput(body) {
    const a = body && body.action;
    if (!a) return null;
    const isObj = !Array.isArray(a) && typeof a === 'object';
    const actions = isObj ? a.action : a;
    if (!actions) return null;
    return {
        action: actions,
        note: (isObj ? a.note : null) || body.action_note || body.note || null,
        target_disposition: (isObj ? a.target_disposition : null) || body.target_disposition || null,
        target_verdict: (isObj ? a.target_verdict : null) || body.target_verdict || null,
        // 「修改后提交」要不要先交回人复核；两种形态都支持
        review_before_submit: !!(isObj ? a.review_before_submit : body.review_before_submit),
    };
}

/**
 * GET /api/testclaw/results/:resultId/reviews
 *
 * 一条巡检结果的全部审核记录（含异常内容，页面直接渲染）。
 */
router.get('/api/testclaw/results/:resultId/reviews', async (req, res) => {
    try {
        const resultId = await resolveResultId(req.params.resultId);
        await backfillPendingReviews(resultId);
        const rows = await review.listByResult(pool, resultId);
        res.json({ success: true, reviews: rows });
    } catch (e) {
        log.error(`查询审核记录失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'QUERY_FAILED', message: e.message });
    }
});

/**
 * 补齐"有趋向但没有待审记录"的条目。
 *
 * 入库时 `report_ingest.ensurePendingReviews` 本来就会建，所以正常情况下
 * 这里一条都不会补。会缺的只有两种情况：入库时该条被跳过（单条失败不拖垮
 * 整份报告），或历史上审核表被清空过而异常行还在。
 *
 * 之所以放在**读路径**而不是让页面点按钮：对使用者来说"有结论就有待审记录"
 * 是这个系统的常识，让他先点一下"生成待审记录"才能审，纯属多余的一步。
 * 缺记录是我们自己的数据缺口，自己补上就是了。
 *
 * 幂等（ensureReviewRow 内部判重），并发重复调用最多多跑一次 SELECT。
 */
async function backfillPendingReviews(resultId) {
    try {
        // verdict 必须取：ensureReviewForPendingWork 靠它判断「无需处理」，
        // 不取的话那道闸门看不见 verdict，会把不该审的条目又补回来。
        // 带上问题项 id 与草稿：重新诊断出草稿的「无需处理」条目要走回流，
        // 不能只按判断跳过（否则详情页永远停在「待审记录正在生成」）。
        const [rows] = await pool.query(
            `SELECT a.id, a.result_id, a.verdict, a.disposition, a.disposition_confidence,
                    a.disposition_evidence, a.diagnosis_note, a.type, a.description,
                    a.source_uuid,
                    i.id AS item_id, i.process_state AS item_process_state,
                    i.stage AS item_stage,
                    EXISTS(
                        SELECT 1 FROM ops_anomaly_artifact art
                         WHERE art.anomaly_id = a.id AND art.status = 'proposed'
                    ) AS has_proposed
               FROM testclaw_anomalies a
               LEFT JOIN ops_anomaly_item i ON i.anomaly_id = a.id
              WHERE a.result_id = ? AND a.is_current = 1
                AND a.disposition IS NOT NULL AND a.disposition <> ''
                AND NOT EXISTS (
                    SELECT 1 FROM ops_anomaly_review r
                     WHERE r.result_id = a.result_id AND r.anomaly_id = a.id)`,
            [resultId]);
        for (const a of rows) {
            // 不再只看 verdict：存在草稿/待审行就把「无需处理」回流到审核线。
            const r = await review.ensureReviewForPendingWork(pool, {
                resultId, anomalyId: a.id, itemId: a.item_id, anomaly: a,
            });
            if (r.promoted) {
                log.info(`补齐待审记录（草稿回流）anomaly=${a.id}`
                    + ` review=${r.review ? r.review.id : '-'}`);
            } else if (r.created) {
                log.info(`补齐待审记录 anomaly=${a.id} review=${r.review.id}`);
            }
        }
    } catch (e) {
        // 补不齐也不能让列表报错——列表本身还有内容可看
        log.warn(`补齐待审记录失败 result=${resultId}: ${e.message}`);
    }
}

/**
 * GET /api/testclaw/results/:resultId/review-session
 *
 * 这次检查用哪个会话。没有原会话（非平台下发）时返回 needsNewSession + 说明，
 * **不是错误**——调 POST 建一个再回填即可。
 */
router.get('/api/testclaw/results/:resultId/review-session', async (req, res) => {
    try {
        // 只读解析：能复用就报复用（含"同环境已有会话"），没有则说明会自动新建，
        // 但**不在这里建**——建会话要动设备，查询接口不该有副作用。
        const resultId = await resolveResultId(req.params.resultId);
        const [rows] = await pool.query(
            `SELECT result_id, cluster_ip, run_owner_ref, codex_thread_id
               FROM testclaw_results_new WHERE result_id = ?`, [resultId]);
        if (!rows.length) {
            return res.status(404).json({ success: false, code: 'NOT_FOUND', message: '结果不存在' });
        }
        const r = rows[0];
        let threadId = r.codex_thread_id || null;
        let reusedFrom = threadId ? 'this_result' : null;
        if (!threadId && r.cluster_ip) {
            const [sib] = await pool.query(
                `SELECT codex_thread_id FROM testclaw_results_new
                  WHERE cluster_ip = ? AND codex_thread_id IS NOT NULL AND codex_thread_id <> ''
                  ORDER BY id DESC LIMIT 1`, [r.cluster_ip]);
            if (sib.length) { threadId = sib[0].codex_thread_id; reusedFrom = 'same_env'; }
        }
        if (threadId) {
            return res.json({ success: true, ok: true, reused: true, created: false,
                hasContext: reusedFrom === 'this_result', threadId, reusedFrom,
                note: reusedFrom === 'same_env'
                    ? '复用同一环境其它检查的会话（环境共用，无本次检查的原始上下文）'
                    : '复用本次检查的会话，带完整原始上下文' });
        }
        res.json({ success: true, ok: true, reused: false, created: false, hasContext: false,
            needsNewSession: true, willAutoCreate: true,
            note: '本结果和同一环境都没有会话；下发时会自动在当前执行机上新建一个，'
                + '并回填给本环境的所有检查共用。新建的会话没有这次检查的原始上下文，'
                + 'AI 只能依据报告数据回答。' });
    } catch (e) {
        log.error(`解析审核会话失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'QUERY_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/results/:resultId/review-session
 * body: { thread_id }
 *
 * 平台为非下发的检查新建会话后，把 id 回填到结果上。
 */
router.post('/api/testclaw/results/:resultId/review-session', async (req, res) => {
    try {
        const threadId = (req.body && req.body.thread_id) || '';
        if (!threadId) {
            return res.status(400).json({ success: false, code: 'MISSING_THREAD_ID',
                message: '缺少 thread_id' });
        }
        const r = await review.bindSession(pool, await resolveResultId(req.params.resultId), threadId);
        res.json(Object.assign({ success: true }, r));
    } catch (e) {
        log.error(`回填审核会话失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/reviews/:id/decide
 * body: {
 *   status: 'approved'|'rejected',
 *   note,
 *   action: 'recollect_log' | ['recollect_log', 'recheck'],   // 可单个也可多个（有序）
 *   action_note, target_disposition, target_verdict,
 * }
 */
router.post('/api/testclaw/reviews/:id/decide', async (req, res) => {
    try {
        const me = actor(req);
        if (!me || !me.id) {
            return res.status(401).json({ success: false, code: 'NO_EMPLOYEE',
                message: '无法识别当前用户' });
        }
        const b = req.body || {};
        // 动作集按阶段校验：通过 = 诊断后待审核那一套，驳回 = 驳回修正那一套。
        // 前端可以显式给 stage，不给就按通过/驳回推导——但绝不默认放开。
        const stage = b.stage || (b.status === 'approved'
            ? ia.STAGE.REVIEW_PENDING_DIAGNOSED : ia.STAGE.REJECT_FIXING);
        const actIn = normalizeActionInput(b);
        // 审核行只记「决定了什么」，动作本身要进 ops_anomaly_action——
        // 那里才是队列。不写的话页面显示"已决定"却看不到动作行：
        // 撤回条没有 queued 动作可撤、下发预览也没有内容可列，
        // 人再点一次决定会被 409 ALREADY_DECIDED 挡住，等于锁死。
        const acts = (actIn && (Array.isArray(actIn.action) ? actIn.action : [actIn.action]))
            || [];
        const item = acts.length ? await loadItemOfReview(req.params.id) : null;
        if (item) {
            const [busy] = await pool.query(
                `SELECT id, group_id, state FROM ops_anomaly_action
                  WHERE item_id = ? AND state IN (?, ?) ORDER BY id DESC LIMIT 1`,
                [item.id, ia.STATE.QUEUED, ia.STATE.RUNNING]);
            if (busy.length) {
                return res.status(409).json({ success: false, code: 'GROUP_IN_FLIGHT',
                    message: `这条上还有一组动作没走完（group=${busy[0].group_id}，状态 ${busy[0].state}）`,
                    group_id: busy[0].group_id });
            }
        }

        const r = await review.decide(pool, req.params.id, {
            status: b.status, decidedBy: me.id, note: b.note, stage,
            // 驳回必须带下一步动作（recollect_log / recheck / change_disposition / ...），
            // 只给理由的话执行机只能猜人要它干什么。
            //
            // `action` 有两种形态，都要认：
            //   1. 完整对象 {action:[...], note, target_disposition, review_before_submit}
            //      —— 新版页面就是这么发的
            //   2. 裸数组 ['diagnose', ...] —— 老调用方和脚本
            // 只按形态 2 解析会把形态 1 整个对象当成"动作名"，报
            // "未知动作 [object Object]"。
            action: actIn,
        });
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });

        // 裁决已落库，接着把动作写进队列（ops_anomaly_action）。
        // 放在裁决之后：裁决失败（重复、越权）时不该留下无人认领的动作行。
        let queued = null;
        if (item && acts.length) {
            const planned = await itemSvc.planItemActions(pool, {
                itemId: item.id,
                actions: acts,
                note: b.note || null,
                targetDisposition: (actIn && actIn.target_disposition) || null,
                targetVerdict: (actIn && actIn.target_verdict) || null,
                reviewBeforeSubmit: !!(actIn && actIn.review_before_submit),
            });
            if (!planned.ok) {
                // 裁决已经写进去了，动作没写——这必须是**可见的错误**，
                // 不能静默：库里会停在"已决定但没有动作"的半截状态。
                log.error(`裁决已记录但动作未入队（review=${req.params.id}): ${planned.message}`);
                return res.status(500).json({ success: false, code: 'QUEUE_FAILED',
                    message: `裁决已记录，但动作没能进队列：${planned.message}。请联系管理员核对`,
                    review: r });
            }
            queued = planned;
        }

        // 按钮就是决策，落库即生效。动作入队后**不再单独投递**——
        // 它们只能从「下发整批处理」出去一次，否则会与批次重复下发。
        // 投递失败也**不回滚裁决**：人已经定了，只是送达没到位，页面据此提示重投。
        const me2 = actor(req);
        const d = await review.deliverDecision(
            { pool, sendPrompt: (rid, text) => sendPromptToCheck(rid, text, me2 && me2.id) },
            req.params.id, b.note);
        res.json(Object.assign({ success: true }, r, {
            queued: queued
                ? { group_id: queued.groupId, actions: queued.actions, stage: queued.stage }
                : null,
            delivery: d.notRequired
                ? { status: 'not_required', reason: d.queuedOnly ? 'queued_for_batch' : 'no_action' }
                : (d.ok
                    ? { status: 'delivered', threadId: d.threadId, prompt: d.prompt }
                    : { status: 'failed', code: d.code, message: d.message, detail: d.detail, prompt: d.prompt }),
        }));
    } catch (e) {
        log.error(`裁决失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/reviews/:id/redeliver
 *
 * 裁决成功但投递失败（执行机离线、会话缺失等）后重投。
 * 前提是已经裁决过；重复投递是允许的（幂等只在"别再写一次裁决"这一层）。
 */
router.post('/api/testclaw/reviews/:id/redeliver', async (req, res) => {
    try {
        const note = (req.body && req.body.note) || null;
        const me = actor(req);
        const d = await review.deliverDecision(
            { pool, sendPrompt: (rid, text) => sendPromptToCheck(rid, text, me && me.id) },
            req.params.id, note);
        if (!d.ok) return res.status(d.httpStatus || 400).json({ success: false, ...d });
        res.json({ success: true, delivery: { status: 'delivered', threadId: d.threadId } });
    } catch (e) {
        log.error(`重投裁决失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/reviews/:id/resubmit
 *
 * 驳回后 AI 重查再提审：旧行 superseded，新开一条 pending。
 * body 可带新的倾向字段（disposition/confidence/evidence/diagnosis_note）。
 */
router.post('/api/testclaw/reviews/:id/resubmit', async (req, res) => {
    try {
        const r = await review.resubmit(pool, req.params.id, req.body || {});
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });
        res.json(Object.assign({ success: true }, r));
    } catch (e) {
        log.error(`重新提审失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/anomalies/:anomalyId/reopen
 *
 * 已闭环的异常重新打开 → 回到待审核。
 *
 * 闭环是单向门（提了 issue / 发了经验 / 判无效都是既成事实），但判断可能错。
 * 这条入口让人把结论退回重审。已提交的 issue_url / experience_id 保留——
 * 它们确实发生过，重新打开只是说"这一轮的结论要重审"，不是否认发生过。
 */
router.post('/api/testclaw/anomalies/:anomalyId/reopen', async (req, res) => {
    try {
        const me = actor(req);
        const r = await review.reopenAnomaly(pool, req.params.anomalyId,
            (me && me.id) || null);
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });
        res.json(Object.assign({ success: true }, r));
    } catch (e) {
        log.error(`重新打开异常失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

// ============== 批次：一个环境一次下发给执行机 ==============
//
// 人审完一个环境 → 一次性下发整批 → AI 在会话里连续处理 → 逐条回执 → 平台记进度。
// 不按单条下发：一个人管 10 套环境、每套 15 条，单条要排 15 次队，没法用。

/** 批次投递的 sendPrompt 适配：复用 check 的会话定位逻辑，但文案是整批的 */
async function sendBatchPrompt(batchId, text, ctx) {
    // ctx.ownerId 是发起下发的审核人：非平台下发的结果没有 run_owner_ref，
    // 退回用他的执行机建会话，否则整批永远送不出去。
    return sendPromptToCheck(ctx.resultId, text, ctx.ownerId);
}

/**
 * GET /api/testclaw/results/:resultId/batches
 * 该结果的批次列表（含进度），页面用来显示"上次下发处理到哪了"。
 */
router.get('/api/testclaw/results/:resultId/batches', async (req, res) => {
    try {
        const resultId = await resolveResultId(req.params.resultId);
        const rows = await reviewBatch.listBatches(pool, resultId);
        res.json({ success: true, batches: rows });
    } catch (e) {
        log.error(`查批次列表失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'READ_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/results/:resultId/batches
 * body: {
 *   review_ids?: [1,2,3],       不传则取该结果所有"已裁决未处理"的行
 *   correction_ids?: [4,5],     不传则取该结果所有待下达的纠正
 * }
 *
 * 建批 + 立即投递。**审核条目与纠正条目混装同一批**：一类按处置路径干活
 * （提 issue / 沉淀经验 / 重新排查），一类补做现场诊断。合成一份提示词一次投，
 * 执行机在同一个会话里连续处理——这就是"纠正也走批量下发"的落点。
 *
 * 投递失败时批次仍留库里（status=pending、delivery_status=failed），
 * 页面可重投——不因为执行机离线就丢掉人工已完成的审核结论。
 */
router.post('/api/testclaw/results/:resultId/batches', async (req, res) => {
    try {
        const resultId = await resolveResultId(req.params.resultId);
        const body = req.body || {};
        let ids = Array.isArray(body.review_ids) ? body.review_ids : null;
        let corrIds = Array.isArray(body.correction_ids) ? body.correction_ids : null;

        if (!ids) {
            const [rows] = await pool.query(
                `SELECT r.id FROM ops_anomaly_review r
                  WHERE r.result_id = ? AND r.status IN ('approved','rejected')
                    AND r.processing_state IN ('not_required','pending','failed')
                    AND r.batch_id IS NULL
                    AND EXISTS (SELECT 1 FROM testclaw_anomalies a
                                 WHERE a.id = r.anomaly_id AND a.is_current = 1)`,
                [resultId]);
            ids = rows.map(r => r.id);
        }
        if (!corrIds) {
            const [rows] = await pool.query(
                `SELECT c.id FROM ops_anomaly_correction c
                  WHERE c.result_id = ? AND c.status = 'pending' AND c.batch_id IS NULL
                    AND EXISTS (SELECT 1 FROM testclaw_anomalies a
                                 WHERE a.id = c.anomaly_id AND a.is_current = 1)
                  ORDER BY c.id`,
                [resultId]);
            corrIds = rows.map(r => r.id);
        }
        if (!ids.length && !corrIds.length) {
            return res.status(400).json({ success: false, code: 'NO_REVIEWS',
                message: '该结果没有已裁决且待处理的审核记录，也没有待下达的纠正' });
        }

        // 提示词里要写完整的回执地址（执行机不知道平台在哪）；配置没写就按请求 Host 推
        const created = await reviewBatch.createBatch(pool, resultId, ids, corrIds, {
            baseUrl: platformBaseUrl(req),
        });
        if (!created.ok) return res.status(created.httpStatus || 400).json({ success: false, ...created });

        const me = actor(req);
        if (me && me.id) {
            await pool.query('UPDATE ops_review_batch SET created_by = ? WHERE id = ?',
                [me.id, created.batch.id]);
        }

        const sent = await reviewBatch.dispatchBatch(
            { pool, sendPrompt: sendBatchPrompt }, created.batch.id, me && me.id);

        res.json({
            success: true,
            batch: Object.assign({}, created.batch, {
                status: sent.ok ? 'processing' : 'pending',
                delivery_status: sent.ok ? 'delivered' : 'failed',
                delivery_error: sent.ok ? null : sent.message,
            }),
            skipped: created.skipped,
            delivery: sent.ok
                ? { status: 'delivered', threadId: sent.threadId }
                : { status: 'failed', code: sent.code, message: sent.message, detail: sent.detail },
        });
    } catch (e) {
        log.error(`建批下发失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/** GET /api/testclaw/batches/:id — 批次详情：进度 + 每条结果（含草案摘要，供预览） */
router.get('/api/testclaw/batches/:id', async (req, res) => {
    try {
        const d = await reviewBatch.getBatch(pool, req.params.id);
        if (!d) return res.status(404).json({ success: false, code: 'NOT_FOUND', message: '批次不存在' });
        res.json({ success: true, ...d });
    } catch (e) {
        log.error(`查批次失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'READ_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/batches/:id/receipt — 执行机动作回执。
 * body: { source_item_key, kind, summary, error?, new_disposition?, evidence? }
 *
 * 幂等：同一条重复回执覆盖上一次，不新增记录、不重复计数。
 * 这是"多次推送不识别为多次结果"的落点。
 */
router.post('/api/testclaw/batches/:id/receipt', async (req, res) => {
    try {
        const r = await reviewBatch.receiveReceipt(pool, req.params.id, req.body || {});
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });
        res.json({ success: true, ...r });
    } catch (e) {
        log.error(`动作回执失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/batches/:id/finalize — 执行机报告整批处理结束。
 * 不传也行（逐条回执会把批次自动算完），这条给"明确宣告结束"用。
 */
router.post('/api/testclaw/batches/:id/finalize', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT id FROM ops_review_batch WHERE id = ?', [req.params.id]);
        if (!rows.length) return res.status(404).json({ success: false, code: 'NOT_FOUND', message: '批次不存在' });
        const s = await reviewBatch.recomputeBatch(pool, req.params.id);
        res.json({ success: true, ...s });
    } catch (e) {
        log.error(`批次收尾失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/artifacts/:id/submit — 把执行机交回的 issue 草稿提交到 GitLab。
 *
 * 为什么必须由人点：issue 一旦进了 GitLab 就撤不回来。平台只负责
 * 校验（仓库白名单、内容完整度）和记账，不替人做这个决定。
 * 成功后走 lifecycle.close() 写 issue_url 并闭环。
 */
router.post('/api/testclaw/artifacts/:id/submit', async (req, res) => {
    try {
        const me = actor(req);
        const r = await artifact.submitIssue(pool, req.params.id, { by: me && me.id }, {
            config: require('../../config'),
            credentialStore,
            createIssue: (args) => require('./env').createGitLabIssue(args),
        });
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });
        // 产物提交了，产生它的那条动作也要落到 issue_valid——阶段只认动作，
        // 只改产物的话页面会一直停在「通过待闭环」。
        const sync = await syncActionOfArtifact(req.params.id, 'submitted');
        // 让「直接提交」和「AI 提交」落到同一个终态：
        //   1) 记一条已完成的 submit_issue 动作（AI 路径最终也是这个状态，
        //      阶段只认动作，不补这条会一直停在待审核）；
        //   2) 把来源审核行落成 approved（review_id 常为空，按异常+结果找 pending 行）；
        //   3) 重算阶段。
        // 只落库，不投递决策，不会重新拉起 AI 会话。
        let reviewSync = null;
        let directActionId = null;
        try {
            const [arows] = await pool.query(
                'SELECT anomaly_id, result_id FROM ops_anomaly_artifact WHERE id = ?', [req.params.id]);
            const art = arows[0];
            if (art && art.anomaly_id) {
                const [irows] = await pool.query(
                    'SELECT id FROM ops_anomaly_item WHERE result_id <=> ? AND anomaly_id = ? LIMIT 1',
                    [art.result_id, art.anomaly_id]);
                const itemId = irows[0] && irows[0].id;

                if (itemId) {
                    const [exist] = await pool.query(
                        `SELECT id FROM ops_anomaly_action
                          WHERE item_id = ? AND artifact_id = ?
                            AND action IN ('submit_issue', 'submit_user_issue')
                            AND state = 'issue_valid' LIMIT 1`,
                        [itemId, req.params.id]);
                    if (!exist.length) {
                        const [ins] = await pool.query(
                            `INSERT INTO ops_anomaly_action
                             (item_id, action, dispatchable, state, note, created_by,
                              artifact_id, finished_at, created_at)
                             VALUES (?, 'submit_issue', 0, 'issue_valid', ?, ?, ?, NOW(), NOW())`,
                            [itemId, '直接提交 issue', me && me.id, req.params.id]);
                        directActionId = ins.insertId;
                    }
                }

                const [rvrows] = await pool.query(
                    `SELECT id FROM ops_anomaly_review
                      WHERE anomaly_id = ? AND result_id <=> ? AND status = 'pending'
                      ORDER BY id DESC LIMIT 1`,
                    [art.anomaly_id, art.result_id]);
                const reviewId = rvrows[0] && rvrows[0].id;
                if (reviewId) {
                    reviewSync = await review.decide(pool, reviewId, {
                        status: 'approved',
                        decidedBy: me && me.id,
                        note: '直接提交 issue',
                        stage: ia.STAGE.REVIEW_PENDING_DIAGNOSED,
                    });
                    if (!reviewSync.ok && reviewSync.code !== 'ALREADY_DECIDED') {
                        log.warn(`[Artifact] issue 已提交但审核行 #${reviewId} 结算失败: ${reviewSync.message}`);
                    }
                }

                if (itemId) await itemSvc.refreshStage(pool, itemId);
            }
        } catch (e) {
            log.warn(`[Artifact] issue 已提交但审核/动作结算异常: ${e.message}`);
        }
        res.json({
            success: true, ...r,
            action_sync: sync, direct_action_id: directActionId, review_sync: reviewSync,
        });
    } catch (e) {
        log.error(`提交产物失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'SUBMIT_ERROR', message: e.message });
    }
});

/**
 * 产物侧的人工作业完成后同步动作状态。失败只记 warn：
 * 产物已经提交/采纳是既成事实，不该因为动作同步失败而让人以为操作没成功。
 */
async function syncActionOfArtifact(artifactId, outcome) {
    try {
        const r = await require('./anomaly_item').settleActionOfArtifact(pool, artifactId, outcome);
        if (r.ok && r.skipped) log.info(`[Artifact] 动作同步跳过 #${artifactId}: ${r.skipped}`);
        return r;
    } catch (e) {
        log.warn(`[Artifact] 动作同步失败 #${artifactId}: ${e.message}`);
        return { ok: false, code: 'SYNC_FAILED', message: e.message };
    }
}

/**
 * POST /api/testclaw/artifacts/:id/adopt — 把执行机交回的经验草稿采纳为经验。
 *
 * 只建 `anomaly_experience_draft`（status='draft'），后续 render → review →
 * publish 走既有流水线。**发布是不可逆的，那一步的闸门在流水线里，这里没有。**
 * 发布成功后才由结果回报把异常闭环（`experience_id` 写回）。
 */
router.post('/api/testclaw/artifacts/:id/adopt', async (req, res) => {
    try {
        const me = actor(req);
        const r = await artifact.adoptExperience(pool, req.params.id, { by: me && me.id });
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });
        // 采纳 ≠ 发布。动作先不推到 exp_submitted——真正发布完成才推
        // （见下方 publish 结果回报里的 sync）。这里只回一个说明，
        // 免得页面以为经验已经进库了。
        res.json({ success: true, ...r,
            action_sync: { ok: true, skipped: 'PENDING_PUBLISH' } });
    } catch (e) {
        log.error(`采纳经验失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'ADOPT_ERROR', message: e.message });
    }
});

/**
 * POST /api/testclaw/artifacts/:id/discard — 丢弃产物（留着行做审计）。
 */
router.post('/api/testclaw/artifacts/:id/discard', async (req, res) => {
    try {
        const me = actor(req);
        const r = await artifact.discard(pool, req.params.id, { by: me && me.id });
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });
        // 丢弃 = 对这条不再产出任何东西，动作落 ignored（终态之一）
        const sync = await syncActionOfArtifact(req.params.id, 'discarded');
        res.json({ success: true, ...r, action_sync: sync });
    } catch (e) {
        log.error(`丢弃产物失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/**
 * PATCH /api/testclaw/artifacts/:id — 人直接改草稿标题/正文，issue 还能改标签和仓库。
 *
 * 只允许改 `proposed`。人改完就是最终稿，直接进入提交，不走"改完再复核"——
 * 复核那条路是给"让 AI 改"用的（右栏修改后提交 + 勾选框）。
 * 只收 title / body_md / labels / repo，别的字段一律忽略，防止有人借此改状态或远端地址。
 */
/**
 * GET /api/testclaw/gitlab/users?repo=<group/name>&q=<搜索词>
 *
 * 指派人下拉用：拿当前登录用户自己存到 credential_store 的 GitLab 凭据，
 * 查目标仓库的成员，支持按姓名/工号搜索。token 只在服务端使用，不下发前端。
 * 成员接口读不到时（权限/版本差异）退回全站用户搜索（source=users）。
 */
router.get('/api/testclaw/gitlab/users', async (req, res) => {
    try {
        const me = getCurrentUser(req);
        if (!me || !me.userid) {
            return res.status(401).json({ success: false, code: 'UNAUTHORIZED', message: '未登录' });
        }
        const config = require('../../config');
        const repo = artifact.resolveRepo(config, String(req.query.repo || '').trim());
        if (repo.error) {
            return res.status(400).json({
                success: false, code: repo.code || 'BAD_REPO', message: repo.error,
            });
        }
        const auth = await credentialStore.withAuth(repo.baseUrl, { ownerId: me.userid });
        if (!auth || auth.error || !auth.url) {
            return res.status(412).json({
                success: false, code: 'NO_CREDENTIAL',
                message: (auth && auth.error) || `没有 ${repo.baseUrl} 的 GitLab 凭据`,
            });
        }
        const token = decodeURIComponent(new URL(auth.url).password || '');
        const q = String(req.query.q || '').trim().slice(0, 64);
        const api = `${repo.baseUrl.replace(/\/+$/, '')}/api/v4`;
        const projectPath = gitlabProjectPath(repo.project);

        // 优先项目成员：指派给非成员，GitLab 会忽略或报错。
        // 用 /members 而不是 /members/all——后者在现网 GitLab 版本会 400。
        let source = 'members';
        let found = await gitlabJson(
            `${api}/projects/${encodeURIComponent(projectPath)}/members`
            + `?per_page=20${q ? `&query=${encodeURIComponent(q)}` : ''}`, token);
        if (!found.ok || !Array.isArray(found.data)) {
            source = 'users';
            found = await gitlabJson(
                `${api}/users?per_page=20${q ? `&search=${encodeURIComponent(q)}` : ''}`, token);
        }
        if (!found.ok || !Array.isArray(found.data)) {
            return res.status(502).json({
                success: false, code: 'GITLAB_ERROR',
                message: `查询 GitLab 用户失败（HTTP ${found.status || '?'}）`,
            });
        }
        const seen = new Set();
        const users = found.data
            .filter(u => u && u.id)
            .filter(u => (u.state ? u.state === 'active' : true))
            .filter(u => {
                if (seen.has(u.id)) return false;
                seen.add(u.id);
                return true;
            })
            .map(u => ({ id: u.id, username: u.username || '', name: u.name || u.username || '' }));
        res.json({ success: true, source, users });
    } catch (e) {
        log.error(`查询 GitLab 指派人失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'INTERNAL', message: e.message });
    }
});

/** 配置里的仓库可能是完整 URL，GitLab 成员接口要 group/name 路径。 */
function gitlabProjectPath(project) {
    try { return new URL(project).pathname.replace(/^\/+|\/+$/g, ''); }
    catch (e) { return String(project || '').replace(/^\/+|\/+$/g, ''); }
}

/** 用服务端凭据调 GitLab，8 秒超时；不把 token 写进日志。 */
async function gitlabJson(url, token) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
        const r = await fetch(url, {
            headers: { 'PRIVATE-TOKEN': token, Accept: 'application/json' },
            signal: ctrl.signal,
        });
        let data = null;
        try { data = await r.json(); } catch (e) { data = null; }
        return { ok: r.ok, status: r.status, data };
    } catch (e) {
        return { ok: false, status: 0, data: null, error: e.message };
    } finally {
        clearTimeout(timer);
    }
}

router.patch('/api/testclaw/artifacts/:id', async (req, res) => {
    try {
        const b = req.body || {};
        if (b.title !== undefined && typeof b.title !== 'string') {
            return res.status(400).json({ success: false, code: 'BAD_TITLE', message: 'title 必须是字符串' });
        }
        if (b.body_md !== undefined && typeof b.body_md !== 'string') {
            return res.status(400).json({ success: false, code: 'BAD_BODY', message: 'body_md 必须是字符串' });
        }
        if (b.labels !== undefined
            && (!Array.isArray(b.labels) || b.labels.some(x => typeof x !== 'string'))) {
            return res.status(400).json({ success: false, code: 'BAD_LABELS', message: 'labels 必须是字符串数组' });
        }
        if (b.repo !== undefined && typeof b.repo !== 'string') {
            return res.status(400).json({ success: false, code: 'BAD_REPO', message: 'repo 必须是字符串' });
        }
        if (b.assignee_override !== undefined && typeof b.assignee_override !== 'string') {
            return res.status(400).json({
                success: false, code: 'BAD_ASSIGNEE', message: 'assignee_override 必须是字符串',
            });
        }
        const r = await artifact.updateDraft(pool, req.params.id, {
            title: b.title, body_md: b.body_md,
            labels: b.labels === undefined ? undefined : b.labels,
            repo: b.repo === undefined ? undefined : b.repo,
            assignee_override: b.assignee_override === undefined
                ? undefined : b.assignee_override,
        });
        if (!r.ok) {
            const status = r.code === 'NOT_FOUND' ? 404
                : (r.code === 'NOT_PROPOSED' || r.code === 'WRONG_KIND') ? 409 : 400;
            return res.status(status).json({ success: false, ...r });
        }

        // 改完的草稿若已经有一份"正在下发中"的提交动作，那么执行机手上的
        // 仍是改之前那一版——提示词早就发出去了，不会因为这里 PATCH 而变化。
        // 如实告诉前端，页面才有机会提示"需要重新下发"，而不是等人提交完
        // 才发现提交的是旧稿（结果 32 的异常 293 就是这么发生的）。
        const inflight = await artifact.hasInflightSubmit(pool, r.anomalyId);
        res.json({ success: true, ...r, inflight_submit: inflight });
    } catch (e) {
        log.error(`改草稿失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/** GET /api/testclaw/anomalies/:id/artifacts — 一条异常的全部产物 */
router.get('/api/testclaw/anomalies/:id/artifacts', async (req, res) => {
    try {
        const list = await artifact.listForAnomaly(pool, req.params.id);
        res.json({ success: true, artifacts: list });
    } catch (e) {
        log.error(`查产物失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'READ_FAILED', message: e.message });
    }
});

/** POST /api/testclaw/batches/:id/redispatch — 投递失败后重投 */
router.post('/api/testclaw/batches/:id/redispatch', async (req, res) => {
    try {
        // 失败批次还停在 pending，期间新排队的动作直接并进来一起投：
        // 否则「重投」和「下发整批」各发一次，同一轮工作被拆成两批。
        // 同时按批内最新草稿重拼提示词，等待期间改的指派人/正文能带出去。
        const merged = await reviewBatch.mergeQueuedIntoBatch(pool, req.params.id, {
            baseUrl: require('../../config').loadShenmaConfig().ops_platform_base_url || '',
        });
        if (!merged.ok) return res.status(merged.httpStatus || 400).json({ success: false, ...merged });

        const me = actor(req);
        const sent = await reviewBatch.dispatchBatch(
            { pool, sendPrompt: sendBatchPrompt }, req.params.id, me && me.id);
        if (!sent.ok) return res.status(sent.httpStatus || 400).json({ success: false, ...sent });
        res.json({
            success: true,
            merged: merged.added || 0,
            total: sent.total,
            delivery: { status: 'delivered', threadId: sent.threadId },
        });
    } catch (e) {
        log.error(`批次重投失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/batches/:id/cancel — 取消一个还没跑完的批次。
 *
 * 前端的 `cancelled` 文案早就在了，但此前**没有任何写入方**：批次一下发
 * 就再也停不下来。取消后未回执的条目退回待处理，人可以直接重新建批。
 */
router.post('/api/testclaw/batches/:id/cancel', async (req, res) => {
    try {
        const r = await reviewBatch.cancelBatch(pool, req.params.id,
            { reason: (req.body && req.body.reason) || undefined });
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });
        res.json({ success: true, ...r });
    } catch (e) {
        log.error(`取消批次失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'CANCEL_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/batches/:id/release — 把批内没跑完的条目放回待处理。
 *
 * 用于"批次已终结、行还挂着 batch_id"的卡死态：行有 batch_id 就进不了新批，
 * 而建批 SQL 要求 `batch_id IS NULL`。释放后保留裁决结论和动作链——
 * 人要的是再跑一次，不是重新审一遍。
 */
router.post('/api/testclaw/batches/:id/release', async (req, res) => {
    try {
        const r = await reviewBatch.releaseForRetry(pool, req.params.id);
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });
        res.json({ success: true, ...r });
    } catch (e) {
        log.error(`释放批次失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'RELEASE_FAILED', message: e.message });
    }
});

// ============== 纠正：推翻机器已给出的结论 ==============
//
// 审核只覆盖 verdict=pending（AI 自己拿不准）的异常。机器判完的那些
// （not_bug / suspected_bug / bug）也可能判错，人也得能翻。
// 链路与驳回一致：给指示 → 下达 → 执行机重查 → rediagnosed 回执写回异常。

/** 纠正与批次共用一条会话定位链路（按环境共用会话） */
async function sendCorrectionPrompt(resultId, text, ownerId) {
    return sendPromptToCheck(resultId, text, ownerId);
}

/**
 * GET /api/testclaw/actions
 * 可选的下一步动作清单（页面下拉用）。
 * 放后端出，避免前端另抄一份枚举导致两边漂移。
 */
/**
 * GET /api/testclaw/actions
 *
 * 动作目录。**以 item_action 为准**——那是状态机唯一语义来源。
 * 曾经这里出的是 review_action 那套旧词表（recollect_log / recheck /
 * change_verdict / close_as_invalid / submit_experience），和状态机里
 * 真正在跑的动作是两套，页面照着画按钮，画出来的东西执行机根本不认。
 *
 * `stageActions` 直接给"某阶段能选什么"，前端不再自己维护映射表。
 */
router.get('/api/testclaw/actions', (req, res) => {
    res.json({
        success: true,
        actions: ia.ACTIONS.map(k => ({
            key: k,
            label: (ia.ACTION_META[k] || {}).label || k,
            need: (ia.ACTION_META[k] || {}).need || null,
            // 选填参数（诊断方向）：页面据此在面板里显示可选的定性枚举，
            // 不能当成 need，否则「重新诊断」会要求必填才能点确定。
            optionalTarget: !!(ia.ACTION_META[k] || {}).optionalTarget,
            hint: (ia.ACTION_META[k] || {}).hint || '',
            // 分组：页面按它分栏渲染（issue 处理区 / 经验处理区 / 诊断 / 其它），
            // 不再是一列复选框让人自己拼
            group: (ia.ACTION_GROUP || {})[k] || 'other',
        })),
        actionGroups: ia.ACTION_GROUP_META,
        stageActions: ia.STAGES.reduce((acc, s) => {
            acc[s] = ia.allowedActions(s);
            return acc;
        }, {}),
        stageText: ia.STAGE_TEXT,
        orderBefore: ia.ORDER_BEFORE,
        verdicts: ia.REVIEW_VERDICTS,
        // 纠正的可选范围也由后端出：前端据此决定哪 rows 显示「纠正」，
        // 免得两边各写一份 verdict 清单然后漂移
        correctableVerdicts: correction.CORRECTABLE_VERDICTS,
        reviewVerdict: correction.REVIEW_VERDICT,
    });
});

/**
 * GET /api/testclaw/results/:resultId/corrections
 * 该结果的全部纠正记录，页面据此在异常行上标"纠正中/已纠正"。
 */
router.get('/api/testclaw/results/:resultId/corrections', async (req, res) => {
    try {
        const resultId = await resolveResultId(req.params.resultId);
        const rows = await correction.listByResult(pool, resultId);
        res.json({ success: true, corrections: rows });
    } catch (e) {
        log.error(`查纠正记录失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'QUERY_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/results/:resultId/anomalies/:anomalyId/corrections
 * body: {
 *   reason,
 *   action: 'recollect_log' | ['recollect_log', 'recheck'],   // 可单个也可多个（有序）
 *   action_note?, target_disposition?, target_verdict?, dispatch?:false,
 * }
 *
 * **默认只建单、不下达**，与审核一致：提纠正只是"记录我不服、要求它查什么"，
 * 真正的下达走「下发整批处理」，纠正和该环境已裁决的审核条目打包成一份提示词
 * 一次投出去。以前这个默认是 true（建完立即投），结果是审完 15 条投一次、
 * 纠正 3 条投三次，同一个会话里挤进好几个回合，人还得自己数有没有漏。
 *
 * `dispatch: true` 保留给需要单条立即投的场景（如脚本/命令行补投），
 * 但正常页面流程不传这个字段。
 */
router.post('/api/testclaw/results/:resultId/anomalies/:anomalyId/corrections',
    async (req, res) => {
    try {
        const me = actor(req);
        if (!me || !me.id) {
            return res.status(401).json({ success: false, code: 'NO_EMPLOYEE',
                message: '无法识别当前用户' });
        }
        const resultId = await resolveResultId(req.params.resultId);
        const b = req.body || {};
        const created = await correction.create(pool, resultId, req.params.anomalyId, {
            reason: b.reason, action: b.action, note: b.action_note,
            target_disposition: b.target_disposition, target_verdict: b.target_verdict,
            createdBy: me.id,
        });
        if (!created.ok) {
            return res.status(created.httpStatus || 400).json({ success: false, ...created });
        }

        if (b.dispatch !== true) {
            return res.json({ success: true, correction: created.correction, delivery: null });
        }
        const d = await correction.dispatch(
            { pool, sendPrompt: sendCorrectionPrompt }, created.correction.id, me.id);
        res.json({
            success: true,
            correction: Object.assign({}, created.correction, {
                status: d.ok ? 'dispatched' : 'pending',
            }),
            delivery: d.ok
                ? { status: 'delivered', threadId: d.threadId }
                : { status: 'failed', code: d.code, message: d.message, detail: d.detail },
        });
    } catch (e) {
        log.error(`提纠正失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/** GET /api/testclaw/results/:resultId/corrections/pending — 待下达的纠正（页面计数用） */
router.get('/api/testclaw/results/:resultId/corrections/pending', async (req, res) => {
    try {
        const resultId = await resolveResultId(req.params.resultId);
        const rows = await correction.listPending(pool, resultId);
        res.json({ success: true, corrections: rows });
    } catch (e) {
        log.error(`查待下达纠正失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'QUERY_FAILED', message: e.message });
    }
});

/** POST /api/testclaw/corrections/:id/dispatch — 投递失败后重投 */
router.post('/api/testclaw/corrections/:id/dispatch', async (req, res) => {
    try {
        const me = actor(req);
        const d = await correction.dispatch(
            { pool, sendPrompt: sendCorrectionPrompt,
              baseUrl: platformBaseUrl(req),
            }, req.params.id, me && me.id);
        if (!d.ok) return res.status(d.httpStatus || 400).json({ success: false, ...d });
        res.json({ success: true, delivery: { status: 'delivered', threadId: d.threadId } });
    } catch (e) {
        log.error(`重投纠正失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/** POST /api/testclaw/corrections/:id/dismiss — 人撤回（收回这条指示） */
router.post('/api/testclaw/corrections/:id/dismiss', async (req, res) => {
    try {
        const me = actor(req);
        const r = await correction.dismiss(pool, req.params.id, me && me.id);
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });
        res.json({ success: true, ...r });
    } catch (e) {
        log.error(`撤回纠正失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/corrections/:id/requeue
 *
 * 把一条「已下达但没有批次号」的纠正拉回待下达，好让它随下一批重发。
 *
 * 用途是补救历史数据：早先纠正走单条投递，消息里没有批次号，执行机回执时
 * 无批次可指，只能自己猜地址（拼出 /api/testclaw/actions/result，404）。
 * 提示词修好后只对之后发出的批次有效，已经躺在会话里的那几条不会变好。
 */
router.post('/api/testclaw/corrections/:id/requeue', async (req, res) => {
    try {
        const me = actor(req);
        const r = await correction.requeue(pool, req.params.id, me && me.id);
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });
        res.json({ success: true, ...r });
    } catch (e) {
        log.error(`纠正拉回待下达失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

// sendPromptToCheck 也导出：问题项动作组（anomaly_item_api）要用同一个
// 会话解析链路投递。复制一份会出现"两个入口建了两个会话"的分裂。
module.exports = { init, router, sendPromptToCheck, normalizeActionInput,
                   resolveCheckSession, resolveCheckSessionOn, findRunSessionOnDevice,
                   backfillPendingReviews, gitlabProjectPath };
