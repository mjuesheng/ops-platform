'use strict';

/**
 * 问题项 / 动作读写层（Service/dfx_platform/anomaly_item.js）。
 *
 * item_action.js 是纯函数，已经单独测过；这里测的是**它被用对没有**：
 *  - 幂等：同一 (result_id, anomaly_id) 只有一条 item；
 *  - 每次改动作状态都重算阶段（漏一次，页面就会停在旧阶段且不报错）；
 *  - 回执按 receipt_id 去重；
 *  - close_ignore 直接落终态、不过队列；
 *  - 同一 item 不许同时挂两个批。
 *
 * 用内存版连接池，SQL 用锚定正则匹配——**没匹配到的 SQL 直接抛错**，
 * 这样实现里多加一条没人预期的语句会立刻暴露，而不是悄悄返回空结果。
 */

const item = require('../../Service/dfx_platform/anomaly_item');
const ia = require('../../Service/dfx_platform/item_action');

const { STAGE, STATE } = ia;

/**
 * @param {object} seed
 * @param {object[]} seed.items      ops_anomaly_item 行
 * @param {object[]} seed.actions    ops_anomaly_action 行
 */
function makePool(seed = {}) {
    const items = seed.items || [];
    const actions = seed.actions || [];
    // 动作落库前要查异常的 source_uuid（回执靠它认领），没有就派生
    const anomalies = seed.anomalies || [];
    // 撤回要判"批有没有投递出去"，所以也可能需要批行
    const batches = seed.batches || [];
    let nextItemId = seed.nextItemId || 100;
    let nextActionId = seed.nextActionId || 500;
    // close_ignore 落地后要同步收口 lifecycle，这里记一下收到了什么
    const lifecycleCloses = [];
    // 批量直接关闭时，待裁决的审核行应被标记为 superseded
    const reviewSupersedes = [];

    const pool = {
        items,
        actions,
        get lifecycleCloses() { return lifecycleCloses; },
        get reviewSupersedes() { return reviewSupersedes; },
        get nextItemId() { return nextItemId; },
        get nextActionId() { return nextActionId; },

        async query(sql, params = []) {
            const s = sql.replace(/\s+/g, ' ').trim();

            // ---- ops_anomaly_item ----
            if (/^SELECT id FROM ops_anomaly_item WHERE result_id = \? AND anomaly_id = \?$/.test(s)) {
                const [resultId, anomalyId] = params;
                return [items
                    .filter(i => i.result_id === resultId && i.anomaly_id === anomalyId)
                    .map(i => ({ id: i.id }))];
            }
            if (/^INSERT INTO ops_anomaly_item \(/.test(s)) {
                const [resultId, anomalyId, entryGroup, processState, stage, diag, summary, clusterIp] = params;
                const id = nextItemId++;
                items.push({
                    id, result_id: resultId, anomaly_id: anomalyId,
                    entry_group: entryGroup, process_state: processState, stage,
                    diagnose_state: diag,
                    diagnose_summary_json: summary,
                    cluster_ip: clusterIp,
                });
                return [{ insertId: id }];
            }
            if (/^UPDATE ops_anomaly_item SET entry_group = \?, process_state = \?, diagnose_state = \?/.test(s)) {
                const [entryGroup, processState, diag, summary, clusterIp, id] = params;
                const it = items.find(i => i.id === id);
                if (it) {
                    it.entry_group = entryGroup;
                    it.process_state = processState;
                    it.diagnose_state = diag;
                    if (summary != null) it.diagnose_summary_json = summary;
                    if (clusterIp != null) it.cluster_ip = clusterIp;
                }
                return [{ affectedRows: it ? 1 : 0 }];
            }
            if (/^SELECT id, result_id, anomaly_id, entry_group, process_state, stage, diagnose_state, diagnose_summary_json, cluster_ip FROM ops_anomaly_item WHERE result_id = \? AND anomaly_id = \?$/.test(s)) {
                const [resultId, anomalyId] = params;
                return [items.filter(i => i.result_id === resultId && i.anomaly_id === anomalyId)];
            }
            if (/^SELECT i\.id, i\.result_id.*FROM ops_anomaly_item i JOIN testclaw_anomalies a ON a\.id = i\.anomaly_id AND a\.is_current = 1 WHERE i\.result_id = \?/.test(s)) {
                const [resultId] = params;
                return [items.filter(i => i.result_id === resultId)];
            }
            if (/^SELECT i\.id, i\.result_id.*FROM ops_anomaly_item i JOIN testclaw_anomalies a ON a\.id = i\.anomaly_id AND a\.is_current = 1 WHERE i\.result_id IN \(\?\)/.test(s)) {
                const [ids] = params;
                return [items.filter(i => ids.includes(i.result_id))
                    .sort((x, y) => String(x.result_id).localeCompare(String(y.result_id)) || x.anomaly_id - y.anomaly_id)];
            }
            if (/^SELECT id, result_id, anomaly_id, entry_group, process_state, stage, diagnose_state, diagnose_summary_json, cluster_ip FROM ops_anomaly_item WHERE result_id = \?/.test(s)) {
                const [resultId] = params;
                return [items.filter(i => i.result_id === resultId)];
            }
            if (/^SELECT id, diagnose_state, process_state FROM ops_anomaly_item WHERE id = \?$/.test(s)) {
                const [id] = params;
                return [items.filter(i => i.id === id)
                    .map(i => ({ id: i.id, diagnose_state: i.diagnose_state, process_state: i.process_state }))];
            }
            if (/^UPDATE ops_anomaly_item SET stage = \? WHERE id = \?$/.test(s)) {
                const [stage, id] = params;
                const it = items.find(i => i.id === id);
                if (it) it.stage = stage;
                return [{ affectedRows: it ? 1 : 0 }];
            }

            // ---- ops_anomaly_action ----
            // 动作落库前先查异常 uuid（回执认领与提示词都用它）
            if (/^SELECT an\.source_uuid, an\.id AS anomaly_id, i\.result_id/.test(s)) {
                const itemId = params[0];
                const item = items.find(x => x.id === itemId) || { anomaly_id: 10, result_id: 'r1' };
                const an = anomalies.find(x => x.id === item.anomaly_id) || {};
                return [[{ source_uuid: an.source_uuid || null,
                           anomaly_id: item.anomaly_id, result_id: item.result_id }]];
            }
            if (/^INSERT INTO ops_anomaly_action \(/.test(s)) {
                const [itemId, sourceUuid, action, dispatchable, seq, groupId, state, note,
                    targetDisposition, targetVerdict, reviewBeforeSubmit, finishedAt] = params;
                const id = nextActionId++;
                actions.push({
                    id, item_id: itemId, source_uuid: sourceUuid,
                    action, dispatchable, seq, group_id: groupId,
                    state, note, target_disposition: targetDisposition,
                    target_verdict: targetVerdict, review_before_submit: reviewBeforeSubmit,
                    finished_at: finishedAt,
                    batch_id: null, receipt_id: null, artifact_id: null, error_text: null,
                });
                return [{ insertId: id }];
            }
            if (/^SELECT id, action, state, dispatchable FROM ops_anomaly_action WHERE item_id = \? ORDER BY created_at, id$/.test(s)) {
                const [itemId] = params;
                return [actions.filter(a => a.item_id === itemId)];
            }
            if (/^SELECT id, item_id, action FROM ops_anomaly_action WHERE id = \?$/.test(s)) {
                const [id] = params;
                return [actions.filter(a => a.id === id)
                    .map(a => ({ id: a.id, item_id: a.item_id, action: a.action }))];
            }
            if (/^SELECT id FROM ops_anomaly_action WHERE receipt_id = \? AND id <> \?$/.test(s)) {
                const [receiptId, actionId] = params;
                return [actions.filter(a => a.receipt_id === receiptId && a.id !== actionId)
                    .map(a => ({ id: a.id }))];
            }
            if (/^UPDATE ops_anomaly_action SET state = \?, receipt_id = COALESCE/.test(s)) {
                const [state, receiptId, artifactId, errorText, resultJson, , actionId] = params;
                const a = actions.find(x => x.id === actionId);
                if (a) {
                    a.state = state;
                    if (receiptId != null) a.receipt_id = receiptId;
                    if (artifactId != null) a.artifact_id = artifactId;
                    a.error_text = errorText;
                    // COALESCE 语义：null 不覆盖已有正文
                    if (resultJson != null) a.result_json = resultJson;
                }
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^SELECT id, item_id, action, dispatchable, seq, group_id, state, batch_id, receipt_id, note, target_disposition, target_verdict, artifact_id, error_text, result_json, draft_stale_reason, created_at, finished_at FROM ops_anomaly_action WHERE item_id IN \(\?\) ORDER BY item_id, created_at, id$/.test(s)) {
                const [ids] = params;
                return [actions.filter(a => ids.includes(a.item_id))
                    .sort((x, y) => x.item_id - y.item_id || (x.created_at || '').localeCompare(y.created_at || '') || x.id - y.id)];
            }
            if (/^SELECT DISTINCT item_id FROM ops_anomaly_action WHERE batch_id = \?$/.test(s)) {
                const [batchId] = params;
                const seen = [...new Set(actions.filter(a => a.batch_id === batchId)
                    .map(a => a.item_id))];
                return [seen.map(id => ({ item_id: id }))];
            }
            if (/^UPDATE ops_anomaly_action SET state = \?, finished_at = NOW\(\) WHERE batch_id = \? AND state = \?$/.test(s)) {
                const [state, batchId, fromState] = params;
                actions.filter(a => a.batch_id === batchId && a.state === fromState)
                    .forEach(a => { a.state = state; });
                return [{ affectedRows: 1 }];
            }
            if (/^UPDATE ops_anomaly_action SET state = \? WHERE batch_id = \? AND state = \?$/.test(s)) {
                const [state, batchId, fromState] = params;
                actions.filter(a => a.batch_id === batchId && a.state === fromState)
                    .forEach(a => { a.state = state; });
                return [{ affectedRows: 1 }];
            }
            if (/^SELECT id, action FROM ops_anomaly_action WHERE item_id = \? AND state IN \(\?, \?\) AND batch_id IS NOT NULL AND batch_id <> \?$/.test(s)) {
                const [itemId, st1, st2, batchId] = params;
                return [actions.filter(a => a.item_id === itemId
                    && (a.state === st1 || a.state === st2)
                    && a.batch_id != null && a.batch_id !== batchId)
                    .map(a => ({ id: a.id, action: a.action, batch_id: a.batch_id }))];
            }
            if (/^SELECT id, seq FROM ops_anomaly_action WHERE item_id = \? AND group_id = \? AND state = \? AND batch_id IS NULL$/.test(s)) {
                const [itemId, groupId, state] = params;
                return [actions.filter(a => a.item_id === itemId && a.group_id === groupId
                    && a.state === state && a.batch_id == null)
                    .map(a => ({ id: a.id, seq: a.seq }))];
            }
            // ---- 撤回（rescindActions）----
            if (/^SELECT id, action, state, batch_id FROM ops_anomaly_action WHERE item_id = \? AND group_id = \? AND state IN \(\?, \?\) ORDER BY id$/.test(s)) {
                const [itemId, groupId, s1, s2] = params;
                return [actions.filter(a => a.item_id === itemId && a.group_id === groupId
                    && (a.state === s1 || a.state === s2))];
            }
            if (/^SELECT id, action, state, batch_id FROM ops_anomaly_action WHERE item_id = \? AND state IN \(\?, \?\) ORDER BY id$/.test(s)) {
                const [itemId, s1, s2] = params;
                return [actions.filter(a => a.item_id === itemId
                    && (a.state === s1 || a.state === s2))];
            }
            if (/^SELECT id, status, delivery_status FROM ops_review_batch WHERE id IN \(\?\)$/.test(s)) {
                const want = new Set(params[0]);
                return [(batches || []).filter(b => want.has(b.id))];
            }
            if (/^UPDATE ops_anomaly_action SET state = \?, finished_at = NOW\(\), error_text = \? WHERE id IN \(\?\) AND state = \?$/.test(s)) {
                const [st, err, ids, from] = params;
                let n = 0;
                for (const a of actions) {
                    if (ids.includes(a.id) && a.state === from) {
                        a.state = st; a.error_text = err; n++;
                    }
                }
                return [{ affectedRows: n }];
            }
            if (/^UPDATE ops_anomaly_review SET status = 'pending'/.test(s)) {
                return [{ affectedRows: 1 }];
            }
            // closeMany：直接关闭后把待裁决的审核行收掉
            if (/^UPDATE ops_anomaly_review SET status = 'superseded', processing_state = 'not_required' WHERE result_id = \? AND anomaly_id = \? AND status = 'pending'$/.test(s)) {
                reviewSupersedes.push({ resultId: params[0], anomalyId: params[1] });
                return [{ affectedRows: 1 }];
            }
            if (/^UPDATE ops_anomaly_action SET created_by = \? WHERE group_id = \? AND item_id = \?$/.test(s)) {
                return [{ affectedRows: 1 }];
            }

            // ---- close_ignore 落地后同步收口 lifecycle（两条状态机必须一起写）----
            if (/^SELECT anomaly_id, result_id FROM ops_anomaly_item WHERE id = \?$/.test(s)) {
                const it = items.find(i => i.id === params[0]);
                return [it ? [{ anomaly_id: it.anomaly_id, result_id: it.result_id }] : []];
            }
            // lifecycle.close(): SET lifecycle_state=?, done_reason=?, done_at=NOW() WHERE id=?
            if (/^UPDATE testclaw_anomalies SET lifecycle_state = \?, done_reason = \?, done_at = NOW\(\) WHERE id = \?$/.test(s)) {
                lifecycleCloses.push({ anomalyId: params[2], state: params[0], reason: params[1] });
                return [{ affectedRows: 1 }];
            }

            if (/^UPDATE ops_anomaly_action SET batch_id = \? WHERE id IN \(\?\)$/.test(s)) {
                const [batchId, ids] = params;
                actions.filter(a => ids.includes(a.id)).forEach(a => { a.batch_id = batchId; });
                return [{ affectedRows: 1 }];
            }

            throw new Error(`未预期的 SQL: ${s}`);
        },
    };
    return pool;
}

const seedItem = (over = {}) => Object.assign({
    id: 1, result_id: 'r1', anomaly_id: 10,
    entry_group: 'review', process_state: 'pending',
    stage: STAGE.REVIEW_PENDING_UNDIAGNOSED,
    diagnose_state: 'none', diagnose_summary_json: null, cluster_ip: null,
}, over);

describe('anomaly_item · diagnoseStateOf', () => {
    test('没有趋向 → none', () => {
        expect(item.diagnoseStateOf({})).toBe('none');
        expect(item.diagnoseStateOf(null)).toBe('none');
        expect(item.diagnoseStateOf({ disposition: '' })).toBe('none');
    });

    test('undetermined 与 settled 必须区分（不能压成布尔）', () => {
        expect(item.diagnoseStateOf({ disposition: 'undetermined' })).toBe('undetermined');
        expect(item.diagnoseStateOf({ disposition: 'product_issue' })).toBe('settled');
        expect(item.diagnoseStateOf({ disposition: 'non_product_issue' })).toBe('settled');
    });
});

describe('anomaly_item · ensureItem', () => {
    test('新建：按 verdict 定入口分组，阶段由 deriveStage 推导', async () => {
        const pool = makePool();
        const r = await item.ensureItem(pool, {
            resultId: 'r1', anomalyId: 10, verdict: 'known_bug',
            diagnoseState: 'settled', clusterIp: '198.51.100.12',
        });
        expect(r.created).toBe(true);
        expect(pool.items).toHaveLength(1);
        expect(pool.items[0].entry_group).toBe('correct');
        expect(pool.items[0].process_state).toBe('none_needed');
        // 无需处理 + 零动作 → no_review（唯一的出口是「不同意就重查」），
        // 不进待审核，也不再落到 supplement
        expect(pool.items[0].stage).toBe(STAGE.NO_REVIEW);
        expect(pool.items[0].cluster_ip).toBe('198.51.100.12');
    });

    test('幂等：同一 (result_id, anomaly_id) 不重复建', async () => {
        const pool = makePool({ items: [seedItem()] });
        const r = await item.ensureItem(pool, {
            resultId: 'r1', anomalyId: 10, verdict: 'pending', diagnoseState: 'none',
        });
        expect(r.created).toBe(false);
        expect(pool.items).toHaveLength(1);
    });

    test('报告重推：verdict 变了要跟着改入口分组', async () => {
        const pool = makePool({ items: [seedItem({ entry_group: 'review' })] });
        await item.ensureItem(pool, {
            resultId: 'r1', anomalyId: 10, verdict: 'known_non_bug',
            diagnoseState: 'settled',
        });
        expect(pool.items[0].entry_group).toBe('correct');
        expect(pool.items[0].process_state).toBe('none_needed');
        expect(pool.items[0].diagnose_state).toBe('settled');
        // 阶段必须跟着重算，不能停在旧值；无需处理组落 no_review
        expect(pool.items[0].stage).toBe(STAGE.NO_REVIEW);
    });

    test('重推时 diagnoseSummary 为 null 不覆盖已有摘要', async () => {
        const pool = makePool({
            items: [seedItem({ diagnose_summary_json: '{"disposition":"product_issue"}' })],
        });
        await item.ensureItem(pool, {
            resultId: 'r1', anomalyId: 10, verdict: 'pending', diagnoseState: 'settled',
        });
        expect(pool.items[0].diagnose_summary_json).toBe('{"disposition":"product_issue"}');
    });
});

describe('anomaly_item · planItemActions', () => {
    test('按人选顺序落库，seq 就是执行顺序', async () => {
        const pool = makePool({ items: [seedItem()] });
        const r = await item.planItemActions(pool, {
            itemId: 1, actions: ['submit_issue', 'submit_exp'],
        });
        expect(r.ok).toBe(true);
        expect(pool.actions.map(a => a.action)).toEqual(['submit_issue', 'submit_exp']);
        expect(pool.actions.map(a => a.seq)).toEqual([0, 1]);
        // 同一组必须共用一个 group_id，回执要按组对账
        expect(pool.actions[0].group_id).toBe(pool.actions[1].group_id);
        expect(pool.actions.every(a => a.state === STATE.QUEUED)).toBe(true);
    });

    test('落库后阶段立刻变成 queued（选动作就算进队列）', async () => {
        const pool = makePool({ items: [seedItem()] });
        const r = await item.planItemActions(pool, { itemId: 1, actions: ['diagnose'] });
        expect(r.stage).toBe(STAGE.QUEUED);
        expect(pool.items[0].stage).toBe(STAGE.QUEUED);
    });

    test('close_ignore 直接落 ignored 终态，不进队列', async () => {
        const pool = makePool({ items: [seedItem({ diagnose_state: 'settled' })] });
        const r = await item.planItemActions(pool, { itemId: 1, actions: ['close_ignore'] });
        expect(r.ok).toBe(true);
        expect(pool.actions[0].dispatchable).toBe(0);
        expect(pool.actions[0].state).toBe(STATE.IGNORED);
        expect(pool.actions[0].finished_at).not.toBeNull();
        // 唯一一条动作已在终态 → 闭环
        expect(r.stage).toBe(STAGE.CLOSED);
        // 光 stage=closed 不够：对外闭环还要 lifecycle_state=done，两者必须一起写。
        // 曾经只写 stage，于是页面显示「✅ 已闭环」但点「重新打开」回
        // 「这条没有闭环」（真实案例：异常 263）。
        expect(pool.lifecycleCloses).toHaveLength(1);
        expect(pool.lifecycleCloses[0]).toMatchObject({
            anomalyId: 10, state: 'done', reason: 'invalid',
        });
    });

    test('不选 close_ignore 的动作不收口 lifecycle', async () => {
        const pool = makePool({ items: [seedItem({ diagnose_state: 'settled' })] });
        await item.planItemActions(pool, { itemId: 1, actions: ['diagnose'] });
        expect(pool.lifecycleCloses).toHaveLength(0);
    });

    test('互斥：close_ignore 和别人同选直接拒，不落库', async () => {
        const pool = makePool({ items: [seedItem()] });
        const r = await item.planItemActions(pool, {
            itemId: 1, actions: ['close_ignore', 'diagnose'],
        });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('CLOSE_EXCLUSIVE');
        expect(pool.actions).toHaveLength(0);
        // 被拒之后阶段不能被动过
        expect(pool.items[0].stage).toBe(STAGE.REVIEW_PENDING_UNDIAGNOSED);
    });

    test('空选拒；未知动作拒', async () => {
        const pool = makePool({ items: [seedItem()] });
        expect((await item.planItemActions(pool, { itemId: 1, actions: [] })).code).toBe('NO_ACTION');
        expect((await item.planItemActions(pool, { itemId: 1, actions: ['nuke'] })).code).toBe('BAD_ACTION');
        expect(pool.actions).toHaveLength(0);
    });

    test('note / target_disposition 一并落库（驳回理由、诊断方向）', async () => {
        // 改定性与诊断互斥（AMBIGUOUS_TARGET），用诊断带方向来验证同一件事：
        // note 和方向都要落到动作行，不能只存一个
        const pool = makePool({ items: [seedItem()] });
        await item.planItemActions(pool, {
            itemId: 1, actions: ['diagnose'],
            note: '重点看 core dump 有没有越界写',
            targetDisposition: 'non_product_issue',
        });
        expect(pool.actions[0].action).toBe('diagnose');
        expect(pool.actions[0].note).toContain('core dump');
        expect(pool.actions[0].target_disposition).toBe('non_product_issue');
    });

    test('调用方给了 groupId 就用它（便于前端先算好组号）', async () => {
        const pool = makePool({ items: [seedItem()] });
        await item.planItemActions(pool, { itemId: 1, actions: ['diagnose'], groupId: 'g-fixed' });
        expect(pool.actions[0].group_id).toBe('g-fixed');
    });
});

describe('anomaly_item · settleAction', () => {
    test('单条回执 → 该动作到终态，阶段跟着重算', async () => {
        const pool = makePool({
            items: [seedItem({ diagnose_state: 'settled' })],
            actions: [{
                id: 500, item_id: 1, action: 'submit_issue', state: STATE.RUNNING,
                seq: 0, group_id: 'g1', dispatchable: 1,
            }],
        });
        const r = await item.settleAction(pool, 500, {
            state: STATE.ISSUE_VALID, receiptId: 'rc-1',
            artifactId: 77,
        });
        expect(r.ok).toBe(true);
        expect(pool.actions[0].state).toBe(STATE.ISSUE_VALID);
        expect(pool.actions[0].receipt_id).toBe('rc-1');
        expect(pool.actions[0].artifact_id).toBe(77);
        expect(r.stage).toBe(STAGE.CLOSED);
    });

    test('组内部分完成 → 阶段仍是 AI 处理中，不会假装完成', async () => {
        const pool = makePool({
            items: [seedItem({ diagnose_state: 'settled' })],
            actions: [
                { id: 500, item_id: 1, action: 'submit_issue', state: STATE.RUNNING, seq: 0, group_id: 'g1', dispatchable: 1 },
                { id: 501, item_id: 1, action: 'submit_exp', state: STATE.RUNNING, seq: 1, group_id: 'g1', dispatchable: 1 },
            ],
        });
        const r = await item.settleAction(pool, 500, { state: STATE.ISSUE_VALID, receiptId: 'rc-1' });
        expect(r.stage).toBe(STAGE.AI_PROCESSING);
        expect(pool.items[0].stage).toBe(STAGE.AI_PROCESSING);
    });

    test('receipt_id 重复投递不重复记账', async () => {
        const pool = makePool({
            items: [seedItem({ diagnose_state: 'settled' })],
            actions: [
                { id: 500, item_id: 1, action: 'diagnose', state: STATE.DIAGNOSED, seq: 0, group_id: 'g1', dispatchable: 1, receipt_id: 'rc-dup' },
                { id: 501, item_id: 1, action: 'submit_issue', state: STATE.RUNNING, seq: 1, group_id: 'g1', dispatchable: 1 },
            ],
        });
        const r = await item.settleAction(pool, 501, {
            state: STATE.ISSUE_VALID, receiptId: 'rc-dup',
        });
        expect(r.ok).toBe(true);
        expect(r.duplicate).toBe(true);
        // 第二条没被改：还是 running
        expect(pool.actions[1].state).toBe(STATE.RUNNING);
    });

    test('动作不存在 → 404', async () => {
        const pool = makePool();
        const r = await item.settleAction(pool, 999, { state: STATE.ISSUE_VALID });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('ACTION_NOT_FOUND');
        expect(r.httpStatus).toBe(404);
    });

    test('failed 也重算阶段（驳回修正），不是静默吞掉', async () => {
        const pool = makePool({
            items: [seedItem({ diagnose_state: 'settled' })],
            actions: [{ id: 500, item_id: 1, action: 'submit_issue', state: STATE.RUNNING, seq: 0, group_id: 'g1', dispatchable: 1 }],
        });
        const r = await item.settleAction(pool, 500, { state: STATE.FAILED, errorText: '缺 token' });
        expect(r.stage).toBe(STAGE.REJECT_FIXING);
        expect(pool.actions[0].error_text).toBe('缺 token');
    });
});

describe('anomaly_item · 撤回待执行动作', () => {
    // decide 只收 pending 的行；点动作那一刻审核行就落了 approved，
    // 所以撤回必须把审核行也退回 pending，否则"撤了还是改不了"。
    test('queued 且没入批 → 撤回成功，审核行退回 pending', async () => {
        const pool = makePool({
            items: [seedItem({ diagnose_state: 'settled' })],
            actions: [{ id: 500, item_id: 1, action: 'submit_issue', state: STATE.QUEUED, seq: 0, group_id: 'g1', dispatchable: 1, batch_id: null }],
        });
        const r = await item.rescindActions(pool, { itemId: 1, by: 'u1' });
        expect(r.ok).toBe(true);
        expect(r.cancelled).toEqual([{ id: 500, action: 'submit_issue' }]);
        expect(pool.actions[0].state).toBe(STATE.CANCELLED);
        expect(pool.actions[0].error_text).toBe('人工撤回');
    });

    test('已 running → 拒绝撤回（执行机可能已在跑，平台抹掉只会造成不一致）', async () => {
        const pool = makePool({
            items: [seedItem()],
            actions: [{ id: 500, item_id: 1, action: 'submit_issue', state: STATE.RUNNING, seq: 0, group_id: 'g1', dispatchable: 1, batch_id: 9 }],
        });
        const r = await item.rescindActions(pool, { itemId: 1 });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('ALREADY_RUNNING');
        expect(r.httpStatus).toBe(409);
        expect(pool.actions[0].state).toBe(STATE.RUNNING);
    });

    test('批已投递 → 即使动作还是 queued 也不撤（刚拿到任务，可能有竞态）', async () => {
        const pool = makePool({
            items: [seedItem()],
            actions: [{ id: 500, item_id: 1, action: 'submit_issue', state: STATE.QUEUED, seq: 0, group_id: 'g1', dispatchable: 1, batch_id: 9 }],
            batches: [{ id: 9, status: 'running', delivery_status: 'delivered' }],
        });
        const r = await item.rescindActions(pool, { itemId: 1 });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('BATCH_DELIVERED');
        expect(pool.actions[0].state).toBe(STATE.QUEUED);
    });

    test('批还没投递 → 可以撤', async () => {
        const pool = makePool({
            items: [seedItem()],
            actions: [{ id: 500, item_id: 1, action: 'submit_issue', state: STATE.QUEUED, seq: 0, group_id: 'g1', dispatchable: 1, batch_id: 9 }],
            batches: [{ id: 9, status: 'pending', delivery_status: 'pending' }],
        });
        const r = await item.rescindActions(pool, { itemId: 1 });
        expect(r.ok).toBe(true);
        expect(pool.actions[0].state).toBe(STATE.CANCELLED);
    });

    test('没有待执行动作 → 409，不假装成功', async () => {
        const pool = makePool({
            items: [seedItem()],
            actions: [{ id: 500, item_id: 1, action: 'submit_issue', state: STATE.ISSUE_VALID, seq: 0, group_id: 'g1', dispatchable: 1 }],
        });
        const r = await item.rescindActions(pool, { itemId: 1 });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NOTHING_TO_RESCIND');
    });

    test('给 groupId 只撤那一组，同 item 其它组不受影响', async () => {
        const pool = makePool({
            items: [seedItem()],
            actions: [
                { id: 500, item_id: 1, action: 'submit_issue', state: STATE.QUEUED, seq: 0, group_id: 'g1', dispatchable: 1 },
                { id: 501, item_id: 1, action: 'submit_exp', state: STATE.QUEUED, seq: 1, group_id: 'g2', dispatchable: 1 },
            ],
        });
        const r = await item.rescindActions(pool, { itemId: 1, groupId: 'g1' });
        expect(r.ok).toBe(true);
        expect(pool.actions.find(a => a.id === 500).state).toBe(STATE.CANCELLED);
        expect(pool.actions.find(a => a.id === 501).state).toBe(STATE.QUEUED);
    });

    test('撤回后阶段重算（不留旧阶段）', async () => {
        const pool = makePool({
            items: [seedItem({ diagnose_state: 'settled' })],
            actions: [{ id: 500, item_id: 1, action: 'submit_issue', state: STATE.QUEUED, seq: 0, group_id: 'g1', dispatchable: 1 }],
        });
        const r = await item.rescindActions(pool, { itemId: 1 });
        expect(r.stage).toBe(pool.items[0].stage);
    });
});

describe('anomaly_item · 批次', () => {
    test('下发：批内 queued → running，阶段变 AI 处理中', async () => {
        const pool = makePool({
            items: [seedItem()],
            actions: [{ id: 500, item_id: 1, action: 'diagnose', state: STATE.QUEUED, seq: 0, group_id: 'g1', dispatchable: 1, batch_id: 9 }],
        });
        const ids = await item.markBatchRunning(pool, 9);
        expect(ids).toEqual([1]);
        expect(pool.actions[0].state).toBe(STATE.RUNNING);
        expect(pool.items[0].stage).toBe(STAGE.AI_PROCESSING);
    });

    test('取消：批内 queued 作废，阶段回到选动作前', async () => {
        const pool = makePool({
            items: [seedItem()],
            actions: [{ id: 500, item_id: 1, action: 'diagnose', state: STATE.QUEUED, seq: 0, group_id: 'g1', dispatchable: 1, batch_id: 9 }],
        });
        const ids = await item.cancelQueuedActionsOfBatch(pool, 9);
        expect(ids).toEqual([1]);
        expect(pool.actions[0].state).toBe(STATE.CANCELLED);
        expect(pool.items[0].stage).toBe(STAGE.REVIEW_PENDING_UNDIAGNOSED);
    });

    test('作废只动 queued，已经在跑的不能被取消（回执可能已经在路上）', async () => {
        const pool = makePool({
            items: [seedItem()],
            actions: [{ id: 500, item_id: 1, action: 'diagnose', state: STATE.RUNNING, seq: 0, group_id: 'g1', dispatchable: 1, batch_id: 9 }],
        });
        await item.cancelQueuedActionsOfBatch(pool, 9);
        expect(pool.actions[0].state).toBe(STATE.RUNNING);
    });

    test('绑批成功：只绑自己这一组、还没入批的 queued 动作', async () => {
        const pool = makePool({
            items: [seedItem()],
            actions: [
                { id: 500, item_id: 1, action: 'diagnose', state: STATE.QUEUED, seq: 0, group_id: 'g1', dispatchable: 1, batch_id: null },
                { id: 501, item_id: 1, action: 'gen_exp_draft', state: STATE.QUEUED, seq: 0, group_id: 'g0', dispatchable: 1, batch_id: null },
            ],
        });
        const r = await item.bindActionsToBatch(pool, { itemId: 1, groupId: 'g1', batchId: 9 });
        expect(r.ok).toBe(true);
        expect(pool.actions.find(a => a.id === 500).batch_id).toBe(9);
        // 别人组的不许被顺手带走
        expect(pool.actions.find(a => a.id === 501).batch_id).toBeNull();
    });

    test('已有动作挂在别的批 → ALREADY_IN_BATCH 409（回执会互相覆盖）', async () => {
        const pool = makePool({
            items: [seedItem()],
            actions: [
                { id: 500, item_id: 1, action: 'diagnose', state: STATE.RUNNING, seq: 0, group_id: 'g0', dispatchable: 1, batch_id: 7 },
                { id: 501, item_id: 1, action: 'gen_exp_draft', state: STATE.QUEUED, seq: 0, group_id: 'g1', dispatchable: 1, batch_id: null },
            ],
        });
        const r = await item.bindActionsToBatch(pool, { itemId: 1, groupId: 'g1', batchId: 9 });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('ALREADY_IN_BATCH');
        expect(r.httpStatus).toBe(409);
        expect(r.message).toContain('7');
    });

    test('组内没有待下发动作 → NO_PENDING_ACTION 400', async () => {
        const pool = makePool({ items: [seedItem()] });
        const r = await item.bindActionsToBatch(pool, { itemId: 1, groupId: 'g1', batchId: 9 });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NO_PENDING_ACTION');
    });
});

describe('anomaly_item · 查询', () => {
    test('findItemIdByAnomaly：没有 item 行返回 null（旧数据，不是错误）', async () => {
        const pool = makePool();
        expect(await item.findItemIdByAnomaly(pool, 'r1', 10)).toBeNull();
        const pool2 = makePool({ items: [seedItem()] });
        expect(await item.findItemIdByAnomaly(pool2, 'r1', 10)).toBe(1);
    });

    test('listItemsByAnomaly 按 anomaly_id 索引', async () => {
        const pool = makePool({
            items: [seedItem({ id: 1, anomaly_id: 10 }), seedItem({ id: 2, anomaly_id: 11 })],
        });
        const m = await item.listItemsByAnomaly(pool, 'r1');
        expect(m.size).toBe(2);
        expect(m.get(10).id).toBe(1);
        expect(m.get(11).id).toBe(2);
    });

    test('listItems 排序放在内存里（大 JSON 带进 SQL filesort 会 1038 Out of sort memory）', async () => {
        let seenSql = '';
        const rows = [
            { id: 3, result_id: 'r1', anomaly_id: 13, stage: 'closed' },
            { id: 1, result_id: 'r1', anomaly_id: 11, stage: 'review_pending_undiagnosed' },
            { id: 2, result_id: 'r1', anomaly_id: 12, stage: 'queued' },
        ];
        const db = { async query(sql) { seenSql = sql; return [rows]; } };
        const out = await item.listItems(db, 'r1');
        expect(seenSql).not.toMatch(/ORDER BY/i);
        expect(out.map(r => r.anomaly_id)).toEqual([12, 11, 13]);
    });

    test('itemView 带阶段人话和动作明细', async () => {
        const pool = makePool({
            items: [seedItem({ diagnose_state: 'settled' })],
            actions: [{ id: 500, item_id: 1, action: 'diagnose', state: STATE.DIAGNOSED, seq: 0, group_id: 'g1', dispatchable: 1 }],
        });
        const v = await item.itemView(pool, pool.items[0]);
        expect(v.stage).toBe(STAGE.REVIEW_PENDING_DIAGNOSED);
        expect(v.stage_text).toBe('待审核 · 诊断后');
        expect(v.actions).toHaveLength(1);
        expect(v.actions[0].action).toBe('diagnose');
    });

    test('itemView 的阶段从动作现推，不信库里的 stage 列', async () => {
        // 库里的列停在 undiagnosed（比如 refreshStage 还没轮到），
        // 但动作已经是 diagnosed——页面必须显示「诊断后」。
        const pool = makePool({
            items: [seedItem({ diagnose_state: 'settled', stage: STAGE.REVIEW_PENDING_UNDIAGNOSED })],
            actions: [{ id: 500, item_id: 1, action: 'diagnose', state: STATE.DIAGNOSED, seq: 0, group_id: 'g1', dispatchable: 1 }],
        });
        const v = await item.itemView(pool, pool.items[0]);
        expect(v.stage).toBe(STAGE.REVIEW_PENDING_DIAGNOSED);
    });

    test('itemView(null) → null', async () => {
        expect(await item.itemView(makePool(), null)).toBeNull();
    });
});

describe('anomaly_item · settleActionOfArtifact（产物侧 → 动作侧）', () => {
    /** 给 makePool 补产物相关的两条 SQL */
    function wrap(pool) {
        pool.artifacts = [];
        const q = pool.query.bind(pool);
        pool.query = async (sql, params = []) => {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (/^SELECT id, action_id, anomaly_id FROM ops_anomaly_artifact WHERE id = \?$/.test(s)) {
                return [pool.artifacts.filter(a => a.id === params[0])];
            }
            if (/^UPDATE ops_anomaly_action SET state = \?, artifact_id = \?, finished_at = NOW\(\) WHERE id = \?$/.test(s)) {
                const [state, artifactId, id] = params;
                const a = pool.actions.find(x => x.id === id);
                if (a) { a.state = state; a.artifact_id = artifactId; }
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^SELECT id, item_id, action, state FROM ops_anomaly_action WHERE id = \?$/.test(s)) {
                const a = pool.actions.find(x => x.id === params[0]);
                return [a ? [{ id: a.id, item_id: a.item_id, action: a.action, state: a.state }] : []];
            }
            return q(sql, params);
        };
        return pool;
    }

    test('issue 已提交 → 动作落 issue_valid，唯一动作则闭环', async () => {
        const pool = wrap(makePool({
            items: [seedItem({ diagnose_state: 'settled' })],
            actions: [{ id: 500, item_id: 1, action: 'gen_issue_draft', state: STATE.ISSUE_DRAFT_READY, seq: 0, group_id: 'g1', dispatchable: 1 }],
        }));
        pool.artifacts.push({ id: 77, action_id: 500, anomaly_id: 10 });
        const r = await item.settleActionOfArtifact(pool, 77, 'submitted');
        expect(r.ok).toBe(true);
        expect(pool.actions[0].state).toBe(STATE.ISSUE_VALID);
        expect(pool.actions[0].artifact_id).toBe(77);
        // 推完阶段必须重算——只改动作不重算的话页面停在「通过待闭环」
        expect(r.stage).toBe(STAGE.CLOSED);
    });

    test('还有别的动作没到终态 → 不闭环（提交了 issue 但经验还是草稿）', async () => {
        const pool = wrap(makePool({
            items: [seedItem({ diagnose_state: 'settled' })],
            actions: [
                { id: 500, item_id: 1, action: 'gen_issue_draft', state: STATE.ISSUE_DRAFT_READY, seq: 0, group_id: 'g1', dispatchable: 1 },
                { id: 501, item_id: 1, action: 'gen_exp_draft', state: STATE.EXP_DRAFT_READY, seq: 1, group_id: 'g1', dispatchable: 1 },
            ],
        }));
        pool.artifacts.push({ id: 77, action_id: 500, anomaly_id: 10 });
        const r = await item.settleActionOfArtifact(pool, 77, 'submitted');
        expect(r.stage).toBe(STAGE.APPROVE_PENDING);
    });

    test('经验发布 → exp_submitted', async () => {
        const pool = wrap(makePool({
            items: [seedItem({ diagnose_state: 'settled' })],
            actions: [{ id: 500, item_id: 1, action: 'gen_exp_draft', state: STATE.EXP_DRAFT_READY, seq: 0, group_id: 'g1', dispatchable: 1 }],
        }));
        pool.artifacts.push({ id: 88, action_id: 500, anomaly_id: 10 });
        const r = await item.settleActionOfArtifact(pool, 88, 'published');
        expect(pool.actions[0].state).toBe(STATE.EXP_SUBMITTED);
        expect(r.stage).toBe(STAGE.CLOSED);
    });

    test('丢弃产物 → ignored', async () => {
        const pool = wrap(makePool({
            items: [seedItem({ diagnose_state: 'settled' })],
            actions: [{ id: 500, item_id: 1, action: 'gen_exp_draft', state: STATE.EXP_DRAFT_READY, seq: 0, group_id: 'g1', dispatchable: 1 }],
        }));
        pool.artifacts.push({ id: 89, action_id: 500, anomaly_id: 10 });
        await item.settleActionOfArtifact(pool, 89, 'discarded');
        expect(pool.actions[0].state).toBe(STATE.IGNORED);
    });

    test('已经是终态 → 不重复写（重复点「提交」不该反复改状态）', async () => {
        const pool = wrap(makePool({
            items: [seedItem({ diagnose_state: 'settled' })],
            actions: [{ id: 500, item_id: 1, action: 'gen_issue_draft', state: STATE.ISSUE_VALID, seq: 0, group_id: 'g1', dispatchable: 1 }],
        }));
        pool.artifacts.push({ id: 77, action_id: 500, anomaly_id: 10 });
        const r = await item.settleActionOfArtifact(pool, 77, 'discarded');
        expect(r.ok).toBe(true);
        expect(r.skipped).toBe('ALREADY_FINAL');
        // 已经 issue_valid 的不该被"丢弃"改成 ignored
        expect(pool.actions[0].state).toBe(STATE.ISSUE_VALID);
    });

    test('老路径产物（无 action_id）→ 跳过，不报错', async () => {
        const pool = wrap(makePool());
        pool.artifacts.push({ id: 90, action_id: null, anomaly_id: 10 });
        const r = await item.settleActionOfArtifact(pool, 90, 'submitted');
        expect(r.ok).toBe(true);
        expect(r.skipped).toBe('NO_ACTION');
    });

    test('产物不存在 → NOT_FOUND', async () => {
        const pool = wrap(makePool());
        const r = await item.settleActionOfArtifact(pool, 999, 'submitted');
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NOT_FOUND');
    });
});

describe('anomaly_item · close_ignore 全链路', () => {
    test('选 close_ignore 之后没有待下发动作（它不过执行机）', async () => {
        const pool = makePool({ items: [seedItem({ diagnose_state: 'settled' })] });
        await item.planItemActions(pool, { itemId: 1, actions: ['close_ignore'] });
        // 批内下发只取 queued；close_ignore 落的是 ignored，取不到
        const queued = pool.actions.filter(a => a.state === STATE.QUEUED);
        expect(queued).toHaveLength(0);
        expect(pool.actions[0].batch_id).toBeNull();
    });

    test('闭环后再选动作被拒（已闭环的不许加动作）', async () => {
        const pool = makePool({ items: [seedItem({ diagnose_state: 'settled' })] });
        const first = await item.planItemActions(pool, { itemId: 1, actions: ['close_ignore'] });
        expect(first.stage).toBe(STAGE.CLOSED);
        // 再做一次选动作：阶段仍是 closed，接口层会拒（这里验推导结果）
        const stage = ia.deriveStage({ actions: pool.actions, diagnoseState: 'settled' });
        expect(stage).toBe(STAGE.CLOSED);
    });

    test('close_ignore + 已有 issue_valid 时，两个都终态才闭环', async () => {
        const pool = makePool({ items: [seedItem({ diagnose_state: 'settled' })] });
        // 模拟：先提了 issue，再选直接关闭
        pool.actions.push({
            id: 400, item_id: 1, action: 'submit_issue', state: STATE.ISSUE_VALID,
            seq: 0, group_id: 'g0', dispatchable: 1, batch_id: null,
        });
        const r = await item.planItemActions(pool, { itemId: 1, actions: ['close_ignore'] });
        expect(r.stage).toBe(STAGE.CLOSED);
    });
});

describe('anomaly_item · 阶段以现算为准，不信缓存列', () => {
    // ops_anomaly_item.stage 是 refreshStage 写进去的快照。只要有一条写动作的
    // 路径忘了调它（或数据被直接改过），列就停在旧值上，而页面完全按这个
    // stage 决定右栏渲染什么——于是出现"动作明明 queued、右栏一个按钮都没有"。
    // 详情接口因此改为每次现算。这里钉住"两个来源不一致时以现算为准"。
    test('列里写着 review_pending_diagnosed、实际有 queued 动作 → 现算 queued', () => {
        const stale = 'review_pending_diagnosed';
        const stored = {
            process_state: 'pending',
            diagnose_state: 'settled',
            stage: stale,
        };
        const actions = [
            { action: 'submit_issue', state: 'queued', seq: 0 },
            { action: 'submit_exp', state: 'queued', seq: 1 },
        ];
        const derived = ia.deriveStage({
            actions,
            diagnoseState: stored.diagnose_state,
            processState: stored.process_state,
        });
        expect(derived).toBe('queued');
        expect(derived).not.toBe(stored.stage);
    });

    test('动作全撤完 → 现算退回诊断后待审核，与列里旧值一致时不该误判', () => {
        const actions = [
            { action: 'submit_issue', state: 'cancelled', seq: 0 },
        ];
        expect(ia.deriveStage({
            actions,
            diagnoseState: 'settled',
            processState: 'pending',
        })).toBe('review_pending_diagnosed');
    });
});

describe('anomaly_item · closeMany（批量直接关闭）', () => {
    test('待处理的条目落 close_ignore、闭环 invalid、审核行收掉', async () => {
        const pool = makePool({
            items: [
                seedItem({ id: 1, anomaly_id: 10 }),
                seedItem({ id: 2, anomaly_id: 11, stage: STAGE.REVIEW_PENDING_DIAGNOSED, diagnose_state: 'settled' }),
            ],
        });
        const r = await item.closeMany(pool, {
            resultId: 'r1', anomalyIds: [10, 11], note: '人工批量关闭', by: 'u1',
        });
        expect(r.ok).toBe(true);
        expect(r.closed.map(c => c.anomaly_id)).toEqual([10, 11]);
        expect(r.failed).toEqual([]);
        expect(pool.items.map(i => i.stage)).toEqual([STAGE.CLOSED, STAGE.CLOSED]);
        expect(pool.actions.filter(a => a.action === 'close_ignore').map(a => a.state))
            .toEqual([STATE.IGNORED, STATE.IGNORED]);
        // 闭环原因必须是"不是问题"，不是已提单/已沉淀
        expect(pool.lifecycleCloses.map(c => c.reason)).toEqual(['invalid', 'invalid']);
        expect(pool.reviewSupersedes.map(s => s.anomalyId)).toEqual([10, 11]);
    });

    test('执行机已在跑的条目拒绝关闭，其余照常关（不整批回滚）', async () => {
        const pool = makePool({
            items: [
                seedItem({ id: 1, anomaly_id: 10 }),
                seedItem({ id: 2, anomaly_id: 11, stage: STAGE.AI_PROCESSING, diagnose_state: 'settled' }),
            ],
            actions: [{
                id: 400, item_id: 2, action: 'diagnose', state: STATE.RUNNING,
                seq: 0, group_id: 'g0', dispatchable: 1, batch_id: null,
            }],
        });
        const r = await item.closeMany(pool, { resultId: 'r1', anomalyIds: [10, 11] });
        expect(r.ok).toBe(true);
        expect(r.closed.map(c => c.anomaly_id)).toEqual([10]);
        expect(r.failed).toHaveLength(1);
        expect(r.failed[0]).toMatchObject({ anomaly_id: 11, code: 'IN_FLIGHT' });
        // 正在跑的那条不能被偷偷落 ignored
        expect(pool.actions.filter(a => a.action === 'close_ignore').map(a => a.item_id)).toEqual([1]);
        expect(pool.items.find(i => i.id === 2).stage).toBe(STAGE.AI_PROCESSING);
    });

    test('已闭环、无需处理、不存在的条目逐条返回原因', async () => {
        const pool = makePool({
            items: [
                seedItem({ id: 1, anomaly_id: 10, stage: STAGE.CLOSED }),
                seedItem({ id: 2, anomaly_id: 11, process_state: 'none_needed', stage: STAGE.NO_REVIEW }),
            ],
            // 阶段是现算的：已闭环要有终态动作，光靠 stage 快照不算数
            actions: [{
                id: 400, item_id: 1, action: 'close_ignore', state: STATE.IGNORED,
                seq: 0, group_id: 'g0', dispatchable: 0, batch_id: null,
            }],
        });
        const r = await item.closeMany(pool, { resultId: 'r1', anomalyIds: [10, 11, 12] });
        expect(r.closed).toEqual([]);
        expect(r.failed).toEqual([
            expect.objectContaining({ anomaly_id: 10, code: 'ALREADY_CLOSED' }),
            expect.objectContaining({ anomaly_id: 11, code: 'IN_FLIGHT' }),
            expect.objectContaining({ anomaly_id: 12, code: 'NOT_FOUND' }),
        ]);
        // 只有种下去的那条 ignored，没有新增动作
        expect(pool.actions).toHaveLength(1);
    });

    test('待人工处理（no_review + manual_processing）允许直接关闭，普通 no_review 仍拒绝', async () => {
        const pool = makePool({
            items: [
                seedItem({ id: 1, anomaly_id: 10, process_state: 'none_needed',
                    stage: STAGE.NO_REVIEW, verdict: 'manual_processing' }),
                // 同为 no_review，但经验库已定性"不用人管" → 不能拿来当待办关
                seedItem({ id: 2, anomaly_id: 11, process_state: 'none_needed',
                    stage: STAGE.NO_REVIEW, verdict: 'known_non_bug' }),
            ],
        });
        const r = await item.closeMany(pool, { resultId: 'r1', anomalyIds: [10, 11] });
        expect(r.closed.map(c => c.anomaly_id)).toEqual([10]);
        expect(r.failed).toEqual([
            expect.objectContaining({ anomaly_id: 11, code: 'IN_FLIGHT' }),
        ]);
        expect(pool.actions.filter(a => a.action === 'close_ignore').map(a => a.item_id)).toEqual([1]);
        expect(pool.items.find(i => i.id === 1).stage).toBe(STAGE.CLOSED);
        expect(pool.lifecycleCloses.map(c => c.reason)).toEqual(['invalid']);
    });

    test('参数校验：空列表 / 超过上限直接拒绝，不碰库', async () => {
        const pool = makePool({ items: [seedItem()] });
        expect((await item.closeMany(pool, { resultId: 'r1', anomalyIds: [] })).code)
            .toBe('NO_ANOMALIES');
        const many = Array.from({ length: 201 }, (_, i) => i + 1);
        expect((await item.closeMany(pool, { resultId: 'r1', anomalyIds: many })).code)
            .toBe('TOO_MANY');
        expect(pool.items[0].stage).toBe(STAGE.REVIEW_PENDING_UNDIAGNOSED);
    });
});
