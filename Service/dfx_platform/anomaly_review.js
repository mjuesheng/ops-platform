/**
 * 异常定性趋向的人工审核。
 *
 * 流程（用户定的）：
 *   1. 执行机 AI 排查完，把趋向 + 证据 + 可信度随报告推上来；
 *   2. 平台入库后，每条有趋向的异常生成一条 pending 审核记录；
 *   3. 人在平台打开报告，弹出**这次检查的会话**（不是每条异常一个小会话），
 *      针对不同异常只换基础提示词指明"现在说的是第几条问题"；
 *   4. 人裁决 approved / rejected；
 *   5. 执行机 codex 按裁决提交（product/undetermined → issue 草稿，
 *      non_product → 经验草稿）。平台不持有仓库写权限。
 *
 * 关键设计：
 *   - 会话按"这次检查"复用（testclaw_results_new.codex_thread_id），审核记录**不存会话 id**；
 *   - 非平台下发时没有原会话，codex_thread_id 为空是合法的，此时由平台新建会话并回填；
 *   - 驳回后 AI 重查再提审 → **新开一行**，旧行标 superseded，审核历史不丢；
 *   - 无 expires_at、无自动清理（会话不主动删就不会消失）。
 */

const log = require('../utils/logger').createLogger('anomaly_review');
const ia = require('./item_action');

const STATUS = ['pending', 'approved', 'rejected', 'superseded'];

/**
 * 校验趋向取值。趋向不是判定，只表达"倾向于是/不是产品问题"。
 */
const VALID_DISPOSITION = ['product_issue', 'non_product_issue', 'undetermined'];

function parseJson(v, fallback) {
    if (v == null) return fallback;
    if (typeof v === 'object') return v;
    try {
        return JSON.parse(v);
    } catch (_) {
        return fallback;
    }
}

/**
 * 为一条巡检结果生成待审记录。
 *
 * 只处理"有趋向"的异常：没有趋向的说明还没排查完，不该进审核队列。
 * 幂等：同一 (result_id, anomaly_id) 已有 pending 记录就不重复建——
 * 报告可能重推（内容不变时平台会走更新路径），不该堆出多条待办。
 *
 * @param {object} pool ops 库连接池
 * @param {string} resultId
 * @param {number} anomalyId
 * @param {object} a 异常行（含 disposition 等字段）
 * @param {object} [opts]
 * @param {boolean} [opts.allowNoneNeeded] 「无需处理」也建行——仅供
 *        promoteNoneNeeded 在重新诊断带回草稿时使用，正常入库不要开
 * @returns {{created:boolean, review?:object, skipped?:string}}
 */
async function ensureReviewRow(pool, resultId, anomalyId, a, opts = {}) {
    const disposition = a.disposition || null;
    if (!disposition) return { created: false, skipped: 'no_disposition' };
    // 「无需处理」的异常没有裁决这一步（已知问题/已知非问题）。
    // 给它建 pending 审核行，人就会在「待审核 N 条」里看到一个不需要审的条目，
    // 审完执行机再跑一遍——这就是用户说的重复审批。
    // 例外：重新诊断产出了草稿，见 promoteNoneNeeded。
    if (!opts.allowNoneNeeded && a.verdict
        && ia.processStateOf(a.verdict) === ia.PROCESS_STATE.NONE_NEEDED) {
        return { created: false, skipped: 'none_needed' };
    }
    if (!VALID_DISPOSITION.includes(disposition)) {
        return { created: false, skipped: `bad_disposition:${disposition}` };
    }

    const [exist] = await pool.query(
        `SELECT id FROM ops_anomaly_review
          WHERE result_id = ? AND anomaly_id = ? AND status = 'pending'
          LIMIT 1`,
        [resultId, anomalyId]);
    if (exist.length) return { created: false, skipped: 'already_pending' };

    // 已审核通过且执行机处理完成的，不许再排队。
    //
    // 报告可能重推（内容有修订、或执行机重跑），异常会带着趋向再上来一次。
    // 没有这道判断，人前一天审完、AI 也处理完的条目，第二天又被要求重新审一遍
    // ——这正是用户说的"避免下次重复审批+处理"。
    // 只看 done：failed 的要重新排队（上次没处理成，得再看一眼）。
    const [done] = await pool.query(
        `SELECT id FROM ops_anomaly_review
          WHERE result_id = ? AND anomaly_id = ? AND processing_state = 'done'
          LIMIT 1`,
        [resultId, anomalyId]);
    if (done.length) return { created: false, skipped: 'already_processed' };

    // 环境上下文只用来拼提示词（没有原会话时 AI 全靠它了解现场），
    // 查不到也不影响建审核行。
    let envRow = null;
    try {
        const [er] = await pool.query(
            `SELECT env_name, cluster_ip, test_type, report_time, env_status,
                    env_context, product_version, init_prompt
               FROM testclaw_results_new WHERE result_id = ? LIMIT 1`, [resultId]);
        envRow = er[0] || null;
    } catch (_) { /* 环境表异常不该挡住审核排队 */ }

    const [ins] = await pool.query(
        `INSERT INTO ops_anomaly_review
           (result_id, anomaly_id, disposition, confidence,
            evidence_snapshot, diagnosis_snapshot, prompt_used, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [resultId, anomalyId, disposition, a.disposition_confidence || null,
         JSON.stringify(parseJson(a.disposition_evidence, [])),
         a.diagnosis_note || null,
         buildPrompt(anomalyId, a, envRow)]);
    return { created: true, review: { id: ins.insertId, disposition } };
}

/**
 * 这条异常是否还有待审核项：未处理的草稿，或 pending 审核行。
 *
 * `process_state` 不能只看 verdict。经验判定 `known_non_bug` 只是经验结论，
 * 后续诊断如果推翻并产出草稿，条目仍必须进入审核；反过来，没有待审项时
 * 才允许维持「无需处理」。
 */
async function hasPendingReviewWork(pool, { resultId, anomalyId }) {
    const [rows] = await pool.query(
        `SELECT 1 AS hit FROM ops_anomaly_artifact
          WHERE result_id = ? AND anomaly_id = ? AND status = 'proposed'
         UNION ALL
         SELECT 1 AS hit FROM ops_anomaly_review
          WHERE result_id = ? AND anomaly_id = ? AND status = 'pending'
         LIMIT 1`,
        [resultId, anomalyId, resultId, anomalyId]);
    return rows.length > 0;
}

/**
 * 按“有无待审核项”决定是否建审核行：
 * - verdict 本身就要处理（pending/suspected_bug）：照常建；
 * - verdict 是「无需处理」：只有存在草稿/待审行时才回流为 pending，
 *   没有待审项才真正跳过。
 */
function shouldReviewDespiteNoneNeeded(verdict, pendingWork) {
    return ia.processStateOf(verdict) === ia.PROCESS_STATE.NONE_NEEDED && !!pendingWork;
}

async function ensureReviewForPendingWork(pool, { resultId, anomalyId, itemId, anomaly }) {
    if (ia.processStateOf(anomaly.verdict) === ia.PROCESS_STATE.NONE_NEEDED) {
        const pending = await hasPendingReviewWork(pool, { resultId, anomalyId });
        if (!shouldReviewDespiteNoneNeeded(anomaly.verdict, pending)) {
            return { created: false, skipped: 'none_needed' };
        }
        const promoted = await promoteNoneNeeded(pool, { itemId, anomalyId, resultId });
        if (promoted && promoted.skipped === 'not_none_needed') {
            // 问题项已经是 pending（可能是重推把状态写过），补建缺失的审核行即可。
            return ensureReviewRow(pool, resultId, anomalyId, anomaly, { allowNoneNeeded: true });
        }
        return promoted;
    }
    return ensureReviewRow(pool, resultId, anomalyId, anomaly);
}

/**
 * 把「无需处理」里已经产出草稿的条目拉回裁决线。
 *
 * none_needed 按设计不建审核行、详情页走「待人工处理」面板；但重新诊断
 * 如果带回了 disposition 和 issue/experience 草稿，deriveStage 会把阶段
 * 算成 approve_pending（有草稿就等人决定），页面却仍按 process_state=
 * none_needed 渲染——草稿既没有审核行也没有提交入口，成了孤儿。
 * 真实案例：结果 6171 的异常 73535 / 73537。
 *
 * 这里补一条 pending 审核行、把 item.process_state 翻回 pending，让草稿
 * 回到正常裁决面板。只动 none_needed 的条目，其它状态原样返回。
 *
 * @param {object} pool
 * @param {{itemId:number, anomalyId:number, resultId:string}} ids
 * @returns {{promoted:boolean, skipped?:string, review?:object, stage?:string}}
 */
async function promoteNoneNeeded(pool, { itemId, anomalyId, resultId }) {
    const [items] = await pool.query(
        'SELECT id, diagnose_state, process_state FROM ops_anomaly_item WHERE id = ?',
        [itemId]);
    if (!items.length || items[0].process_state !== ia.PROCESS_STATE.NONE_NEEDED) {
        return { promoted: false, skipped: 'not_none_needed' };
    }

    // 取最新的结论/证据/原文拼提示词，不能用调用方手里的旧快照
    const [rows] = await pool.query(
        `SELECT id, result_id, source_uuid, type, description, verdict,
                disposition, disposition_confidence, disposition_evidence,
                disposition_argument, diagnosis_note, raw_data
           FROM testclaw_anomalies WHERE id = ?`, [anomalyId]);
    if (!rows.length) return { promoted: false, skipped: 'no_anomaly' };

    const ensured = await ensureReviewRow(pool, resultId, anomalyId, rows[0],
        { allowNoneNeeded: true });
    if (!ensured.created && ensured.skipped !== 'already_pending') {
        log.warn(`异常 ${anomalyId} 有草稿但无法进入裁决队列：${ensured.skipped}`);
        return { promoted: false, skipped: ensured.skipped };
    }

    await pool.query(
        "UPDATE ops_anomaly_item SET process_state = 'pending' WHERE id = ?", [itemId]);
    const stage = await require('./anomaly_item').refreshStage(pool, itemId);
    return { promoted: true, review: ensured.review || null, stage };
}

/**
 * 基础提示词：告诉 AI"现在审的是哪条问题"。
 *
 * 会话是整次检查的，不是这条异常的，所以必须靠提示词定位，
 * 否则 AI 不知道该把结论对到哪条上。
 *
 * @param {number} anomalyId
 * @param {object} a         异常行
 * @param {object} [env]     环境上下文（testclaw_results_new 的那一行），
 *                           用来在**没有原会话**时补齐背景
 */
function buildPrompt(anomalyId, a, env) {
    // 用 uuid 指认这一条，短 id（数据库自增）只在括号里作人看的辅助。
    // 与会话里其它地方（动作行、回执定位）保持同一个身份：
    // 只说 #261，AI 在原始上下文里对不上"第几条问题"。
    const uuid = a.source_uuid || ia.deriveUuid(a.result_id, anomalyId);
    const lines = [
        `现在审核的是异常 ${uuid}（记录 #${anomalyId}）：${a.type || ''} — ${a.description || ''}`,
        `AI 给出的趋向：${a.disposition}（可信度 ${a.disposition_confidence || '未给出'}）`,
    ];
    if (a.diagnosis_note) lines.push(`诊断摘要：${a.diagnosis_note}`);

    // 有结构化论证就把结论一句话带上：没有原会话时，AI 至少知道这轮
    // 结论主张什么，再逐条核对证据，而不是只看趋向标签。
    const argument = parseJson(a.disposition_argument, null);
    if (argument && typeof argument === 'object' && !Array.isArray(argument)
        && String(argument.claim || '').trim()) {
        lines.push(`论证结论：${String(argument.claim).trim()}`);
    }

    // 证据链：没有原会话时这是 AI 唯一的判断依据，不能省
    const evidence = parseJson(a.disposition_evidence, []);
    if (Array.isArray(evidence) && evidence.length) {
        lines.push('证据链：');
        evidence.forEach((e, i) => lines.push(`  ${i + 1}. ${typeof e === 'string' ? e : JSON.stringify(e)}`));
    }

    // 原始检查数据（artifacts / 采集到的现场）。有就带上，空对象不带。
    const raw = parseJson(a.raw_data, null);
    if (raw && typeof raw === 'object' && Object.keys(raw).length) {
        lines.push('原始检查数据：');
        lines.push(indentBlock(JSON.stringify(raw, null, 2), 2));
    }

    // 环境上下文：AI 要排查必须知道在哪台机器、什么版本
    const envBlock = describeEnv(env);
    if (envBlock.length) {
        lines.push('环境：');
        lines.push(...envBlock.map(l => `  - ${l}`));
    }

    lines.push('请核对证据链，确认这个趋向是否成立。');
    return lines.join('\n');
}

/** 按 result_id 取环境行并压成人能读的几行；查不到就返回空数组。 */
async function describeResultEnv(pool, resultId) {
    try {
        const [rows] = await pool.query(
            `SELECT env_name, cluster_ip, test_type, report_time, env_status,
                    env_context, product_version, init_prompt
               FROM testclaw_results_new WHERE result_id = ? LIMIT 1`, [resultId]);
        return describeEnv(rows[0] || null);
    } catch (_) {
        return [];
    }
}

/** 把环境行压成人能读的几行；缺的字段不占位。 */
function describeEnv(env) {
    if (!env) return [];
    const ctx = parseJson(env.env_context, {}) || {};
    const out = [];
    const pick = [
        ['环境', env.env_name || ctx.env_name],
        ['集群 IP', env.cluster_ip || ctx.cluster_ip],
        ['产品版本', env.product_version || ctx.product_version],
        ['检查类型', env.test_type],
        ['报告时间', env.report_time ? new Date(env.report_time).toISOString() : null],
        ['环境状态', env.env_status || ctx.status],
        ['检查说明', env.init_prompt],
    ];
    for (const [k, v] of pick) {
        if (v != null && v !== '') out.push(`${k}：${v}`);
    }
    return out;
}

function indentBlock(text, spaces) {
    const pad = ' '.repeat(spaces);
    return String(text).split('\n').map(l => pad + l).join('\n');
}

/**
 * 查一条巡检结果的全部审核记录（页面用）。
 * 关联异常内容，便于页面直接渲染，不用前端再拼两次查询。
 */
async function listByResult(pool, resultId) {
    const [rows] = await pool.query(
        `SELECT r.id, r.result_id, r.anomaly_id, r.disposition, r.confidence,
                r.evidence_snapshot, r.diagnosis_snapshot, r.prompt_used,
                r.status, r.decided_by, r.decided_at, r.decision_note,
                r.delivery_status, r.delivery_error, r.delivered_at,
                r.processing_state, r.batch_id, r.processed_at, r.process_error,
                r.result_summary, r.created_at, r.update_time,
                r.next_action, r.next_action_note,
                r.target_disposition, r.target_verdict, r.review_before_submit,
                a.type AS anomaly_type, a.description AS anomaly_description,
                a.verdict AS anomaly_verdict, a.verdict_label AS anomaly_verdict_label
           FROM ops_anomaly_review r
           JOIN testclaw_anomalies a ON a.id = r.anomaly_id AND a.is_current = 1
          WHERE r.result_id = ?
          ORDER BY r.status = 'pending' DESC, r.id ASC`,
        [resultId]);

    // 已裁决、还没入批的动作**一并带回来**：下发前预览要列出"这批到底会送什么"，
    // 而动作存在 ops_anomaly_action 上（审核行只有 next_action 的一段文字）。
    // 只回审核行的话，预览只能说"提 issue"，说不出是哪几条动作，
    // 更没法在预览里逐条撤回。
    const [acts] = await pool.query(
        `SELECT a.id, a.item_id, a.action, a.state, a.seq, a.group_id,
                i.anomaly_id
           FROM ops_anomaly_action a
           JOIN ops_anomaly_item i ON i.id = a.item_id
           JOIN testclaw_anomalies an ON an.id = i.anomaly_id AND an.is_current = 1
          WHERE i.result_id = ? AND a.batch_id IS NULL AND a.state = ?
          ORDER BY i.anomaly_id, a.seq, a.id`,
        [resultId, ia.STATE.QUEUED]);
    const byAnomaly = {};
    for (const a of acts) {
        (byAnomaly[a.anomaly_id] = byAnomaly[a.anomaly_id] || []).push({
            id: Number(a.id), item_id: Number(a.item_id), action: a.action,
            state: a.state, seq: a.seq, group_id: a.group_id,
        });
    }

    return rows.map(row => Object.assign({}, row, {
        evidence_snapshot: parseJson(row.evidence_snapshot, []),
        pending_actions: byAnomaly[row.anomaly_id] || [],
    }));
}

/**
 * 裁决。
 *
 * 只允许 pending → approved/rejected；重复裁决或已 superseded 的直接拒，
 * 避免两个人同时点造成状态互相覆盖。
 */
async function decide(pool, reviewId, { status, decidedBy, note, action, stage }) {
    if (status !== 'approved' && status !== 'rejected') {
        return { ok: false, code: 'BAD_STATUS', httpStatus: 400,
                 message: 'status 只能是 approved 或 rejected' };
    }
    // **通过和驳回都要带动作链**。
    //
    // 以前只有驳回收动作，通过就走"看 disposition 自动决定提 issue 还是沉淀经验"
    // ——但规格里通过是可以同时提 issue + 提经验的，也可能只改草稿、或者直接关闭。
    // 把通过当成"自动三分支"会把这条路堵死。
    //
    // 动作集按**阶段**校验（item_action.allowedActions），
    // 通过和驳回各自的集合由调用方给出 stage 决定。
    let act = null;
    const rawActions = action
        ? (Array.isArray(action.action) ? action.action : [action.action]).filter(Boolean)
        : [];
    if (rawActions.length) {
        // 通过和驳回走**同一个闸门**：阶段允许集 + 顺序约束。
        // 只靠词表校验不够——旧词表里 submit_issue 也是合法动作，
        // 但"驳回"阶段给人提交 issue 是荒谬的，必须按阶段拦。
        //
        const v = ia.planActions(rawActions, stage, {
            target_disposition: action.target_disposition,
            target_verdict: action.target_verdict,
            review_before_submit: !!action.review_before_submit,
        });
        if (!v.ok) return Object.assign({ httpStatus: v.httpStatus || 400 }, v);
        act = {
            actions: v.ordered,
            note: action.note || null,
            target_disposition: action.target_disposition || null,
            target_verdict: action.target_verdict || null,
            review_before_submit: action.review_before_submit ? 1 : 0,
        };
    } else if (status === 'rejected') {
        return { ok: false, code: 'NO_ACTION', httpStatus: 400,
                 message: '驳回必须给下一步动作（改定性趋向 / 重新诊断），只写理由执行机只能猜' };
    }
    const [rows] = await pool.query(
        'SELECT id, status FROM ops_anomaly_review WHERE id = ?', [reviewId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', httpStatus: 404, message: '审核记录不存在' };
    }
    if (rows[0].status !== 'pending') {
        return { ok: false, code: 'ALREADY_DECIDED', httpStatus: 409,
                 message: `这条已经是 ${rows[0].status}，不能重复裁决` };
    }
    // 人重新裁决后，上一轮的"结论不符"已经被人处理过，清掉标记
    await pool.query(
        `UPDATE ops_anomaly_review
            SET status = ?, decided_by = ?, decided_at = NOW(), decision_note = ?,
                next_action = ?, next_action_note = ?,
                target_disposition = ?, target_verdict = ?, review_before_submit = ?,
                diverged = 0, diverged_reason = NULL
          WHERE id = ?`,
        [status, decidedBy || null, note || null,
         act ? ia.serializeActions(act.actions) : null, act ? act.note : null,
         act ? act.target_disposition : null, act ? act.target_verdict : null,
         act ? act.review_before_submit : 0,
         reviewId]);
    return { ok: true, id: Number(reviewId), status,
             action: act ? Object.assign({}, act, { action: act.actions }) : null };
}

/**
 * 把裁决结果投递到审核会话（执行机 codex 收到后做后续提交）。
 *
 * 决策本身是按钮完成的（人点下去就落库），这里是**决策之后的动作**：
 * 让执行机知道"这条定了、走哪条路径"。投递失败不回滚裁决——人已经决定了，
 * 投递只是送达问题，所以要如实记 delivery_status，让人能看见并重投。
 *
 * 文案要让 AI 一眼看清：审的是哪条、结论是什么、接下来该干什么。
 */
function buildDecisionPrompt(review, note, action) {
    const approved = review.status === 'approved';
    const isProduct = review.disposition === 'product_issue';
    const lines = [
        `【审核结论】异常 #${review.anomaly_id} 的定性趋向${approved ? '已通过' : '被驳回'}。`,
        `- 趋向：${review.disposition}（可信度 ${review.confidence || '未知'}）`,
        `- 处置路径：${isProduct || review.disposition === 'undetermined' ? '提 issue 让开发排查' : '沉淀经验'}`,
    ];
    if (note) lines.push(`- 审核意见：${note}`);
    lines.push('');
    if (approved) {
        lines.push(isProduct || review.disposition === 'undetermined'
            ? '请调用 issue 技能，按这条异常的根因生成 issue 草稿，不要直接提交。'
            : '请调用经验管理技能，按这条异常的根因生成经验草稿，不要直接提交。');
        return lines.join('\n');
    }

    // 驳回只说理由是不够的：执行机得自己猜人要它干什么。
    // 所以驳回必须带动作（改定性趋向 / 重新诊断），人点按钮时选。
    // 可以是多个，按人给的顺序执行。
    lines.push('结论被驳回。');
    const acts = ia.toList(action && action.action);
    const desc = ia.describeActions(acts, action);
    if (desc) {
        lines.push(`- 下一步动作：${desc}`);
        if (acts.length > 1) {
            lines.push('  （顺序是审核人定的，不要调换；中间某步得出与后面步骤矛盾的结论时，'
                + '以现场证据为准，并在回执里说明改了哪一步。）');
        }
    } else {
        lines.push('- 下一步动作：未指定（平台没收到动作，请按审核意见自行判断并在回执里说明）');
    }
    if (acts.includes('change_disposition')) {
        lines.push('改完后请按新的结论重新提审，不要停在本次回执。');
    } else if (acts.includes('close_ignore') && acts.length === 1) {
        lines.push('回执 kind=no_output，在 payload.summary 里写清判定不成立的依据。');
    } else {
        lines.push('查完后回执 kind=diagnosis，payload 带 disposition 与可核验证据'
            + '（每条一句事实）；动作含改判定时另带 verdict。');
    }
    return lines.join('\n');
}

/**
 * 投递裁决到会话。
 *
 * @param {object} deps - { pool, sendPrompt(threadId, text, resultId) → {ok, ...} }
 * @param {number} reviewId
 * @param {string} note
 */
async function deliverDecision(deps, reviewId, note) {
    const { pool, sendPrompt } = deps;
    const [rows] = await pool.query(
        `SELECT id, result_id, anomaly_id, disposition, confidence, status,
                next_action, next_action_note, target_disposition, target_verdict,
                review_before_submit
           FROM ops_anomaly_review WHERE id = ?`, [reviewId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', httpStatus: 404, message: '审核记录不存在' };
    }
    const review = rows[0];
    if (review.status === 'pending') {
        return { ok: false, code: 'NOT_DECIDED', httpStatus: 409,
                 message: '还没裁决，不能投递' };
    }
    // 动作存在行上，重投时不用人再选一遍。旧数据是单值字符串，parseActions 兜住。
    const acts = ia.parseActions(review.next_action);
    const action = acts.length ? {
        action: acts,
        note: review.next_action_note,
        target_disposition: review.target_disposition,
        target_verdict: review.target_verdict,
        review_before_submit: !!review.review_before_submit,
    } : null;
    const text = buildDecisionPrompt(review, note, action);

    // 已入队的动作不由这里投递，统一交给「下发整批处理」。
    //
    // 以前裁决一落库就把 `buildDecisionPrompt` 投进会话，同时动作也进了队列；
    // 人再点「下发整批处理」，同一批动作又被拼进批次提示词投一次。
    // 结果是每条约两遍：执行机先按单条指示跑起来（"我会先核对现场证据…"），
    // 等批次到了再跑一遍。真实案例：会话 01a1a1aa 里 #293/#292/#290 三条
    // 审核结论提示词排在批次提示词之前，同一件事被派了两次。
    //
    // 判据是"这条裁决有没有动作"：
    //   - 有动作 → 一定在队列里，批次是唯一出口，这里不投；
    //   - 纯 close_ignore → 入队即终态、执行机无事可做，也不投；
    //   - 没有任何动作（历史数据 / 没选动作）才需要单独通知结论。
    //
    // 注意不能用 `some(isDispatchable)` 判断：close_ignore 也不是
    // dispatchable，那样它会被误判成"没动作"而继续投递（原来的 bug）。
    //
    // 投递本身没有丢：`/reviews/:id/redeliver` 仍可手动补投，
    // 用于"裁决时执行机离线、后来想让他知道"这种场景。
    if (action) {
        await pool.query(
            `UPDATE ops_anomaly_review
                SET delivery_status = 'not_required', delivery_error = NULL, delivered_at = NULL
              WHERE id = ?`, [reviewId]);
        return { ok: true, delivered: false, notRequired: true, queuedOnly: true,
                 prompt: text, action, threadId: null, createdSession: false };
    }

    // 没有动作（历史数据 / 未选动作的裁决）才需要单独通知执行机
    // 「这条定了、结论是什么」，否则执行机永远不知道裁决结果。

    let r;
    try {
        r = await sendPrompt(review.result_id, text);
    } catch (e) {
        r = { ok: false, code: 'DELIVER_FAILED', message: e.message };
    }

    const ok = !!(r && r.ok);
    // 记下投递结果：失败也要留痕，否则人以为执行机已经收到了
    await pool.query(
        `UPDATE ops_anomaly_review
            SET delivery_status = ?, delivery_error = ?, delivered_at = ?
          WHERE id = ?`,
        [ok ? 'delivered' : 'failed', ok ? null : (r && (r.message || r.code) || 'unknown'),
         ok ? new Date() : null, reviewId]);

    if (!ok) {
        return { ok: false, code: 'DELIVERY_FAILED', httpStatus: 502,
                 message: '裁决已记录，但未能送达会话',
                 detail: (r && (r.message || r.code)) || null,
                 prompt: text };
    }
    return { ok: true, delivered: true, prompt: text, action,
             threadId: r.threadId || null, createdSession: !!r.createdSession };
}

/**
 * 把一条已闭环的异常重新打开，回到「待审核」。
 *
 * 闭环是人对这条的最终判断（提了 issue / 发了经验 / 判无效 / 判重复），
 * 但判断可能错。错的时候要能退回来重审——以前没有任何入口，闭环是单向门。
 *
 * 一次要动四处，缺一处就会卡住或立刻被打回：
 *   1. `lifecycle.reopen` —— 清闭环标记 + 作废本轮动作（否则 deriveStage
 *      仍看到"动作全终态"，页面马上又显示已闭环）；
 *   2. 旧审核行 `processing_state='done'` → `not_required`
 *      （否则 ensureReviewRow 的 already_processed 拦着，建不出新行）；
 *   3. `ensureReviewRow` 建一条新的 pending 行（待审核列表才看得到它）；
 *   4. `syncLifecycle` 同步成 reviewing。
 *
 * 沿用 `anomaly_correction.createRecheckReview` 的同一套做法（那是重查后
 * 重开一轮的既有先例），不另立机制。
 */
async function reopenAnomaly(pool, anomalyId, by) {
    const lifecycle = require('./lifecycle');
    const [rows] = await pool.query(
        `SELECT id, result_id, verdict, disposition, disposition_confidence,
                disposition_evidence, disposition_argument, diagnosis_note,
                issue_url, experience_id
           FROM testclaw_anomalies WHERE id = ?`, [anomalyId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', httpStatus: 404, message: '异常不存在' };
    }
    const a = rows[0];
    const opened = await lifecycle.reopen(pool, anomalyId, { note: by });
    if (!opened.ok) {
        return { ok: false, code: opened.code, httpStatus: 409, message: opened.message };
    }

    // 「无需处理」组（已知问题/已知非问题/待人工处理）本来就不建审核行——
    // 重新打开后也不该硬塞一条进去，它们走的是 no_review 的重查入口。
    const noneNeeded = a.verdict
        && ia.processStateOf(a.verdict) === ia.PROCESS_STATE.NONE_NEEDED;

    let created = null;
    if (!noneNeeded) {
        await pool.query(
            `UPDATE ops_anomaly_review SET processing_state = 'not_required'
              WHERE result_id = ? AND anomaly_id = ? AND processing_state = 'done'`,
            [a.result_id, anomalyId]);
        // 旧行一律压成 superseded：这条闭环所依据的裁决已经不是当前结论了，
        // 留在 pending 会让同一异常出现两条待审
        await pool.query(
            `UPDATE ops_anomaly_review SET status = 'superseded'
              WHERE result_id = ? AND anomaly_id = ? AND status IN ('pending', 'approved', 'rejected')`,
            [a.result_id, anomalyId]);
        const r = await ensureReviewRow(pool, a.result_id, anomalyId, a);
        if (r.created) created = r.review;
    }

    // 动作链已作废，重新算一次阶段；然后同步对外状态
    const [items] = await pool.query(
        'SELECT id FROM ops_anomaly_item WHERE anomaly_id = ?', [anomalyId]);
    let stage = null;
    if (items.length) {
        stage = await require('./anomaly_item').refreshStage(pool, items[0].id);
    }
    await require('./review_batch').syncLifecycle(pool, anomalyId);
    return {
        ok: true,
        reopenedFrom: opened.from,
        review: created,
        stage,
    };
}

/**
 * 驳回后重新提审：旧行标 superseded，再建一条新的 pending。
 *
 * 为什么新开行而不是改状态：审核历史值得留痕——"第一次提了被驳、第二次改进了"
 * 这个过程本身就是经验。改状态会把历史抹掉。
 */
async function resubmit(pool, reviewId, a) {
    const [rows] = await pool.query(
        'SELECT id, result_id, anomaly_id, status FROM ops_anomaly_review WHERE id = ?',
        [reviewId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', httpStatus: 404, message: '审核记录不存在' };
    }
    const old = rows[0];
    if (old.status !== 'rejected') {
        return { ok: false, code: 'NOT_REJECTED', httpStatus: 409,
                 message: '只有被驳回的记录才能重新提审' };
    }
    await pool.query(
        "UPDATE ops_anomaly_review SET status = 'superseded' WHERE id = ?", [reviewId]);
    const created = await ensureReviewRow(pool, old.result_id, old.anomaly_id, a || {});
    if (created.skipped === 'no_disposition') {
        return { ok: false, code: 'NO_DISPOSITION', httpStatus: 400,
                 message: '重新提审必须带上趋向' };
    }
    // 旧行已经被压成 superseded，新行没建出来就等于把这条异常的审核入口弄丢了。
    // 原来除 no_disposition 外一律返回 ok:true（already_processed / none_needed /
    // already_pending / bad_disposition 都落这里），页面刷新后既无待审行也无历史待审项。
    if (!created.review) {
        return { ok: false, code: created.skipped || 'REVIEW_NOT_CREATED', httpStatus: 409,
                 message: `重新提审未生成审核行（${created.skipped || 'unknown'}）`,
                 superseded: Number(reviewId) };
    }
    return { ok: true, superseded: Number(reviewId), review: created.review };
}

/**
 * 解析这次检查该用哪个会话。
 *
 * 有原会话就用（带完整原始上下文，AI 记得当时看到了什么）。
 * 没有（非平台下发：手工跑/别的调度器/CI）是**合法状态**，不是错误——
 * 此时返回 needsNewSession，由调用方新建会话并回填，页面要标注"无原始上下文"。
 */
async function resolveSession(pool, resultId) {
    const [rows] = await pool.query(
        'SELECT codex_thread_id FROM testclaw_results_new WHERE result_id = ?', [resultId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', httpStatus: 404, message: '巡检结果不存在' };
    }
    const threadId = rows[0].codex_thread_id || null;
    if (threadId) return { ok: true, threadId, reused: true, hasContext: true };
    return {
        ok: true, threadId: null, reused: false, hasContext: false,
        needsNewSession: true,
        // 说清楚为什么没有上下文，别让人误以为 AI "记得当时的情况"
        note: '本次检查不是平台下发，没有可复用的原会话。'
            + '新会话没有原始上下文，AI 只能依据报告数据回答。',
    };
}

/** 回填新建会话的 id（非平台下发时，平台另开会话后调用）。 */
async function bindSession(pool, resultId, threadId) {
    const [r] = await pool.query(
        `UPDATE testclaw_results_new SET codex_thread_id = ?
          WHERE result_id = ? AND (codex_thread_id IS NULL OR codex_thread_id = '')`,
        [threadId, resultId]);
    return { ok: true, updated: !!(r && r.affectedRows > 0) };
}

module.exports = {
    STATUS, VALID_DISPOSITION,
    ensureReviewRow, ensureReviewForPendingWork, hasPendingReviewWork,
    shouldReviewDespiteNoneNeeded,
    promoteNoneNeeded, buildPrompt, describeResultEnv, listByResult, decide, resubmit, reopenAnomaly,
    resolveSession, bindSession,
    buildDecisionPrompt, deliverDecision,
};
