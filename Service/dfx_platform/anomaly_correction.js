/**
 * 异常纠正：给**没经过 ops-unmatched-diagnose 的结论**补做一次诊断。
 *
 * 两条不同的路，分界不是 verdict 的字面值，而是**这条进没进过诊断层**：
 *
 *   审核（ops_anomaly_review）   诊断层跑过（带定性趋向）
 *       跑过但定不了性 → pending + 趋向 → 人裁决成立/驳回。
 *
 *   纠正（本模块）               没进过诊断层（没有现场证据）
 *       - verdict ∈ {suspected_bug, known_non_bug, known_bug, manual_processing}
 *         结论是经验匹配 / 复杂验证直接给的：匹配上且适用条件成立 → 直接
 *         adopted；没匹配上 → all_passed 或 suspected_bug。看的是"以前有没有
 *         类似经验"，不是"这台机器现在到底怎么了"。所以机器说"已知非 bug"，
 *         可能只是少数几条弱经验压过了现场证据。
 *       - **verdict = pending 但没有定性趋向**：同样是经验匹配给不出结论
 *         就落到 pending，从没做过现场诊断，也该能纠正。
 *
 * **pending 且已有趋向的不可纠正**：那是诊断层明确判过"定不了性"，再跑一遍
 * 不会得到新东西，该走审核。用 disposition 是否有值来分辨这两类 pending ——
 * 诊断层定不了性时会写下趋向快照（哪怕值是 undetermined）。
 *
 * 链路与驳回一致：人给指示 → 下达 → 执行机查 → rediagnosed 回执 → 写回异常。
 * 回执定位沿用它那套（source_item_key → source_uuid → anomaly_id），
 * 平台侧 receiveReceipt 在审核行找不到时再查这张表。
 */

const log = require('../utils/logger').createLogger('anomaly_correction');
const ia = require('./item_action');
const receiptEnvelope = require('./receipt_envelope');

const STATUS = ['pending', 'dispatched', 'resolved', 'dismissed'];

/**
 * 可纠正的 verdict：**所有没经过诊断层的结论**。
 *
 * 这份清单是"排除了诊断层"得到的结果，不是随手列举：
 *   pending            → 诊断层处理过（定不了性），归审核，**不可纠正**
 *   suspected_bug      → 无匹配经验，或经验判 bug；结论来自经验匹配
 *   known_non_bug      → 经验判定非 bug，或无匹配且 all_passed
 *   known_bug          → 经验库确认的已知问题
 *   manual_processing  → 确认非 bug，但需人工介入
 * 后四种在 select_candidates.py 里要么没入选（not_bug+gate passed、
 * known_issue_linked 无新矛盾），要么根本没经过 classify，所以一条现场证据
 * 都没采过。
 */
const CORRECTABLE_VERDICTS = ['suspected_bug', 'known_non_bug', 'known_bug', 'manual_processing'];

/** 不可纠正的（用于错误信息里说清楚该走哪条路） */
const REVIEW_VERDICT = 'pending';

/**
 * 审核"已完结"的口径：人裁过了（approved/rejected），且执行机那一步要么不用做
 * （not_required，比如驳回后只是等补查）要么已经做完（done）。
 *
 * 为什么 failed 不算完结：那一轮后续动作没成，结论还没落地，这时候提纠正
 * 会和它抢同一件事。
 * superseded 也不算：被取代的裁决不是"有了结论"，是"这一版不用管了"。
 */
const REVIEW_SETTLED_STATUS = ['approved', 'rejected'];
const REVIEW_SETTLED_PROC = ['not_required', 'done'];

/** 读这条异常当前版本的审核行（没有就返回 null） */
async function loadReviewOf(pool, resultId, anomalyId) {
    const [rows] = await pool.query(
        `SELECT status, processing_state FROM ops_anomaly_review
          WHERE result_id = ? AND anomaly_id = ? ORDER BY id DESC LIMIT 1`,
        [resultId, anomalyId]);
    return rows && rows.length ? rows[0] : null;
}

/**
 * 报告侧 verdict → 展示标签，**逐字抄自** ops-report
 * `scripts/data_processor.py:classify_anomaly` 的 label_map。
 *
 * 抄一份是因为回执直接改 `testclaw_anomalies.verdict`，却没有人再跑一遍
 * classify_anomaly 去更新 `verdict_label`。不改标签就会出现
 * "✅ 已知非BUG" 配 verdict=suspected_bug 这种自相矛盾的显示。
 * 原文是唯一依据——标签里连 emoji 都要一致，否则同一条异常在两个页面
 * 长得不一样。
 */
const VERDICT_LABELS = {
    known_non_bug: '✅ 已知非BUG',
    suspected_bug: '🔴 疑似BUG',
    known_bug: '🐛 已知BUG',
    pending: '⚠️ 待确认',
    manual_processing: '🟠 待人工处理',
};

function verdictLabel(v) {
    return VERDICT_LABELS[v] || null;
}

/**
 * 建一条纠正。
 *
 * 幂等口径：同一异常已有 pending/dispatched 的纠正就不再建——
 * 人点两下不该产生两条指示，执行机会做两遍。
 */
async function create(pool, resultId, anomalyId, input) {
    // 纠正入口对应"补充处理"阶段：只能选 生成issue草稿 /
    // 生成经验草稿 / 重新诊断。动作集与审核入口共用 item_action，
    // 不在该阶段的组合直接拒。
    const rawActions = input && input.action
        ? (Array.isArray(input.action) ? input.action : [input.action]).filter(Boolean) : [];
    const v = ia.planActions(rawActions, ia.STAGE.SUPPLEMENT, {
        target_disposition: input && input.target_disposition,
        target_verdict: input && input.target_verdict,
    });
    if (!v.ok) return Object.assign({ httpStatus: 400 }, v);

    const [aRows] = await pool.query(
        `SELECT id, verdict, verdict_label, disposition FROM testclaw_anomalies
          WHERE result_id = ? AND id = ? AND is_current = 1 LIMIT 1`,
        [resultId, anomalyId]);
    if (!aRows.length) {
        return { ok: false, code: 'ANOMALY_NOT_FOUND', httpStatus: 404,
                 message: '异常不存在或不是当前版本' };
    }
    const a = aRows[0];

    // 可纠正的三种情形：
    //
    // 1) 未进诊断层的四种结论（CORRECTABLE_VERDICTS）——本来就可纠正。
    // 2) pending 但**没有定性趋向**：经验匹配挑不出结论就落成"待确认"，
    //    现场一次都没查过，跟上面四种同类。
    // 3) **审核已完结**（approved/rejected 且后续动作做完或无需做）：
    //    裁决时看的证据可能不成立，或者当时只能凭现有材料下结论。完结不等于
    //    结论正确，允许推翻重查。判 pending 的审核行不算完结，那是还没裁。
    //
    // 仍然拦住的只有一种：pending + 有趋向 + **审核正在进行**。那是诊断层
    // 明确说了"定不了性"、正等人裁决，此时提纠正会绕开正在进行的审核。
    //
    // 关键区分：**没有审核行 ≠ 审核未完**。没有审核行意味着没人能裁决，
    // 拦住纠正等于把这条异常锁死——审核说"你该去纠正"，纠正说"你该先去审核"，
    // 两条路互相指向对方（#234 就卡在这里，重查过一次之后彻底没有出口）。
    // 没有审核行时放行纠正：重查得出的结论会回流成一条待裁记录（见 receiveReceipt）。
    const verdict = a.verdict || null;
    const hasDisposition = !!(a.disposition && String(a.disposition).trim());
    const rv = await loadReviewOf(pool, resultId, anomalyId);
    const reviewSettled = !!rv && REVIEW_SETTLED_STATUS.includes(rv.status)
        && REVIEW_SETTLED_PROC.includes(rv.processing_state);

    const allowedByVerdict = verdict === REVIEW_VERDICT
        ? (!hasDisposition || !rv || reviewSettled)
        : CORRECTABLE_VERDICTS.includes(verdict);

    if (!allowedByVerdict) {
        if (verdict === REVIEW_VERDICT) {
            // 走到这里 rv 一定存在（没审核行已在 allowedByVerdict 放行）
            return { ok: false, code: 'NOT_CORRECTABLE_PENDING', httpStatus: 409,
                     message: `这条正在审核中（状态「${rv ? rv.status : '未知'}」，`
                         + `处理「${rv ? rv.processing_state : '未知'}」）。`
                         + '请先在审核里裁决；裁决完结后可提纠正' };
        }
        return { ok: false, code: 'NOT_CORRECTABLE_VERDICT', httpStatus: 409,
                 message: verdict
                     ? `判定 ${verdict} 不在可纠正范围（${CORRECTABLE_VERDICTS.join('/')}）`
                     : '这条还没有机器判定，无从纠正' };
    }

    const [exist] = await pool.query(
        `SELECT id FROM ops_anomaly_correction
          WHERE result_id = ? AND anomaly_id = ? AND status IN ('pending','dispatched')
          LIMIT 1`, [resultId, anomalyId]);
    if (exist.length) {
        return { ok: false, code: 'ALREADY_CORRECTING', httpStatus: 409,
                 message: '这条已经在纠正中，等这一轮有结论再提新的',
                 correctionId: exist[0].id };
    }

    // 动作是有序数组，存 JSON：`[recollect_log, recheck]` 与反过来的含义不同，
    // 不能压成单个值，也不能存成集合（集合会丢掉顺序）。
    const [ins] = await pool.query(
        `INSERT INTO ops_anomaly_correction
           (result_id, anomaly_id, verdict_snapshot, disposition_snapshot, reason,
            next_action, next_action_note, target_disposition, target_verdict,
            review_before_submit, status, processing_state, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', ?)`,
        [resultId, anomalyId, a.verdict || null, a.disposition || null,
         (input && input.reason) || null,
         ia.serializeActions(v.ordered), (input.note || '').slice(0, 512) || null,
         input.target_disposition || null, input.target_verdict || null,
         input.review_before_submit ? 1 : 0,
         (input && input.createdBy) || null]);

    return { ok: true, correction: { id: ins.insertId, anomaly_id: anomalyId, status: 'pending' } };
}

/**
 * 列某结果的**待下达**纠正（status='pending'）。
 *
 * 页面用它跟审核的"待下发"一起算进同一个按钮的数字——纠正不再有独立的
 * 下达入口，人看的就是"这一批要发出去几条"。
 */
async function listPending(pool, resultId) {
    const [rows] = await pool.query(
        `SELECT c.id, c.anomaly_id, c.verdict_snapshot, c.disposition_snapshot,
                c.reason, c.next_action, c.next_action_note, c.batch_id,
                a.type AS anomaly_type, a.description AS anomaly_description
           FROM ops_anomaly_correction c
           JOIN testclaw_anomalies a ON a.id = c.anomaly_id AND a.is_current = 1
          WHERE c.result_id = ? AND c.status = 'pending'
          ORDER BY c.id`, [resultId]);
    return rows;
}

/** 列某结果的纠正记录（页面显示"这条被纠正过没有") */
async function listByResult(pool, resultId) {
    const [rows] = await pool.query(
        `SELECT c.*, a.type AS anomaly_type, a.description AS anomaly_description,
                a.verdict AS anomaly_verdict
           FROM ops_anomaly_correction c
           JOIN testclaw_anomalies a ON a.id = c.anomaly_id AND a.is_current = 1
          WHERE c.result_id = ?
          ORDER BY c.id DESC`, [resultId]);
    return rows;
}

/**
 * 拼纠正提示词。
 *
 * 与 buildBatchPrompt 同构（执行机认同一种清单格式），只是这里只有一条。
 *
 * 两件事必须写明，否则这次纠正白做：
 *   1. 原判定是什么 —— 否则执行机不知道自己在推翻什么；
 *   2. 原判定**没经过诊断** —— 否则它会把经验匹配的结论当成已验证的事实，
 *      照着复述一遍就交差。
 */
function buildPrompt(resultId, c, a, opts = {}) {
    const lines = [
        `【异常纠正】结果 ${resultId} 的一条异常需要补做现场诊断，请按要求排查。`,
        '',
        // 说清"这条没进过诊断层"是关键：执行机不知道这一点，就会把既有结论
        // 当成已验证的事实，照着它复述一遍，等于什么都没查。
        '这条异常**没有经过 ops-unmatched-diagnose** —— 它的判定来自经验匹配/复杂验证，'
            + '没有采集过现场证据。',
        '',
        `1. 异常 #${c.anomaly_id}（${a && a.source_item_key
            ? `source_item_key=${a.source_item_key}`
            : (a && a.source_uuid ? `source_uuid=${a.source_uuid}` : `anomaly_id=${c.anomaly_id}`)}）`,
        // pending 而没有趋向的情况要单独说明，否则执行机会以为"待确认"是诊断
        // 层判过的结论，猜不透为什么又要它纠正一次。
        `   - 机器原判定：${c.verdict_snapshot || '未知'}${c.disposition_snapshot
            ? `（趋向 ${c.disposition_snapshot}）` : ''}（来自经验匹配，未经诊断）`,
        ...(c.verdict_snapshot === REVIEW_VERDICT && !c.disposition_snapshot
            ? ['   - 注意：它是「待确认」但**没有定性趋向**——说明经验匹配挑不出结论就'
                + '交给了人，现场一次都没查过。不要把它当成诊断层处理过的结论。']
            : []),
    ];
    if (a && a.description) lines.push(`   - 检查项：${a.type || ''} — ${a.description}`);
    if (c.reason) lines.push(`   - 纠正理由：${c.reason}`);
    // 动作可以是一串（先补日志、再重跑、才改判定）。describe 对多动作输出
    // 带序号的步骤，顺序是纠正人定的，执行机不能自己重排。
    const acts = ia.parseActions(c.next_action);
    const desc = ia.describeActions(acts, {
        target_disposition: c.target_disposition,
        target_verdict: c.target_verdict,
        review_before_submit: !!c.review_before_submit,
    });
    lines.push(`   - 下一步动作：${desc || '未指定（按纠正理由自行判断，并在回执里说明）'}`);
    if (acts.length > 1) {
        lines.push('     （按上面的顺序执行，不要调换；中间某步得出与后面步骤矛盾的结论时，'
            + '以现场证据为准，并在回执里说明改了哪一步。）');
    }
    if (c.next_action_note) lines.push(`   - 补充说明：${c.next_action_note}`);
    lines.push('');
    lines.push('要求：按上面这个动作**实际去查**（采现场证据，不是读报告下结论），'
        + '不要复述机器原结论。查完立刻回执，结论放在 payload.disposition / payload.evidence 里'
        + '（每条证据一句可核验的事实）。');
    if (acts.includes('change_disposition')) {
        lines.push('动作含改定性趋向：payload 里还要给 disposition，'
            + '否则页面会显示旧的结论。');
    }
    lines.push('');
    // 回执地址写全。仅说"调用动作回执接口"是不够的：执行机不知道平台在哪，
    // 技能里的 {PLATFORM_BASE} 只是占位符，它自己拼出过
    // /api/testclaw/actions/result（HTTP 404，回执全丢）。
    const batchId = opts.batchId;
    const base = String(opts.baseUrl || '').replace(/\/+$/, '');
    // 一句"不要猜地址"：现场出过执行机自己拼 /api/testclaw/actions/result
    // 的事，拼出来是 404，它还以为自己发成功了。明确点出这一点比只给地址更保险。
    lines.push('【回执方式】地址就是下面这个，**不要自己拼**（猜出来的路由不存在，会 404）。');
    if (batchId) {
        lines.push(`  POST ${base}/api/testclaw/batches/${batchId}/receipt`);
        lines.push('  Content-Type: application/json');
        // 信封格式（version 2）：kind=diagnosis，结论在 payload 里。
        // 老格式 rediagnosed 平台仍收（映射成 diagnosis），但不建可提交产物。
        lines.push(`  body: { "envelope": { "version": 2, "receipt_id": "<uuid>", `
            + `"item": { "anomaly_id": ${c.anomaly_id} }, "kind": "diagnosis", "outcome": "ok" },`);
        lines.push('          "payload": { "disposition": "<product_issue|non_product_issue|undetermined>", '
            + '"summary": "<结论依据>", "evidence": ["<事实1>", "<事实2>"] } }');
        lines.push('  结论与你被要求的不一致时加 "diverged": true + "diverged_reason"，不要迎合改写结论。');
        lines.push(`  批次号 ${batchId}；全部回执完后 POST ${base}/api/testclaw/batches/${batchId}/finalize（可选）。`);
        lines.push('  重复回执以最后一次为准，幂等。');
    } else {
        lines.push('  POST {平台地址}/api/testclaw/batches/{批次号}/receipt，'
            + 'body 见技能 ops-review-process 的 §3.1。');
    }
    return lines.join('\n');
}

/**
 * 下发一条纠正到会话。
 *
 * 与批次下发同样的三态处理：成功 → dispatched；失败 → 如实记 failed、
 * **不改环境状态**（没送到就不该显示"处理中"），可重投。
 */
async function dispatch(deps, correctionId, ownerId) {
    const { pool, sendPrompt } = deps;
    const [rows] = await pool.query(
        `SELECT c.*, a.source_item_key, a.source_uuid, a.type, a.description
           FROM ops_anomaly_correction c
           JOIN testclaw_anomalies a ON a.id = c.anomaly_id AND a.is_current = 1
          WHERE c.id = ?`, [correctionId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', httpStatus: 404, message: '纠正记录不存在' };
    }
    const c = rows[0];
    if (c.status !== 'pending') {
        return { ok: false, code: 'BAD_STATUS', httpStatus: 409,
                 message: `纠正状态是 ${c.status}，只能下达待下达的` };
    }

    // 回执地址：优先用 deps 传进来的平台地址；纠正若已挂批，用它的批次号，
    // 否则说明这条是**单条下发**（不走批次），此时没有批次可回执——但仍要
    // 给出地址格式，否则执行机会自己拼出一个不存在的路由。
    const text = buildPrompt(c.result_id, c, c, {
        batchId: c.batch_id || null,
        baseUrl: deps.baseUrl || '',
    });
    let sent;
    try {
        sent = await sendPrompt(c.result_id, text, ownerId);
    } catch (e) {
        sent = { ok: false, code: 'DELIVERY_FAILED', message: e.message };
    }

    if (!sent || !sent.ok) {
        const err = String((sent && (sent.message || sent.code)) || '投递失败').slice(0, 500);
        await pool.query(
            `UPDATE ops_anomaly_correction
                SET delivery_status = 'failed', delivery_error = ? WHERE id = ?`,
            [err, correctionId]);
        return { ok: false, code: 'DELIVERY_FAILED', httpStatus: 502,
                 message: '纠正已记录，但未能送达执行机', detail: err,
                 prompt: text, correctionId };
    }

    const threadId = sent.threadId || null;
    await pool.query(
        `UPDATE ops_anomaly_correction
            SET status = 'dispatched', processing_state = 'processing',
                delivery_status = 'delivered', delivery_error = NULL,
                dispatched_at = NOW(), codex_thread_id = COALESCE(?, codex_thread_id)
          WHERE id = ?`, [threadId, correctionId]);

    log.info(`[Correction] 已下达 correction=${correctionId} anomaly=${c.anomaly_id}`);
    return { ok: true, correctionId, threadId, prompt: text };
}

/**
 * 收纠正的回执（由 review_batch.receiveReceipt 兜底调用）。
 *
 * 只处理 rediagnosed / failed / issue / experience_draft：
 * 纠正的目的是让结论变，所以结果落在异常本身（disposition / verdict），
 * 同时把回执正文留在这行上供页面看。
 */
async function receiveReceipt(pool, correctionId, payload) {
    // 与审核侧共用同一套归一化。原来这里自己解 `payload.kind` /
    // `payload.summary` / `payload.new_disposition`——那是信封之前的形状。
    // P3 把回执改成 {envelope, payload} 两层之后，这三行全部取到 undefined：
    // 结论不写回、summary 是空串、失败永远判不出来。改一次不如收成一条路径。
    // 先取纠正行再归一化：路由从 URL 拿 correctionId，回执里（尤其老格式）
    // 常常不带 source_item_key/source_uuid。定位信息本来就在这行上，
    // 补进去再校验——否则 normalize 会判 MISSING_KEY 把一条好回执整条拒掉。
    const [rows] = await pool.query(
        'SELECT id, result_id, anomaly_id, next_action FROM ops_anomaly_correction WHERE id = ?',
        [correctionId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', httpStatus: 404, message: '纠正记录不存在' };
    }
    const c = rows[0];

    const input = (payload && typeof payload === 'object')
        ? Object.assign({}, payload, { anomaly_id: payload.anomaly_id || c.anomaly_id })
        : { anomaly_id: c.anomaly_id };
    const norm = receiptEnvelope.normalize(input);
    if (!norm.ok) {
        return { ok: false, code: norm.code, httpStatus: norm.httpStatus || 400, message: norm.message };
    }
    const rc = norm.receipt;
    const failed = rc.outcome === 'error' || rc.kind === 'error';
    const text = failed
        ? String(rc.payload.error || rc.payload.summary || '处理失败').slice(0, 500)
        : String(rc.payload.summary || rc.payload.body_md || '').slice(0, 4000);

    // 失败时退回 pending 而不是留在 dispatched：dispatch 只认 pending，
    // 留在 dispatched 就重投不了，人只能去数据库改状态。
    await pool.query(
        `UPDATE ops_anomaly_correction
            SET processing_state = ?, status = ?, resolved_at = ?,
                result_summary = ?, process_error = ?
          WHERE id = ?`,
        [failed ? 'failed' : 'done', failed ? 'pending' : 'resolved',
         failed ? null : new Date(), text, failed ? text : null, correctionId]);

    // 纠正也能出产物：让人「重查一下」往往顺带得到一份 issue / 经验草稿。
    // 审核侧建 artifact 的逻辑在 review_batch.receiveReceipt 里，这边原来没有，
    // 同样的回执走纠正路径就凭空少一个提交按钮。
    // 一对多：诊断回执可能同时带两种草稿，按 artifactKindsOf 逐个建。
    // 带着提交凭据的 issue / 经验回执说明已经交出去了，不再建待提交草稿
    // ——否则纠正完结了，异常却因为挂着 pending 产物一直停在 needs_decision。
    const committed = receiptEnvelope.outcomeIsCommitted(null, rc.payload)
        && (rc.kind === 'issue' || rc.kind === 'experience_draft');
    const artifactKinds = committed ? [] : receiptEnvelope.artifactKindsOf(rc);
    for (const kind of artifactKinds) {
        const draft = rc.kind === 'diagnosis'
            ? rc.payload[kind === 'issue' ? 'issue_draft' : 'experience_draft']
            : rc.payload;
        if (!draft || typeof draft !== 'object') continue;
        await require('./anomaly_artifact').createFromReceipt(pool, {
            anomalyId: c.anomaly_id, resultId: c.result_id, correctionId,
            receiptId: artifactKinds.length > 1 ? `${rc.receiptId}:${kind}` : rc.receiptId,
            kind, payload: draft, envelope: payload.envelope,
        });
    }

    // 结论写回异常本身：纠正的意义就是让下一次看到的判定是修正后的
    const newDisp = rc.payload.disposition;
    const newVerdict = rc.payload.verdict;
    let reReview = null;
    if (!failed && (newDisp || newVerdict)) {
        const sets = [];
        const params = [];
        if (newDisp) { sets.push('disposition = ?'); params.push(newDisp); }
        if (newVerdict) {
            sets.push('verdict = ?'); params.push(newVerdict);
            // 只改 verdict 会让页面显示旧标签（"✅ 已知非BUG"配上 verdict=bug），
            // 判定和标签必须一起走，否则看着像没改
            sets.push('verdict_label = ?'); params.push(verdictLabel(newVerdict));
        }
        if (rc.payload.evidence) {
            sets.push('disposition_evidence = ?');
            params.push(JSON.stringify(rc.payload.evidence));
        }
        // 新结论对应新的论证；回执没带就清空旧论证，避免结论与论证对不上
        if (newDisp) {
            const arg = (rc.payload.argument && typeof rc.payload.argument === 'object'
                && !Array.isArray(rc.payload.argument))
                ? JSON.stringify(rc.payload.argument) : null;
            sets.push('disposition_argument = ?');
            params.push(arg);
        }
        if (text) { sets.push('diagnosis_note = ?'); params.push(text.slice(0, 2000)); }
        params.push(c.anomaly_id);
        await pool.query(
            `UPDATE testclaw_anomalies SET ${sets.join(', ')} WHERE id = ?`, params);

        // 重查出了结论 → 回流到审核线，让人定夺。
        //
        // 不回流的话这条异常就走进了死路：纠正已完结，`tcCanCorrect` 因为
        // "审核未完结"判 false 不给纠正按钮，可它压根没有审核行，
        // 于是审核和纠正两条路同时关着，页面上一个能点的下一步都没有
        // （真实案例：异常 #234 纠查出 OOM killer，页面只剩「需调整」和关闭）。
        //
        // 纠正的定位因此收紧为：**过程流水在纠正表，结论必须回到唯一的裁决线**。
        // 新审核行带上重查得到的趋向与证据，人在页面上点通过/驳回即可——
        // 通过按趋向出 issue，驳回再查一轮，两条路都通。
        const [fresh] = await pool.query(
            `SELECT id, result_id, source_uuid, type, description, verdict, verdict_label,
                    disposition, disposition_confidence, disposition_evidence,
                    disposition_argument, diagnosis_note
               FROM testclaw_anomalies WHERE id = ?`, [c.anomaly_id]);
        if (fresh.length) {
            reReview = await createRecheckReview(pool, {
                resultId: c.result_id,
                anomalyId: c.anomaly_id,
                anomaly: fresh[0],
                correctionId,
                evidence: rc.payload.evidence || [],
                summary: text,
            });
        }
    }

    return { ok: true, correctionId, anomalyId: c.anomaly_id,
             state: failed ? 'failed' : 'done',
             reReview: reReview || null };
}

/**
 * 为重查得出的新结论建一条待裁决的审核行。
 *
 * 直接复用 `ensureReviewRow`（幂等、会跳过已 pending 的），但两处补丁：
 *   - 它读 `a.disposition` 决定建不建，这里必须保证异常行上已经有新趋向
 *     （调用方在前面刚 UPDATE 过），否则会以 `no_disposition` 静默跳过；
 *   - `prompt_used` 要写明"结论来自纠正 #N 的重查"，否则人打开审核看到的
 *     提示词和第一次提审一模一样，分不清这是新证据还是老结论复读。
 *
 * 失败只记日志，不让它影响回执本身：纠正已经查完了，写不写得出审核行
 * 是后续问题，不该回滚已完成的结论。
 */
async function createRecheckReview(pool, ctx) {
    try {
        const review = require('./anomaly_review');
        // 重查带回来的是**新证据**，即使这条以前审过并处理完了，也该重开一轮：
        // ensureReviewRow 的 already_processed 是为「报告重推」防重复审批设的，
        // 这里恰好相反——人主动要求重查且查出了不同结论，正是要再裁一次。
        await pool.query(
            `UPDATE ops_anomaly_review SET processing_state = 'not_required'
              WHERE result_id = ? AND anomaly_id = ? AND processing_state = 'done'`,
            [ctx.resultId, ctx.anomalyId]);
        const created = await review.ensureReviewRow(
            pool, ctx.resultId, ctx.anomalyId, ctx.anomaly);
        if (!created.created) {
            // already_pending 说明已经在等人裁，不用再造一条。
            log.info(`[Correction] correction=${ctx.correctionId} 未新建审核行：${created.skipped}`);
            return null;
        }
        // 补提示词：说明这条结论是怎么来的，以及人现在要判断什么。
        // 用 uuid 指认（与会话内其它地方同一个身份），短 id 只作人看的辅助。
        const anomalyUuid = ctx.anomaly.source_uuid
            || require('./item_action').deriveUuid(ctx.anomaly.result_id || ctx.resultId, ctx.anomalyId);
        const prompt = [
            `现在审核的是异常 ${anomalyUuid}（记录 #${ctx.anomalyId}）：${ctx.anomaly.type || ''} — ${ctx.anomaly.description || ''}`,
            `这条结论来自人工纠正 #${ctx.correctionId} 后的重新排查（不是首次诊断）。`,
            `重查得出的趋向：${ctx.anomaly.disposition}（可信度 ${ctx.anomaly.disposition_confidence || '未给出'}）`,
        ];
        if (ctx.summary) prompt.push(`重查结论：${String(ctx.summary).slice(0, 800)}`);
        if (ctx.anomaly.disposition_argument) {
            let arg = null;
            try {
                arg = typeof ctx.anomaly.disposition_argument === 'string'
                    ? JSON.parse(ctx.anomaly.disposition_argument)
                    : ctx.anomaly.disposition_argument;
            } catch (_) { arg = null; }
            if (arg && typeof arg === 'object' && String(arg.claim || '').trim()) {
                prompt.push(`论证结论：${String(arg.claim).trim()}`);
            }
        }
        if (ctx.evidence.length) {
            prompt.push('重查证据：');
            ctx.evidence.forEach(e => prompt.push(`  - ${String(e).slice(0, 300)}`));
        }
        // 环境：重查结论拿到之后，人可能还想在新窗口继续问。
        // 没有原会话时 AI 只能看到这一段，机器/版本信息必须在这里。
        const envLines = await review.describeResultEnv(pool, ctx.resultId);
        if (envLines.length) {
            prompt.push('环境：');
            prompt.push(...envLines.map(l => `  - ${l}`));
        }
        prompt.push('请核对这份重查证据，确认趋向是否成立：通过则按趋向出 issue / 经验，'
            + '驳回则让执行机再查一轮。');
        await pool.query(
            'UPDATE ops_anomaly_review SET prompt_used = ? WHERE id = ?',
            [prompt.join('\n'), created.review.id]);
        // 闭环状态跟着变：从"已处理没证据"变成"待裁决"，页面上出现通过/驳回。
        await require('./review_batch').syncLifecycle(pool, ctx.anomalyId);
        return created.review;
    } catch (e) {
        log.error(`[Correction] 建重查审核行失败 anomaly=${ctx.anomalyId}: ${e && e.message}`);
        return null;
    }
}

/**
 * 把一条**已下达但没有批次号**的纠正拉回待下达，好让它随下一批重发。
 *
 * 为什么需要：早先纠正走"点了就单条投"，投出去的消息里没有批次号，
 * 执行机回执时无批次可指，就去猜地址（拼出 /api/testclaw/actions/result，
 * 404 白干）。修好提示词只对**之后**的批次有效，已经躺在会话里那几条
 * 不会自己变好——只能重新发一遍，而重新发的前提是它得能进批。
 *
 * 只动 `batch_id IS NULL` 的 dispatched：已挂批的重新入批会和本批抢同一件事。
 */
async function requeue(pool, correctionId, by) {
    const [rows] = await pool.query(
        'SELECT id, status, batch_id, anomaly_id FROM ops_anomaly_correction WHERE id = ?',
        [correctionId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', httpStatus: 404, message: '纠正记录不存在' };
    }
    const c = rows[0];
    if (c.status === 'pending') {
        return { ok: true, id: Number(correctionId), changed: false,
                 message: '这条本来就在待下达' };
    }
    if (c.status !== 'dispatched') {
        return { ok: false, code: 'BAD_STATUS', httpStatus: 409,
                 message: `状态是 ${c.status}，只有已下达的能拉回待下达` };
    }
    if (c.batch_id) {
        return { ok: false, code: 'IN_BATCH', httpStatus: 409,
                 message: '这条已挂在批次上，用批次重投（POST /batches/:id/redispatch）' };
    }
    await pool.query(
        `UPDATE ops_anomaly_correction
            SET status = 'pending', processing_state = 'pending',
                delivery_status = 'failed',
                delivery_error = CONCAT('重新入批重发（原单条下发无批次号，回执无地址）; was=', IFNULL(delivery_error,''))
          WHERE id = ?`, [correctionId]);
    log.info(`[Correction] 拉回待下达 correction=${correctionId} anomaly=${c.anomaly_id} by=${by || '-'}`);
    return { ok: true, id: Number(correctionId), changed: true,
             message: '已拉回待下达，随下一批重发' };
}

/**
 * 人撤回一条纠正（判错了要收回，或在会话里说清楚了不需要了）。
 *
 * pending（还没下发）和 dispatched（已随批次投出去）都能撤：前者从这一批里
 * 摘掉，后者要让批次进度重算——不然那条永远停在 processing，批次收不了尾。
 * resolved/dismissed 是结了案的，不能再撤（回收一条已经生效的结论会让人
 * 以为判定回滚了，实际异常上的判定还在）。
 */
async function dismiss(pool, correctionId, by) {
    const [rows] = await pool.query(
        'SELECT id, anomaly_id, status, batch_id FROM ops_anomaly_correction WHERE id = ?',
        [correctionId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', httpStatus: 404, message: '纠正记录不存在' };
    }
    const cur = rows[0];
    if (cur.status === 'resolved' || cur.status === 'dismissed') {
        return { ok: false, code: 'ALREADY_CLOSED', httpStatus: 409,
                 message: `这条已经是 ${cur.status}` };
    }
    await pool.query(
        `UPDATE ops_anomaly_correction
            SET status = 'dismissed', processing_state = 'not_required', resolved_at = NOW()
          WHERE id = ?`, [correctionId]);
    if (cur.batch_id) {
        // 撤回后批次少了一条待回执的条目，进度得跟着变；batch_id 保留
        // （留痕：这条曾经在本批里，"为什么总数少了一个"能查到）。
        // 重算后必须再同步闭环状态：纠正撤掉后这条异常可能从 reviewing 变回
        // idle/needs_decision，不刷新就会挂在旧状态上一直"待处理"。
        const rb = require('./review_batch');
        await rb.recomputeBatch(pool, cur.batch_id);
        await rb.syncLifecycle(pool, cur.anomaly_id);
    } else {
        await require('./review_batch').syncLifecycle(pool, cur.anomaly_id);
    }
    log.info(`[Correction] 撤回 correction=${correctionId} by=${by || '-'}`);
    return { ok: true, id: Number(correctionId) };
}

module.exports = {
    STATUS, CORRECTABLE_VERDICTS, REVIEW_VERDICT, VERDICT_LABELS, verdictLabel,
    create, listByResult, listPending, buildPrompt, dispatch, receiveReceipt,
    dismiss, requeue,
};
