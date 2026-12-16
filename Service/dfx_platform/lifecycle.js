'use strict';

/**
 * 异常闭环状态 —— 全系统唯一口径。
 *
 * 一条异常散在五个地方：`testclaw_anomalies`（结论本体）、
 * `testclaw_results_new.env_status`（结果粒度）、`ops_anomaly_review`（审核流水）、
 * `ops_anomaly_correction`（纠正流水）、`ops_review_batch`（批次流水）。
 * 想知道"这条到底结束没有"要同时看五个字段，而没有任何一处写下合法组合。
 *
 * 本模块做两件事：
 *   1. `derive()` —— 纯函数，把五处状态压成一个 `lifecycle_state`。页面/列表/告警只读它。
 *   2. `close()` —— 唯一写 `done` 的地方。
 *
 * 设计约束（改动前务必先读）：
 *   - `derive` 必须是纯函数，不查库、不写库，否则没法单测，也没法回答
 *     "为什么这条是这个状态"。
 *   - `done` 只表示"有终局结论"，不表示"没出错"。失败/超时/分歧一律
 *     `needs_decision`。历史上 `env_status` 卡在 `ai_processing` 没人回收、
 *     页面却显示"处理中"就是假完成的教训。
 *   - `done` 必须有证据：`issue_url` 或 `experience_id` 或 `done_reason='invalid'`。
 *     三者都没有却标 done，`isClosed` 会返回 false —— 让不一致暴露出来，
 *     而不是默默当成完成。
 */

/**
 * 对外状态。顺序即"严重程度"，越靠后越需要人处理。
 */
const STATE = ['idle', 'reviewing', 'dispatched', 'needs_decision', 'done'];

/** 允许写进 `done_reason` 的值。语义见下方 `CLOSE_REASON_GUARD`。 */
const DONE_REASON = ['issue_filed', 'experience_published', 'invalid', 'duplicate'];

/**
 * 哪些 `done_reason` 不需要外部证据（URL / experience_id）。
 * `invalid`/`duplicate` 是"断定这不是问题"，结论本身就是证据。
 */
const REASON_WITHOUT_ARTIFACT = ['invalid', 'duplicate'];

const TERMINAL_BATCH = ['completed', 'partial_failed', 'cancelled'];

/** 定性趋向的人话。给闭环理由用，不参与任何判定。 */
const DISPOSITION_TEXT = {
    product_issue: '产品问题',
    non_product_issue: '不是产品问题',
    undetermined: '还不能定性',
};

/**
 * 从五处状态推出唯一的对外状态。纯函数。
 *
 * 优先级（从高到低，先命中先返回）：
 *   1. 已有终局结论                  → done
 *   2. 有批次在跑                    → dispatched
 *   3. 有失败的/发散的、或批次失败    → needs_decision
 *   4. 有待裁决的审核行 / 有产物待处理 → reviewing（审核）或 needs_decision（产物）
 *   5. 其它                          → idle
 *
 * @param {object} input
 * @param {object} input.anomaly        testclaw_anomalies 的一行（需 lifecycle_state/done_reason/issue_url/experience_id/disposition/verdict/is_current）
 * @param {object[]} [input.reviews]    该异常的 ops_anomaly_review 行
 * @param {object[]} [input.corrections]该异常的 ops_anomaly_correction 行
 * @param {object[]} [input.batches]    该异常所在批次的 ops_review_batch 行
 * @param {object[]} [input.artifacts]  该异常的 ops_anomaly_artifact 行（P3 才有，先支持空）
 * @returns {{state: string, reason: string, closed: boolean}}
 *          reason 是给人看的一句话，说明为什么是这个状态。
 */
function derive(input) {
    const a = (input && input.anomaly) || {};
    const reviews = (input && input.reviews) || [];
    const corrections = (input && input.corrections) || [];
    const batches = (input && input.batches) || [];
    const artifacts = (input && input.artifacts) || [];

    // 1. 已闭环：有终局结论
    if (a.lifecycle_state === 'done' && evidenceOfDone(a)) {
        return { state: 'done', reason: doneReasonText(a), closed: true };
    }
    // 标了 done 却没有证据 —— 数据不一致，不能当成 idle 悄悄带过，
    // 也不能当成 done 假装完成。抬成 needs_decision 让人看一眼。
    if (a.lifecycle_state === 'done') {
        return {
            state: 'needs_decision',
            reason: '标记为已闭环但缺少证据（issue_url / experience_id），需要人工确认',
            closed: false,
        };
    }

    // 2. 有批次在跑
    const running = batches.filter(b => b.status === 'processing');
    if (running.length) {
        const b = running[0];
        return {
            state: 'dispatched',
            reason: `批次 #${b.id} 已下发，执行机处理中`
                + `（${b.done_count || 0}/${b.total || 0}）`,
            closed: false,
        };
    }

    // 3. 需要人决定：失败行、发散、批失败、产物待处理
    const failedRows = [
        ...reviews.filter(r => r.processing_state === 'failed'),
        ...corrections.filter(c => c.processing_state === 'failed'),
    ];
    if (failedRows.length) {
        return {
            state: 'needs_decision',
            reason: `${failedRows.length} 条处理失败，需要重新下发`,
            closed: false,
        };
    }
    const diverged = [
        ...reviews.filter(r => r.diverged),
        ...corrections.filter(c => c.diverged),
    ];
    if (diverged.length) {
        return {
            state: 'needs_decision',
            reason: '执行机结论与人的要求不一致，需要重新裁决',
            closed: false,
        };
    }
    const failedBatch = batches.find(b => b.status === 'partial_failed');
    if (failedBatch) {
        return {
            state: 'needs_decision',
            reason: `批次 #${failedBatch.id} 部分失败，需要处理`,
            closed: false,
        };
    }
    // 产物待处理：执行机交回了 issue 草稿 / 经验草稿，等人提交或采纳/丢弃
    const proposed = artifacts.filter(x => x.status === 'proposed');
    if (proposed.length) {
        const kinds = [...new Set(proposed.map(x => artifactKindLabel(x.kind)))];
        return {
            state: 'needs_decision',
            reason: `已取回 ${kinds.join(' / ')} 草稿，等待提交或丢弃`,
            closed: false,
        };
    }

    // 4. 还有待办：审核行没裁决 / 纠正没下发
    const pendingReviews = reviews.filter(r => r.status === 'pending');
    if (pendingReviews.length) {
        return {
            state: 'reviewing',
            reason: `${pendingReviews.length} 条待裁决`,
            closed: false,
        };
    }
    const openCorrections = corrections.filter(
        c => c.status === 'pending' || c.status === 'dispatched');
    if (openCorrections.length) {
        return {
            state: 'reviewing',
            reason: `${openCorrections.length} 条纠正未完成`,
            closed: false,
        };
    }

    // 5. 处理完了但没闭环证据：明确说出来，不要含糊成 reviewing 让人一直等
    const settled = reviews.some(r => r.processing_state === 'done')
        || corrections.some(c => c.status === 'resolved');
    if (settled) {
        // 只说"没闭环证据"人看不出该做什么：他手上其实已经有一个结论了。
        // 把结论本身摆出来，并说明按这个结论该怎么收口，人才知道点哪儿。
        const disp = a.disposition ? DISPOSITION_TEXT[a.disposition] : null;
        const how = a.disposition === 'product_issue'
            ? '按结论应提 issue 才能闭环'
            : a.disposition === 'non_product_issue'
                ? '按结论应判为"不是问题"才能闭环'
                : '结论还不明确，需要再查一轮';
        return {
            state: 'needs_decision',
            reason: (disp ? `已排查完，结论：${disp}；` : '已排查完但结论不明确；')
                + `${how}（现在既没提交 issue、也没发布经验）`,
            closed: false,
        };
    }

    // 6. 什么都没发生
    if (!a.disposition) {
        return { state: 'idle', reason: '机器没给出趋向，等人提纠正或下一轮报告', closed: false };
    }
    return { state: 'reviewing', reason: '已有趋向，等待建审核行', closed: false };
}

/** 闭环是否有证据支撑。三者任一即可，`invalid`/`duplicate` 靠 reason 本身。 */
function evidenceOfDone(a) {
    if (a.issue_url) return true;
    if (a.experience_id) return true;
    return REASON_WITHOUT_ARTIFACT.includes(a.done_reason);
}

/**
 * 是不是真的闭环了。故意要求 `lifecycle_state='done'` **且** 有证据——
 * 只标 done 不给证据的行会被判成未闭环，暴露出来而不是悄悄放过。
 */
function isClosed(a) {
    return !!a && a.lifecycle_state === 'done' && evidenceOfDone(a);
}

function doneReasonText(a) {
    switch (a.done_reason) {
        case 'issue_filed': return `已提交 issue${a.issue_url ? `：${a.issue_url}` : ''}`;
        case 'experience_published':
            return `已沉淀为经验${a.experience_id ? `：${a.experience_id}` : ''}`;
        case 'invalid': return '已判定无效（不是问题）';
        case 'duplicate': return '已判定重复';
        default: return '已闭环';
    }
}

function artifactKindLabel(kind) {
    if (kind === 'issue') return 'issue';
    if (kind === 'experience' || kind === 'experience_draft') return '经验';
    return String(kind || '产物');
}

/**
 * 写 `done` 的唯一入口。
 *
 * 为什么必须集中：`done` 是闭环判定的锚点，散在各处手写 UPDATE 就会
 * 出现"标了 done 但没证据"或"有 issue_url 但状态没跟上"两种不一致。
 *
 * @returns {{ok:boolean, code?:string, message?:string}}
 */
async function close(pool, anomalyId, opts) {
    const o = opts || {};
    const reason = o.reason;
    if (!DONE_REASON.includes(reason)) {
        return { ok: false, code: 'BAD_DONE_REASON',
            message: `闭环原因只能是 ${DONE_REASON.join('/')}` };
    }
    const needsArtifact = !REASON_WITHOUT_ARTIFACT.includes(reason);
    if (needsArtifact && !o.issueUrl && !o.experienceId) {
        return { ok: false, code: 'NO_EVIDENCE',
            message: `闭环原因 ${reason} 必须带 issue_url 或 experience_id，否则就是假完成` };
    }

    const sets = ['lifecycle_state = ?', 'done_reason = ?', 'done_at = NOW()'];
    const params = ['done', reason];
    if (o.issueUrl) { sets.push('issue_url = ?'); params.push(o.issueUrl); }
    if (o.experienceId) { sets.push('experience_id = ?'); params.push(o.experienceId); }
    params.push(anomalyId);
    await pool.query(
        `UPDATE testclaw_anomalies SET ${sets.join(', ')} WHERE id = ?`, params);
    return { ok: true };
}

/**
 * 把 `derive` 的结果落回 `testclaw_anomalies.lifecycle_state`。
 *
 * 只在状态真的变了才发 UPDATE——这个函数会在每次回执、下发、裁决后被调用，
 * 每次都写一遍是纯噪音，也让 binlog 没法看。
 *
 * `done` 不在这里写：闭环必须走 `close()`，带着证据。这里遇到 done 直接跳过，
 * 避免"derive 出一个 done 就悄悄落库"绕过证据校验。
 */
async function sync(pool, anomalyId, input) {
    const d = derive(input);
    if (d.state === 'done') return { state: d.state, changed: false, reason: d.reason };
    const cur = (input && input.anomaly && input.anomaly.lifecycle_state) || null;
    if (cur === d.state) return { state: d.state, changed: false, reason: d.reason };
    await pool.query(
        'UPDATE testclaw_anomalies SET lifecycle_state = ? WHERE id = ?',
        [d.state, anomalyId]);
    return { state: d.state, changed: true, reason: d.reason };
}

// 闭环后被重新打开过：done_reason 换成这个值。
// 为什么不直接把 done_reason 置空——那等于抹掉"这条曾经按什么结论收的口"，
// 事后想查"当初是不是当成重复关掉的"就查不到了。留一个显式的 reopened
// 既表示"现在不闭环"，又保住了上次收口的理由。
const REOPENED_REASON = 'reopened';

/**
 * 把一条已闭环的异常重新打开（人认为结论不该收口）。
 *
 * **必须成对做两件事**，少一件就会立刻被推导覆盖回去：
 *   1. 清 `testclaw_anomalies` 的闭环标记（`lifecycle_state` 回到 reviewing）；
 *   2. 让状态机找不到"全部动作已终态"的证据。
 *
 * 第 2 点容易被忽略：`item_action.deriveStage` 只看 `ops_anomaly_action`，
 * 所有 live 动作都到终态它就返回 `closed`。闭环那批动作确实是终态，
 * 所以只清 anomalies 的话，下一次 `refreshStage` 就把页面打回「已闭环」，
 * 人点了重新打开却什么也没发生。
 *
 * 解法是把该 item 下还活着的动作全部置 `cancelled`——它们代表的结论已经被
 * 人否掉了，留着只会让状态机继续认为"这轮已经办完"。`cancelled` 在
 * `deriveStage` 里被排除出 live，于是零 live 动作 → 回到待审核。
 * 动作行本身保留（谁在什么时候下了什么指令的审计线索不能丢）。
 *
 * 已提交的 `issue_url` / `experience_id` 一律**保留**：issue 确实建了、
 * 经验确实发了，那是既成事实；重新打开只是说"这一轮的结论要重审"，
 * 不是"当年没提过 issue"。要不要关掉那个 issue 是人在 GitLab 那边的事。
 *
 * 调用方还需要（本函数不做，因为跨模块）：
 *   - 把旧审核行的 `processing_state='done'` 改成 `not_required`，
 *     否则 `ensureReviewRow` 的 already_processed 拦着，建不出新的待审行。
 *   - 调 `ensureReviewRow` 建一条新的 pending 行。
 *
 * @returns {{ok:boolean, code?:string, message?:string, from?:string}}
 */
async function reopen(pool, anomalyId, opts) {
    const o = opts || {};
    const [rows] = await pool.query(
        'SELECT id, lifecycle_state, done_reason, issue_url, experience_id FROM testclaw_anomalies WHERE id = ?',
        [anomalyId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', message: `异常 ${anomalyId} 不存在` };
    }
    const a = rows[0];
    // 两个状态机对"已闭环"的定义不完全一致：
    //   item_action.deriveStage —— 所有动作到终态 → stage='closed'
    //   lifecycle.isClosed      —— lifecycle_state='done' 且有证据
    // 页面按前者渲染「✅ 已闭环 + 重新打开」，后端若只认后者，就会出现
    // "页面显示已闭环、点了却说这条没有闭环"（真实案例：异常 263，
    // close_ignore 落了 ignored → stage=closed，但没人写 lifecycle_state）。
    // 那种行本身就是不一致的历史数据，更该允许重开，而不是把人挡在外面。
    if (!isClosed(a)) {
        const [it] = await pool.query(
            'SELECT stage FROM ops_anomaly_item WHERE anomaly_id = ? LIMIT 1', [anomalyId]);
        const stageClosed = it.length && it[0].stage === 'closed';
        if (!stageClosed) {
            return { ok: false, code: 'NOT_CLOSED',
                message: '这条没有闭环，不需要重新打开' };
        }
    }

    // 1. 闭环标记下线，但记住上次为什么收口
    await pool.query(
        `UPDATE testclaw_anomalies
            SET lifecycle_state = 'reviewing', done_reason = ?, done_at = NULL
          WHERE id = ?`,
        [REOPENED_REASON, anomalyId]);

    // 2. 该 item 下还活着的动作全部作废，让 deriveStage 不再算出 closed。
    //    只动 live 的：已 cancelled 的再写一遍是噪音。
    await pool.query(
        `UPDATE ops_anomaly_action a
           JOIN ops_anomaly_item i ON i.id = a.item_id
            SET a.state = 'cancelled', a.finished_at = NOW()
          WHERE i.anomaly_id = ? AND a.state <> 'cancelled'`,
        [anomalyId]);

    return { ok: true, from: a.done_reason || null, note: o.note || null };
}

module.exports = {
    STATE, DONE_REASON, REASON_WITHOUT_ARTIFACT, REOPENED_REASON, TERMINAL_BATCH,
    derive, isClosed, evidenceOfDone, close, reopen, sync,
    doneReasonText, artifactKindLabel,
};
