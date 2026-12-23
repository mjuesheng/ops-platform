/**
 * 问题项（item）与动作（action）的读写。
 *
 * 设计依据 docs/design/anomaly-state-machine-v2.md
 *
 * 纪律：**阶段一律由 item_action.deriveStage 推导**，本模块只负责
 * 「读动作 → 算 → 写回」这一条路径，不提供任何"直接取阶段"或
 * "手写阶段"的接口。
 */

'use strict';

const log = require('../utils/logger').createLogger('anomaly_item');
const ia = require('./item_action');

const { STAGE, STATE } = ia;

/**
 * 建或取一条问题项。幂等：同一 (result_id, anomaly_id) 只有一条。
 *
 * 入库时调用。`diagnose_state` 由调用方给（report_ingest 能判断是否诊断过）；
 * stage 由 deriveStage 在零动作情形下推导。
 */
async function ensureItem(db, { resultId, anomalyId, verdict, diagnoseState, diagnoseSummary, clusterIp }) {
    const entryGroup = ia.entryGroupOf(verdict);
    const processState = ia.processStateOf(verdict);
    const diag = diagnoseState || ia.DIAGNOSE_STATE.NONE;
    const stage = ia.deriveStage({ actions: [], diagnoseState: diag, processState });

    const [exist] = await db.query(
        'SELECT id FROM ops_anomaly_item WHERE result_id = ? AND anomaly_id = ?',
        [resultId, anomalyId]);
    if (exist.length) {
        // 报告重推：入口分组与诊断态可能变（verdict 改了），跟着更新
        await db.query(
            `UPDATE ops_anomaly_item
                SET entry_group = ?, process_state = ?, diagnose_state = ?,
                    diagnose_summary_json = COALESCE(?, diagnose_summary_json),
                    cluster_ip = COALESCE(?, cluster_ip)
              WHERE id = ?`,
            [entryGroup, processState, diag,
             diagnoseSummary ? JSON.stringify(diagnoseSummary) : null,
             clusterIp || null, exist[0].id]);
        await refreshStage(db, exist[0].id);
        return { id: exist[0].id, created: false };
    }

    const [ins] = await db.query(
        `INSERT INTO ops_anomaly_item
           (result_id, anomaly_id, entry_group, process_state, stage, diagnose_state,
            diagnose_summary_json, cluster_ip)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [resultId, anomalyId, entryGroup, processState, stage, diag,
         diagnoseSummary ? JSON.stringify(diagnoseSummary) : null, clusterIp || null]);
    return { id: ins.insertId, created: true };
}

/** 取一条 item（列表/详情用） */
async function findItem(db, resultId, anomalyId) {
    const [rows] = await db.query(
        `SELECT id, result_id, anomaly_id, entry_group, process_state, stage, diagnose_state,
                diagnose_summary_json, cluster_ip
           FROM ops_anomaly_item WHERE result_id = ? AND anomaly_id = ?`,
        [resultId, anomalyId]);
    return rows[0] || null;
}

const STAGE_ORDER = [
    'reject_fixing', 'ai_processing', 'queued', 'approve_pending',
    'review_pending_undiagnosed', 'review_pending_diagnosed', 'supplement', 'closed',
];
const STAGE_RANK = new Map(STAGE_ORDER.map((s, i) => [s, i]));

/** 一次检查的全部 item，按阶段排序（待办的排前面更实用） */
async function listItems(db, resultId) {
    // 不在 SQL 里 ORDER BY：diagnose_summary_json 单条可达数百 KB，带进 filesort
    // 会超过 sort_buffer_size 报 1038「Out of sort memory」，改为应用层排序。
    const [rows] = await db.query(
        // 只返回仍有效的异常的问题项：追加报告后旧异常 is_current=0，
        // 它们的问题项/动作不该再出现在详情和计数里。
        `SELECT i.id, i.result_id, i.anomaly_id, i.entry_group, i.process_state, i.stage,
                i.diagnose_state, i.diagnose_summary_json, i.cluster_ip, a.verdict
           FROM ops_anomaly_item i
           JOIN testclaw_anomalies a ON a.id = i.anomaly_id AND a.is_current = 1
          WHERE i.result_id = ?`,
        [resultId]);
    rows.sort((x, y) => {
        const rx = STAGE_RANK.has(x.stage) ? STAGE_RANK.get(x.stage) : STAGE_ORDER.length;
        const ry = STAGE_RANK.has(y.stage) ? STAGE_RANK.get(y.stage) : STAGE_ORDER.length;
        return rx - ry
            || (Number(x.anomaly_id) - Number(y.anomaly_id))
            || (Number(x.id) - Number(y.id));
    });
    return rows;
}

/**
 * 一次取多个检查结果的全部 item，按 anomaly_id 索引。
 *
 * 列表页要同时算几十个 result 的审核状态，逐个 result 调 listItems 就是
 * N+1；这里一条 IN 拿完。返回 Map<anomaly_id, item>，与 listItemsByAnomaly 同形，
 * 调用方不用区分两种来源。
 */
async function listItemsByResultIds(db, resultIds) {
    const m = new Map();
    if (!resultIds || !resultIds.length) return m;
    const [rows] = await db.query(
        `SELECT i.id, i.result_id, i.anomaly_id, i.entry_group, i.process_state, i.stage,
                i.diagnose_state, i.diagnose_summary_json, i.cluster_ip
           FROM ops_anomaly_item i
           JOIN testclaw_anomalies a ON a.id = i.anomaly_id AND a.is_current = 1
          WHERE i.result_id IN (?)
          ORDER BY i.result_id, i.anomaly_id`,
        [resultIds]);
    rows.forEach(r => m.set(r.anomaly_id, r));
    return m;
}

/**
 * 取一组 item，按 anomaly_id 索引。
 *
 * 详情接口拿到 anomalies 后一次捞完，避免 N+1；返回 Map 而不是数组，
 * 因为调用方一定是"按异常找它的问题项"。
 */
async function listItemsByAnomaly(db, resultId) {
    const rows = await listItems(db, resultId);
    const m = new Map();
    rows.forEach(r => m.set(r.anomaly_id, r));
    return m;
}

/**
 * 取一条异常在当前结果下的 item id。动作读写都要它。
 *
 * 找不到返回 null——这在上线过渡期是正常情形（旧数据没有 item 行），
 * 调用方据此走"没建问题项"的降级分支，不应当成错误抛出。
 */
async function findItemIdByAnomaly(db, resultId, anomalyId) {
    const [rows] = await db.query(
        'SELECT id FROM ops_anomaly_item WHERE result_id = ? AND anomaly_id = ?',
        [resultId, anomalyId]);
    return rows.length ? rows[0].id : null;
}

/** 取一组 item 的全部动作，按 item 分组 */
async function listActions(db, itemIds) {
    if (!itemIds || !itemIds.length) return {};
    // 次序按"什么时候发生的"排，不按 seq：seq 只在同一组动作里区分先后，
    // 跨轮次（重新诊断、打回重查）恒为 0，排不出新旧。deriveStage 判闭环
    // 要看最后一条动作，次序错了就会拿上一轮的历史当"最后一条"。
    const [rows] = await db.query(
        `SELECT id, item_id, action, dispatchable, seq, group_id, state, batch_id,
                receipt_id, note, target_disposition, target_verdict, artifact_id,
                error_text, result_json, draft_stale_reason, created_at, finished_at
           FROM ops_anomaly_action WHERE item_id IN (?) ORDER BY item_id, created_at, id`,
        [itemIds]);
    const out = {};
    for (const r of rows) {
        (out[r.item_id] = out[r.item_id] || []).push(r);
    }
    return out;
}

/**
 * 由动作重算并写回阶段。**所有改动动作状态的地方都必须调它**。
 *
 * 返回新阶段，调用方可直接用于响应。
 */
async function refreshStage(db, itemId) {
    const [items] = await db.query(
        'SELECT id, diagnose_state, process_state FROM ops_anomaly_item WHERE id = ?', [itemId]);
    if (!items.length) return null;
    // 必须带 ORDER BY：deriveStage 要按"发生在最后的那个动作"判闭环，
    // 没有次序就只能拿到驱动返回的任意顺序，判定会随索引变化而漂。
    const [actions] = await db.query(
        `SELECT id, action, state, dispatchable FROM ops_anomaly_action
          WHERE item_id = ? ORDER BY created_at, id`, [itemId]);
    const stage = ia.deriveStage({
        actions,
        diagnoseState: items[0].diagnose_state,
        processState: items[0].process_state,
    });
    await db.query('UPDATE ops_anomaly_item SET stage = ? WHERE id = ?', [stage, itemId]);
    return stage;
}

/**
 * 人选定动作 → 落库（state=queued）。
 *
 * 顺序在这里定：`PlanActions` 把无序集合排成可执行的先后，写入 seq。
 * `close_ignore` 直接落终态，不经过队列——它不过执行机。
 */
async function planItemActions(db, { itemId, actions, note, targetDisposition,
                                     targetVerdict, reviewBeforeSubmit, groupId }) {
    // 目标值必须一起校验：只校验动作、把 target_disposition 单独存，
    // 等于放行"选了改定性却没说要改成什么"和"给了目标值却没这个动作"。
    const plan = ia.planActions(actions, null,
        { target_disposition: targetDisposition, target_verdict: targetVerdict });
    if (!plan.ok) return plan;

    // 动作行冗余一份 uuid：回执和执行机都靠它认领这条异常。
    // 自增主键只在 build→dispatch 这一个批次里稳定，clean rebuild 之后就变了。
    // 异常本身没有 uuid 时（老报告）用 item 的 (anomaly_id, result_id) 派生，
    // 保证「同一异常每次取到同一个值」。
    const [own] = await db.query(
        `SELECT an.source_uuid, an.id AS anomaly_id, i.result_id
           FROM ops_anomaly_item i
           JOIN testclaw_anomalies an ON an.id = i.anomaly_id
          WHERE i.id = ?`, [itemId]);
    const anomalyUuid = (own.length && own[0].source_uuid)
        || (own.length ? ia.deriveUuid(own[0].result_id, own[0].anomaly_id) : null);

    const gid = groupId || `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const created = [];
    for (let i = 0; i < plan.ordered.length; i++) {
        const action = plan.ordered[i];
        const dispatchable = ia.isDispatchable(action);
        const state = dispatchable ? STATE.QUEUED : STATE.IGNORED;
        const [ins] = await db.query(
            `INSERT INTO ops_anomaly_action
               (item_id, source_uuid, action, dispatchable, seq, group_id, state, note,
                target_disposition, target_verdict, review_before_submit, finished_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [itemId, anomalyUuid, action, dispatchable ? 1 : 0, i, gid, state,
             note || null, targetDisposition || null, targetVerdict || null,
             reviewBeforeSubmit ? 1 : 0,
             dispatchable ? null : new Date()]);
        created.push({ id: ins.insertId, action, state, seq: i, group_id: gid });
    }

    // 「直接关闭」不走执行机，插入就是终态（上面已写 ignored）。但 stage 由
    // deriveStage 算：所有 live 动作到终态 → closed。而对外闭环还要
    // `lifecycle_state='done'`——这两处必须一起写，否则会出现
    // "页面显示已闭环、点重新打开却说这条没有闭环"（真实案例：异常 263）。
    // 之前只有 review_batch 的 no_output 分支调了 lifecycle.close，这条路径漏了。
    const closeAction = plan.ordered.includes(ia.ACTION.CLOSE_IGNORE);
    if (closeAction) {
        const [rows] = await db.query(
            'SELECT anomaly_id, result_id FROM ops_anomaly_item WHERE id = ?', [itemId]);
        if (rows.length) {
            await require('./lifecycle').close(db, rows[0].anomaly_id, {
                reason: 'invalid',
                note: note || null,
            });
        }
    }

    const stage = await refreshStage(db, itemId);
    return { ok: true, groupId: gid, actions: created, stage };
}

/**
 * 回执落下某一条动作的结果。
 *
 * 只更新这一条，然后重算阶段——组内其它动作没回来的话，阶段自然还是
 * ai_processing（deriveStage 保证）。
 */
async function settleAction(db, actionId, { state, receiptId, artifactId, errorText, result }) {
    const [rows] = await db.query(
        'SELECT id, item_id, action FROM ops_anomaly_action WHERE id = ?', [actionId]);
    if (!rows.length) {
        return { ok: false, code: 'ACTION_NOT_FOUND', httpStatus: 404, message: `动作 ${actionId} 不存在` };
    }
    const row = rows[0];
    // 幂等：同一个 receipt_id 重复投递不重复记账
    if (receiptId) {
        const [dup] = await db.query(
            'SELECT id FROM ops_anomaly_action WHERE receipt_id = ? AND id <> ?',
            [receiptId, actionId]);
        if (dup.length) {
            return { ok: true, duplicate: true, actionId, stage: await refreshStage(db, row.item_id) };
        }
    }
    // result 存整份回执正文（summary / diverged_reason / 新定性 / 证据）。
    //
    // error_text 只够一行的错误摘要；执行机报"结论与要求不符"时人要在页面上
    // 看到 AI 到底查到了什么，才谈得上给下一步指示。result 为 null 时不覆盖
    // 已有内容（重投一条无正文的回执不该把上次的结论擦掉）。
    await db.query(
        `UPDATE ops_anomaly_action
            SET state = ?, receipt_id = COALESCE(?, receipt_id),
                artifact_id = COALESCE(?, artifact_id), error_text = ?,
                result_json = COALESCE(?, result_json),
                finished_at = CASE WHEN ? IN ('issue_valid','issue_invalid','exp_submitted',
                                              'ignored','failed','diverged','issue_draft_ready',
                                              'exp_draft_ready','diagnosed','disposition_changed')
                                   THEN NOW() ELSE finished_at END
          WHERE id = ?`,
        [state, receiptId || null, artifactId || null, errorText || null,
         result == null ? null : JSON.stringify(result), state, actionId]);
    const stage = await refreshStage(db, row.item_id);
    return { ok: true, actionId, itemId: row.item_id, stage };
}

/** 批被取消：把批内还没下发的动作作废，阶段回到选动作前 */
async function cancelQueuedActionsOfBatch(db, batchId) {
    const [rows] = await db.query(
        'SELECT DISTINCT item_id FROM ops_anomaly_action WHERE batch_id = ?', [batchId]);
    await db.query(
        `UPDATE ops_anomaly_action SET state = ?, finished_at = NOW()
          WHERE batch_id = ? AND state = ?`,
        [STATE.CANCELLED, batchId, STATE.QUEUED]);
    for (const r of rows) await refreshStage(db, r.item_id);
    return rows.map(r => r.item_id);
}

/**
 * 撤回一组刚下达但还没被执行的动作，让人能重新选。
 *
 * 为什么需要：`decide()` 只收 `pending` 的审核行，而点动作那一刻审核行就落了
 * `approved`/`rejected`；入队又只改 `batch_id`/`processing_state`，不改 `status`。
 * 于是"点错了/反悔了"没有任何入口，只能等执行机回执——如果执行机已经建了
 * GitLab issue，那是个不可逆的既成事实。
 *
 * 边界（只做安全的那一半）：
 *   - **只收回 `queued`**。动作一旦 `running`，执行机大概率已经在跑了，
 *     平台这边抹掉它只会造成"平台说撤了、issue 还是被建出来"。
 *     那种情况需要的是通知执行机中止，不是静默撤回。
 *   - 动作挂在批上时，**批必须还没投递**（`delivery_status <> 'delivered'`）。
 *     批已经投递但动作还是 `queued`，说明执行机刚拿到任务、可能已经开始，
 *     此时撤回同样有竞态。
 *   - 只改动作和审核行，不碰 artifact：草稿还在，人重选时还能用。
 *
 * @returns {{ok:boolean, code?:string, httpStatus?:number, message?:string,
 *            cancelled?:Array<{id:number, action:string}>, stage?:string}}
 */
async function rescindActions(db, { itemId, groupId, by, reason }) {
    if (!itemId) {
        return { ok: false, code: 'BAD_ARGS', httpStatus: 400, message: '缺少 itemId' };
    }
    // 给了 groupId 就只处理那一组；不给则这条上所有待执行的都收
    const where = groupId
        ? 'item_id = ? AND group_id = ? AND state IN (?, ?)'
        : 'item_id = ? AND state IN (?, ?)';
    const params = groupId
        ? [itemId, groupId, STATE.QUEUED, STATE.RUNNING]
        : [itemId, STATE.QUEUED, STATE.RUNNING];
    const [rows] = await db.query(
        `SELECT id, action, state, batch_id FROM ops_anomaly_action
          WHERE ${where}
          ORDER BY id`, params);
    if (!rows.length) {
        return { ok: false, code: 'NOTHING_TO_RESCIND', httpStatus: 409,
            message: '这条没有待执行的动作可撤回（可能已经回执或从未下达）' };
    }
    const running = rows.filter(r => r.state === STATE.RUNNING);
    if (running.length) {
        return { ok: false, code: 'ALREADY_RUNNING', httpStatus: 409,
            message: `动作 ${running.map(r => r.action).join('、')} 已下发给执行机，`
                + '不能再撤回；如确需中止请联系执行机侧停掉，或等它回执后再处理' };
    }

    // 挂在批上的，批必须还没投递出去
    const batchIds = [...new Set(rows.map(r => r.batch_id).filter(Boolean))];
    if (batchIds.length) {
        const [bs] = await db.query(
            'SELECT id, status, delivery_status FROM ops_review_batch WHERE id IN (?)', [batchIds]);
        const delivered = bs.filter(b => b.delivery_status === 'delivered'
            || !['pending'].includes(b.status));
        if (delivered.length) {
            return { ok: false, code: 'BATCH_DELIVERED', httpStatus: 409,
                message: `动作已在批次 ${delivered.map(b => b.id).join('、')} 里投递给执行机，`
                    + '不能再撤回' };
        }
    }

    const ids = rows.map(r => r.id);
    await db.query(
        `UPDATE ops_anomaly_action
            SET state = ?, finished_at = NOW(),
                error_text = ?
          WHERE id IN (?) AND state = ?`,
        [STATE.CANCELLED, String(reason || '人工撤回').slice(0, 500), ids, STATE.QUEUED]);

    // 审核行退回 pending，人才能重新 decide
    await db.query(
        `UPDATE ops_anomaly_review
            SET status = 'pending', decided_by = NULL, decided_at = NULL,
                decision_note = NULL, next_action = NULL, next_action_note = NULL,
                target_disposition = NULL, target_verdict = NULL,
                processing_state = 'pending', processed_at = NULL
          WHERE result_id = (SELECT result_id FROM ops_anomaly_item WHERE id = ?)
            AND anomaly_id = (SELECT anomaly_id FROM ops_anomaly_item WHERE id = ?)
            AND status IN ('approved', 'rejected')`,
        [itemId, itemId]);

    const stage = await refreshStage(db, itemId);
    return {
        ok: true,
        cancelled: rows.map(r => ({ id: r.id, action: r.action })),
        by: by || null,
        stage,
    };
}

/** 下发：批内动作 queued → running */
async function markBatchRunning(db, batchId) {
    const [rows] = await db.query(
        'SELECT DISTINCT item_id FROM ops_anomaly_action WHERE batch_id = ?', [batchId]);
    await db.query(
        'UPDATE ops_anomaly_action SET state = ? WHERE batch_id = ? AND state = ?',
        [STATE.RUNNING, batchId, STATE.QUEUED]);
    for (const r of rows) await refreshStage(db, r.item_id);
    return rows.map(r => r.item_id);
}

/**
 * 把已选动作挂到某个批次上（组批时调）。
 *
 * 返回被挂上的动作；已被别的批占着的报 `ALREADY_IN_BATCH`——
 * 同一 item 不允许同时有两组在队动作，否则回执会互相覆盖。
 */
async function bindActionsToBatch(db, { itemId, groupId, batchId }) {
    const [busy] = await db.query(
        `SELECT id, action FROM ops_anomaly_action
          WHERE item_id = ? AND state IN (?, ?) AND batch_id IS NOT NULL AND batch_id <> ?`,
        [itemId, STATE.QUEUED, STATE.RUNNING, batchId]);
    if (busy.length) {
        return { ok: false, code: 'ALREADY_IN_BATCH', httpStatus: 409,
            message: `这条的问题项上还有动作挂在批次 ${busy[0].batch_id} 里` };
    }
    const [rows] = await db.query(
        `SELECT id, seq FROM ops_anomaly_action
          WHERE item_id = ? AND group_id = ? AND state = ? AND batch_id IS NULL`,
        [itemId, groupId, STATE.QUEUED]);
    if (!rows.length) {
        return { ok: false, code: 'NO_PENDING_ACTION', httpStatus: 400,
            message: '这一组动作已经没有待下发的条目（可能已入过别的批）' };
    }
    await db.query(
        'UPDATE ops_anomaly_action SET batch_id = ? WHERE id IN (?)',
        [batchId, rows.map(r => r.id)]);
    return { ok: true, actionIds: rows.map(r => r.id) };
}

/** JSON 列取出来是字符串；坏数据不该让整个详情接口 500，解析失败当没有 */
function parseMaybeJson(v) {
    if (v == null) return null;
    if (typeof v === 'object') return v;
    try { return JSON.parse(v); } catch (e) { return null; }
}

/** 详情用的完整视图：item + 动作 + 阶段人话 */
async function itemView(db, item) {
    if (!item) return null;
    const acts = (await listActions(db, [item.id]))[item.id] || [];
    let summary = null;
    if (item.diagnose_summary_json) {
        try { summary = JSON.parse(item.diagnose_summary_json); } catch (e) { summary = null; }
    }
    // 阶段从动作现推，不信库里的 stage 列：详情页读到的值可能比列新
    // （回执刚落下、refreshStage 还没轮到），也可能比列旧（列被手改过）。
    // 唯一来源是 deriveStage，这里就直接调它。
    const stage = ia.deriveStage({
        actions: acts,
        diagnoseState: item.diagnose_state,
        processState: item.process_state,
    });
    return {
        id: item.id,
        anomaly_id: item.anomaly_id,
        entry_group: item.entry_group,
        // 两个维度独立下发，页面自己组合显示（「待处理 · 诊断有结论」）。
        // 不下发拼好的字符串：组合数会随维度增加爆炸。
        process_state: item.process_state || ia.PROCESS_STATE.PENDING,
        process_state_text: ia.PROCESS_STATE_TEXT[item.process_state] || ia.PROCESS_STATE_TEXT.pending,
        stage,
        stage_text: ia.STAGE_TEXT[stage] || stage,
        diagnose_state: item.diagnose_state,
        diagnose_state_text: ia.DIAGNOSE_STATE_TEXT[item.diagnose_state]
            || ia.DIAGNOSE_STATE_TEXT.none,
        diagnose_summary: summary,
        cluster_ip: item.cluster_ip || null,
        actions: acts.map(a => ({
            id: a.id,
            action: a.action,
            state: a.state,
            seq: a.seq,
            group_id: a.group_id,
            batch_id: a.batch_id,
            note: a.note,
            target_disposition: a.target_disposition,
            artifact_id: a.artifact_id,
            error_text: a.error_text,
            // 执行机这一轮交回的结论：失败原因、与要求不一致在哪、查到的证据。
            // 人给「下一步指示」时就靠它，不能只留一行 error_text。
            result: parseMaybeJson(a.result_json),
            // 提交时发现"提交的不是当前草稿"（下发后草稿又被改过）。
            // 东西确实提交了，所以不改判定，只把事实交给页面提示。
            draft_stale_reason: a.draft_stale_reason || null,
            finished_at: a.finished_at || null,
        })),
    };
}

/**
 * 按 verdict 判断"是否被 ops-unmatched-diagnose 处理过"。
 *
 * `verdict` 是诊断层的判定（诊断会写它），`disposition` 是诊断给的趋向。
 * 有 `disposition` 就说明诊断跑过——这是入库时定 `diagnose_state` 的依据：
 *   - 没 disposition → none（可能是经验匹配挑不出结论）
 *   - 有 disposition 且 undetermined → undetermined
 *   - 有确定的 disposition → settled
 */
function diagnoseStateOf(anomaly) {
    const disp = anomaly && anomaly.disposition;
    if (!disp) return 'none';
    return disp === 'undetermined' ? 'undetermined' : 'settled';
}

/**
 * 产物被人处理完了 → 把「产生它的那条动作」推到对应终态。
 *
 * 为什么必须回写动作：阶段唯一的来源是 `deriveStage(actions)`，
 * 而「issue 已提交」「经验已发布」这些事实发生在**产物侧**。
 * 只改产物不改动作，`deriveStage` 看到的仍是 `issue_draft_ready`，
 * 页面就停在「通过待闭环」——看上去提交了，实际上系统认为还没提交。
 *
 * 幂等：同一条动作重复调用只改一次（已经终态就不动）。
 *
 * @param {string} outcome 'submitted' | 'published' | 'discarded'
 */
async function settleActionOfArtifact(pool, artifactId, outcome) {
    const [rows] = await pool.query(
        'SELECT id, action_id, anomaly_id FROM ops_anomaly_artifact WHERE id = ?', [artifactId]);
    if (!rows.length) return { ok: false, code: 'NOT_FOUND' };
    const art = rows[0];
    if (!art.action_id) {
        // 老路径的产物（执行机直接回执建的，没有 action_id）没有对应动作：
        // 不报错，产物侧照常闭环，只是这条异常没有动作阶段可更新。
        return { ok: true, skipped: 'NO_ACTION' };
    }
    const [acts] = await pool.query(
        'SELECT id, item_id, action, state FROM ops_anomaly_action WHERE id = ?', [art.action_id]);
    if (!acts.length) return { ok: true, skipped: 'ACTION_GONE' };
    const a = acts[0];

    const target = outcome === 'submitted' ? STATE.ISSUE_VALID
        : outcome === 'published' ? STATE.EXP_SUBMITTED
            : STATE.IGNORED;
    // 已经是终态就不动：重复点击「提交」不该把状态反复写一遍
    if (ia.FINAL_STATES.includes(a.state)) {
        return { ok: true, skipped: 'ALREADY_FINAL', state: a.state };
    }

    await pool.query(
        `UPDATE ops_anomaly_action
            SET state = ?, artifact_id = ?, finished_at = NOW()
          WHERE id = ?`, [target, artifactId, a.id]);
    const stage = await refreshStage(pool, a.item_id);
    return { ok: true, actionId: a.id, itemId: a.item_id, state: target, stage };
}

/**
 * 哪些阶段可以「批量直接关闭」。
 *
 * 只放真的还在等人处理的阶段。以下三类明确排除：
 *   - `closed`：已经闭环，重复关闭是噪音；
 *   - `no_review`：本来就不需要处理，没有"关掉待办"这回事；
 *   - `queued` / `ai_processing`：执行机那边已经有活了。人在平台上关掉，
 *     执行机照样会跑完并回执，回执落到已闭环的动作上会让状态说不清。
 */
const BULK_CLOSEABLE_STAGES = [
    STAGE.REVIEW_PENDING_UNDIAGNOSED,
    STAGE.REVIEW_PENDING_DIAGNOSED,
    STAGE.SUPPLEMENT,
    STAGE.APPROVE_PENDING,
    STAGE.REJECT_FIXING,
];

/**
 * 批量直接关闭一批待处理问题（人明确要求：表格勾选后直接关掉）。
 *
 * 走的仍是单个「直接关闭」的既有路径：往 item 上落一条 `close_ignore` 动作
 * （终态 ignored，不过执行机），并同步 `lifecycle.close(reason='invalid')`。
 * 不另写一套 UPDATE，否则两条状态机（deriveStage / lifecycle）又会分叉。
 *
 * 每条独立判定，**不做"部分失败就整体回滚"**：人勾了 10 条，其中 1 条已在
 * 执行机上跑，另外 9 条没有理由跟着失败。返回逐条结果由页面提示。
 *
 * @param {object} db
 * @param {object} opts
 * @param {string} opts.resultId
 * @param {number[]} opts.anomalyIds
 * @param {string} [opts.note] 关闭原因，写进动作与闭环记录
 * @param {string} [opts.by]   操作人（记到 created_by）
 */
async function closeMany(db, { resultId, anomalyIds, note, by }) {
    const ids = [...new Set((Array.isArray(anomalyIds) ? anomalyIds : [])
        .map(Number).filter(n => Number.isInteger(n) && n > 0))];
    if (!ids.length) {
        return { ok: false, code: 'NO_ANOMALIES', httpStatus: 400, message: '没有选中要关闭的问题' };
    }
    const MAX = 200;
    if (ids.length > MAX) {
        return { ok: false, code: 'TOO_MANY', httpStatus: 400,
            message: `一次最多关闭 ${MAX} 条，当前选了 ${ids.length} 条` };
    }

    const items = await listItems(db, resultId);
    const byAnomaly = new Map(items.map(it => [Number(it.anomaly_id), it]));
    const closed = [];
    const failed = [];
    const reason = String(note || '人工批量关闭').slice(0, 200);

    for (const anomalyId of ids) {
        const it = byAnomaly.get(anomalyId);
        if (!it) {
            failed.push({ anomaly_id: anomalyId, code: 'NOT_FOUND',
                message: '这次检查里没有这条问题（或已被新报告覆盖）' });
            continue;
        }
        const acts = (await listActions(db, [it.id]))[it.id] || [];
        const stage = ia.deriveStage({
            actions: acts,
            diagnoseState: it.diagnose_state,
            processState: it.process_state,
        });
        if (stage === STAGE.CLOSED) {
            failed.push({ anomaly_id: anomalyId, code: 'ALREADY_CLOSED', message: '已闭环，无需再关闭' });
            continue;
        }
        // 「待人工处理」落在 no_review，但它是需要人收口的待办：
        // 允许像直接关闭一样置为 closed，处理后从待跟进里消失。
        const manualDone = stage === STAGE.NO_REVIEW && it.verdict === 'manual_processing';
        if (!BULK_CLOSEABLE_STAGES.includes(stage) && !manualDone) {
            failed.push({ anomaly_id: anomalyId, code: 'IN_FLIGHT',
                message: `当前阶段（${ia.STAGE_TEXT[stage] || stage}）不能直接关闭`
                    + (stage === STAGE.QUEUED || stage === STAGE.AI_PROCESSING
                        ? '，等这轮执行机处理完再说' : '') });
            continue;
        }

        const r = await planItemActions(db, {
            itemId: it.id,
            actions: [ia.ACTION.CLOSE_IGNORE],
            note: reason,
        });
        if (!r.ok) {
            failed.push({ anomaly_id: anomalyId, code: r.code || 'WRITE_FAILED',
                message: r.message || '关闭失败' });
            continue;
        }

        // 待裁决的审核行已经没有意义了：人直接判了"不是问题"。
        // 留着 pending 会让旧的逐条审核面板继续把它列出来。
        await db.query(
            `UPDATE ops_anomaly_review
                SET status = 'superseded', processing_state = 'not_required'
              WHERE result_id = ? AND anomaly_id = ? AND status = 'pending'`,
            [resultId, anomalyId]);

        if (by) {
            try {
                await db.query(
                    'UPDATE ops_anomaly_action SET created_by = ? WHERE group_id = ? AND item_id = ?',
                    [by, r.groupId, it.id]);
            } catch (e) {
                // created_by 列可能还没迁移；记不上操作人不该让关闭失败
            }
        }
        closed.push({ anomaly_id: anomalyId, item_id: it.id, stage: r.stage });
    }

    return { ok: true, closed, failed };
}

module.exports = {
    ensureItem, findItem, findItemIdByAnomaly, listItems, listItemsByAnomaly,
    listItemsByResultIds, listActions, refreshStage,
    planItemActions, settleAction, cancelQueuedActionsOfBatch, markBatchRunning,
    rescindActions, closeMany, BULK_CLOSEABLE_STAGES,
    bindActionsToBatch, itemView, diagnoseStateOf, settleActionOfArtifact,
};
