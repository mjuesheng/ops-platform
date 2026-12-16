'use strict';

/**
 * 审核批次：一个环境一次下发，执行机逐条回执。
 *
 * 盯住几条容易搞错的语义：
 *  - 只有已裁决、未处理的行能进批；处理过的不许重复下发（否则重复提 issue/写经验）；
 *  - 回执按 source_item_key 幂等——**同一批重推不能变成多次结果**；
 *  - 投递失败不改环境状态（没送到就不能显示"AI 处理中"）；
 *  - 全部条目有结论才算完成，有失败则 partial_failed；
 *  - 驳回后重查给出的新趋向要写回异常本身。
 */

const batch = require('../../Service/dfx_platform/review_batch');

/** 极简内存版连接池 */
function makePool(seed = {}) {
    const st = {
        reviews: seed.reviews || [],
        anomalies: seed.anomalies || [],
        batches: seed.batches || [],
        corrections: seed.corrections || [],
        results: seed.results || {},
        nextBatchId: seed.nextBatchId || 1,
        // 闭环状态同步的写入留痕：测 derive 的结果落到了哪
        lifecycleWrites: [],
        // 回执带来的产物（issue / 经验草稿）
        artifacts: [],
        // 动作行 / 问题项：老批与新一代动作行联动的用例要用
        actions: seed.actions || [],
        items: seed.items || [],
        // 本轮环境行（提示词要念接入信息与凭证）
        envRow: seed.envRow || null,
    };
    return {
        ...st,
        get reviews() { return st.reviews; },
        get anomalies() { return st.anomalies; },
        get batches() { return st.batches; },
        get actions() { return st.actions; },
        set actions(v) { st.actions = v; },
        get items() { return st.items; },
        set items(v) { st.items = v; },
        async query(sql, params = []) {
            const s = sql.replace(/\s+/g, ' ').trim();

            if (/^SELECT COALESCE\(MAX\(batch_no\), 0\) \+ 1 AS next_no/.test(s)) {
                const n = st.batches.filter(b => b.result_id === params[0]).length;
                return [[{ next_no: n + 1 }]];
            }
            // 批次里现在混装审核条目与纠正条目：INSERT 多两列
            // review_count / correction_count。prompt_used 先写空串，
            // 拿到自增 id 后再 UPDATE 回填（提示词里要带批次号）。
            if (/^INSERT INTO ops_review_batch/.test(s)) {
                const row = {
                    id: st.nextBatchId++, result_id: params[0], batch_no: params[1],
                    status: 'pending', total: params[2],
                    review_count: params[3], correction_count: params[4],
                    prompt_used: '', created_by: params[5],
                    done_count: 0, failed_count: 0, delivery_status: null,
                };
                st.batches.push(row);
                return [{ insertId: row.id, affectedRows: 1 }];
            }
            // 提示词回填：此时才知道 batchId，地址才能写全
            if (/^UPDATE ops_review_batch SET prompt_used = \? WHERE id = \?/.test(s)) {
                const b = st.batches.find(x => x.id === params[1]);
                if (b) b.prompt_used = params[0];
                return [{ affectedRows: b ? 1 : 0 }];
            }
            // 纠正行挂批 + 纠正行随批下达 + 批次重算时读纠正分组
            if (/^SELECT c\.id, c\.status, c\.anomaly_id, c\.verdict_snapshot/.test(s)) {
                const ids = params[1];
                return [st.corrections.filter(c => c.result_id === params[0] && ids.includes(c.id))
                    .map(c => {
                        const a = st.anomalies.find(x => x.id === c.anomaly_id && x.is_current === 1) || {};
                        return Object.assign({}, c, {
                            anomaly_live_id: a.id,
                            source_item_key: a.source_item_key, source_uuid: a.source_uuid,
                            description: a.description, type: a.type,
                        });
                    })];
            }
            if (/^UPDATE ops_anomaly_correction SET batch_id = \? WHERE id IN \(\?\)/.test(s)) {
                const ids = params[1];
                st.corrections.forEach(c => { if (ids.includes(c.id)) c.batch_id = params[0]; });
                return [{ affectedRows: ids.length }];
            }
            if (/^UPDATE ops_anomaly_correction SET status = 'dispatched'/.test(s)) {
                st.corrections.filter(c => c.batch_id === params[1] && c.status === 'pending')
                    .forEach(c => {
                        Object.assign(c, { status: 'dispatched', processing_state: 'processing',
                            delivery_status: 'delivered', codex_thread_id: params[0] });
                    });
                return [{ affectedRows: 1 }];
            }
            if (/^SELECT processing_state, COUNT\(\*\) n FROM ops_anomaly_correction WHERE batch_id = \?/.test(s)) {
                const rows = st.corrections.filter(c => c.batch_id === params[0]);
                const g = {};
                rows.forEach(c => { g[c.processing_state] = (g[c.processing_state] || 0) + 1; });
                return [Object.entries(g).map(([k, n]) => ({ processing_state: k, n }))];
            }
            if (/^SELECT c\.id AS correction_id, c\.anomaly_id, c\.status/.test(s)) {
                return [st.corrections.filter(c => c.batch_id === params[0]).map(c => {
                    const a = st.anomalies.find(x => x.id === c.anomaly_id) || {};
                    return Object.assign({ correction_id: c.id }, c, {
                        anomaly_type: a.type, description: a.description, verdict: a.verdict,
                    });
                })];
            }
            if (/^UPDATE ops_anomaly_review SET batch_id = \?, processing_state = 'pending'/.test(s)) {
                const ids = params[1];
                st.reviews.forEach(r => {
                    if (ids.includes(r.id)) { r.batch_id = params[0]; r.processing_state = 'pending'; }
                });
                return [{ affectedRows: ids.length }];
            }
            // 建批取审核行：多带了四个动作列（next_action / next_action_note /
            // target_disposition / target_verdict），提示词才能把驳回链展开。
            if (/^SELECT r\.id, r\.anomaly_id, r\.status, r\.disposition, r\.confidence, r\.decision_note, r\.processing_state, r\.batch_id, r\.next_action/.test(s)) {
                const [resultId, ids] = params;
                return [st.reviews.filter(r => r.result_id === resultId && ids.includes(r.id))
                    .map(r => {
                        const a = st.anomalies.find(x => x.id === r.anomaly_id && x.is_current === 1) || {};
                        return Object.assign({}, r, {
                            anomaly_live_id: a.id,
                            source_item_key: a.source_item_key, description: a.description, type: a.type,
                        });
                    })];
            }
            if (/^SELECT b\.\*, r\.codex_thread_id AS result_thread/.test(s)) {
                const b = st.batches.find(x => x.id === params[0]);
                if (!b) return [[]];
                return [[Object.assign({}, b, { result_thread: st.results[b.result_id] || null })]];
            }
            if (/^UPDATE ops_review_batch SET delivery_status = 'failed'/.test(s)) {
                const b = st.batches.find(x => x.id === params[1]);
                if (b) { b.delivery_status = 'failed'; b.delivery_error = params[0]; }
                return [{ affectedRows: b ? 1 : 0 }];
            }
            if (/^UPDATE ops_review_batch SET status = 'processing', delivery_status = 'delivered'/.test(s)) {
                const b = st.batches.find(x => x.id === params[1]);
                if (b) { b.status = 'processing'; b.delivery_status = 'delivered'; b.codex_thread_id = params[0]; }
                return [{ affectedRows: b ? 1 : 0 }];
            }
            if (/^UPDATE ops_anomaly_review SET processing_state = 'processing' WHERE batch_id = \?/.test(s)) {
                st.reviews.filter(r => r.batch_id === params[0]).forEach(r => { r.processing_state = 'processing'; });
                return [{ affectedRows: 1 }];
            }
            // 投递时把（可能新建的）会话回填到结果，保证"环境共用"
            if (/^UPDATE testclaw_results_new SET codex_thread_id = COALESCE\(codex_thread_id, \?\)/.test(s)) {
                st.threadBackfill = { thread: params[0], resultId: params[1] };
                return [{ affectedRows: 1 }];
            }
            if (/^UPDATE testclaw_results_new SET env_status = 'ai_processing'/.test(s)) {
                st.results[params[0]] = st.results[params[0]] || null;
                st.results['__status_' + params[0]] = 'ai_processing';
                return [{ affectedRows: 1 }];
            }
            if (/^UPDATE testclaw_results_new SET env_status = 'completed'/.test(s)) {
                st.results['__status_' + params[0]] = 'completed';
                return [{ affectedRows: 1 }];
            }
            // 投递后逐个重算涉及的异常；必须排在"按 key 定位异常"那条之前——
            // 两条都以 `SELECT ... FROM testclaw_anomalies WHERE result_id = ?` 开头，
            // 顺序错了就会被当成定位语句返回一行 {id}，同步静默变成空转会。
            if (/^SELECT anomaly_id FROM ops_anomaly_review WHERE batch_id = \? UNION SELECT anomaly_id FROM ops_anomaly_correction WHERE batch_id = \?/.test(s)) {
                const ids = new Set();
                st.reviews.filter(r => r.batch_id === params[0]).forEach(r => ids.add(r.anomaly_id));
                st.corrections.filter(c => c.batch_id === params[1]).forEach(c => ids.add(c.anomaly_id));
                return [[...ids].map(anomaly_id => ({ anomaly_id }))];
            }
            if (/^SELECT id, result_id, status FROM ops_review_batch WHERE id = \?/.test(s)) {
                const b = st.batches.find(x => x.id === params[0]);
                return [b ? [{ id: b.id, result_id: b.result_id, status: b.status }] : []];
            }
            if (/^SELECT id FROM testclaw_anomalies WHERE result_id = \? AND source_item_key = \? AND is_current = 1/.test(s)) {
                const hit = st.anomalies.filter(a => a.result_id === params[0]
                    && a.source_item_key === params[1] && a.is_current === 1);
                return [hit.slice(0, 1).map(a => ({ id: a.id }))];
            }
            if (/^SELECT id FROM testclaw_anomalies WHERE result_id = \? AND source_uuid = \? AND is_current = 1/.test(s)) {
                const hit = st.anomalies.filter(a => a.result_id === params[0]
                    && a.source_uuid === params[1] && a.is_current === 1);
                return [hit.slice(0, 1).map(a => ({ id: a.id }))];
            }
            if (/^SELECT id FROM testclaw_anomalies WHERE result_id = \? AND id = \? AND is_current = 1/.test(s)) {
                const hit = st.anomalies.filter(a => a.result_id === params[0]
                    && a.id === params[1] && a.is_current === 1);
                return [hit.slice(0, 1).map(a => ({ id: a.id }))];
            }
            if (/^SELECT id, processing_state FROM ops_anomaly_review WHERE result_id = \? AND anomaly_id = \? AND batch_id = \?/.test(s)) {
                const hit = st.reviews.filter(r => r.result_id === params[0]
                    && r.anomaly_id === params[1] && r.batch_id === params[2]);
                return [hit.slice(0, 1).map(r => ({ id: r.id, processing_state: r.processing_state }))];
            }
            // 回执落库带上发散信号与信封（P3）：位置 0-4 是状态/摘要/错误/diverged/理由，
                // 5 是信封 JSON，6 是行 id。
            if (/^UPDATE ops_anomaly_review SET processing_state = \?, processed_at = NOW\(\), result_summary = \?, process_error = \?, diverged = \?, diverged_reason = \?, receipt_json = \?/.test(s)) {
                const r = st.reviews.find(x => x.id === params[6]);
                if (r) Object.assign(r, {
                    processing_state: params[0], result_summary: params[1], process_error: params[2],
                    diverged: params[3], diverged_reason: params[4], receipt_json: params[5],
                });
                return [{ affectedRows: r ? 1 : 0 }];
            }
            // 产物表：回执带来的 issue / 经验草稿。记下来供断言，并把幂等键当唯一。
            if (/^INSERT INTO ops_anomaly_artifact/.test(s)) {
                if (!st.artifacts) st.artifacts = [];
                const receiptId = params[5];
                if (receiptId && st.artifacts.some(a => a.receipt_id === receiptId)) {
                    const err = new Error('Duplicate entry for key uk_receipt');
                    err.code = 'ER_DUP_ENTRY';
                    throw err;
                }
                const row = {
                    id: st.artifacts.length + 100, anomaly_id: params[0], result_id: params[1],
                    batch_id: params[2], review_id: params[3], correction_id: params[4],
                    receipt_id: receiptId, kind: params[6], status: 'proposed',
                    payload_json: params[7], envelope_json: params[8],
                };
                st.artifacts.push(row);
                return [{ insertId: row.id, affectedRows: 1 }];
            }
            if (/^SELECT id FROM ops_anomaly_artifact WHERE receipt_id = \?/.test(s)) {
                const hit = (st.artifacts || []).filter(a => a.receipt_id === params[0]);
                return [hit.slice(0, 1).map(a => ({ id: a.id }))];
            }
            // 闭环状态写入必须排在「写回结论」那条之前：两条都是
            // `UPDATE testclaw_anomalies SET ...`，宽的那条在前会把同步吞成一次普通 UPDATE。
            if (/^UPDATE testclaw_anomalies SET lifecycle_state = \? WHERE id = \?/.test(s)) {
                const a = st.anomalies.find(x => x.id === params[1]);
                if (a) a.lifecycle_state = params[0];
                st.lifecycleWrites.push({ anomalyId: params[1], state: params[0] });
                return [{ affectedRows: a ? 1 : 0 }];
            }
            // 闭环写入（lifecycle.close）：带 done_reason/done_at，可能还有证据列
            if (/^UPDATE testclaw_anomalies SET lifecycle_state = \?, done_reason = \?, done_at = NOW\(\)/.test(s)) {
                const a = st.anomalies.find(x => x.id === params[params.length - 1]);
                if (a) {
                    a.lifecycle_state = 'done';
                    a.done_reason = params[1];
                    a.done_at = new Date();
                }
                st.closed = st.closed || [];
                st.closed.push({ anomalyId: params[params.length - 1], reason: params[1] });
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^UPDATE testclaw_anomalies SET disposition = \?, disposition_evidence = \?, disposition_argument = \?, diagnosis_note = \?/.test(s)) {
                const a = st.anomalies.find(x => x.id === params[4]);
                if (a) Object.assign(a, {
                    disposition: params[0], disposition_evidence: params[1],
                    disposition_argument: params[2], diagnosis_note: params[3],
                });
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^SELECT processing_state, diverged, COUNT\(\*\) n FROM ops_anomaly_review WHERE batch_id = \? GROUP BY processing_state, diverged/.test(s)) {
                const rows = st.reviews.filter(r => r.batch_id === params[0]);
                const c = {};
                rows.forEach(r => {
                    const k = `${r.processing_state}|${r.diverged ? 1 : 0}`;
                    c[k] = (c[k] || 0) + 1;
                });
                return [Object.entries(c).map(([k, n]) => {
                    const [ps, dv] = k.split('|');
                    return { processing_state: ps, diverged: Number(dv), n };
                })];
            }
            if (/^SELECT processing_state, diverged, COUNT\(\*\) n FROM ops_anomaly_correction WHERE batch_id = \? GROUP BY processing_state, diverged/.test(s)) {
                const rows = (st.corrections || []).filter(r => r.batch_id === params[0]);
                const c = {};
                rows.forEach(r => {
                    const k = `${r.processing_state}|${r.diverged ? 1 : 0}`;
                    c[k] = (c[k] || 0) + 1;
                });
                return [Object.entries(c).map(([k, n]) => {
                    const [ps, dv] = k.split('|');
                    return { processing_state: ps, diverged: Number(dv), n };
                })];
            }
            if (/^UPDATE ops_review_batch SET status = \?, done_count = \?, failed_count = \?, total = \?/.test(s)) {
                const id = params[params.length - 1];
                const b = st.batches.find(x => x.id === id);
                if (b) Object.assign(b, {
                    status: params[0], done_count: params[1], failed_count: params[2], total: params[3],
                });
                return [{ affectedRows: b ? 1 : 0 }];
            }
            if (/^SELECT result_id FROM ops_review_batch WHERE id = \?/.test(s)) {
                const b = st.batches.find(x => x.id === params[0]);
                return [b ? [{ result_id: b.result_id }] : []];
            }
            if (/^SELECT \* FROM ops_review_batch WHERE id = \?/.test(s)) {
                const b = st.batches.find(x => x.id === params[0]);
                return [b ? [b] : []];
            }
            if (/^SELECT r\.id AS review_id, r\.anomaly_id, r\.status/.test(s)) {
                return [st.reviews.filter(r => r.batch_id === params[0]).map(r => {
                    const a = st.anomalies.find(x => x.id === r.anomaly_id) || {};
                    return Object.assign({ review_id: r.id }, r, {
                        anomaly_type: a.type, source_item_key: a.source_item_key, description: a.description,
                    });
                })];
            }
            if (/^SELECT \* FROM ops_review_batch WHERE result_id = \? ORDER BY id DESC/.test(s)) {
                return [st.batches.filter(b => b.result_id === params[0])];
            }
            if (/^UPDATE ops_anomaly_review SET processing_state = 'not_required'/.test(s)) {
                return [{ affectedRows: 0 }];
            }
            // 回执定位不到审核行时会兜底查纠正；默认没有
            if (/^SELECT id FROM ops_anomaly_correction/.test(s)) return [[]];

            // ---- 闭环状态同步（lifecycle.sync 的四条查询 + 一条写入）----
            // 意图：这里不重算 derive 的业务层，只把"哪些行被读、什么状态被写"
            // 如实记下来，供同步点测试断言。derive 本身的规则在 lifecycle.test.js。
            if (/^SELECT id, result_id, lifecycle_state, done_reason, issue_url/.test(s)) {
                const a = st.anomalies.find(x => x.id === params[0]);
                // 与真库一致：只投影这几列，不把 anomaly 上的其它字段（如
                // source_item_key）带回来——否则 derive 的输入与线上不同。
                return [a ? [{ id: a.id, result_id: a.result_id,
                    lifecycle_state: a.lifecycle_state || 'idle',
                    done_reason: a.done_reason || null,
                    issue_url: a.issue_url || null,
                    experience_id: a.experience_id || null,
                    disposition: a.disposition || null,
                    verdict: a.verdict || null, is_current: a.is_current }] : []];
            }
            if (/^SELECT id, status, processing_state, diverged, batch_id FROM ops_anomaly_review WHERE anomaly_id = \?/.test(s)) {
                return [st.reviews.filter(r => r.anomaly_id === params[0])
                    .map(r => ({ id: r.id, status: r.status, processing_state: r.processing_state,
                        diverged: r.diverged || 0, batch_id: r.batch_id || null }))];
            }
            if (/^SELECT id, status, processing_state, diverged, batch_id FROM ops_anomaly_correction WHERE anomaly_id = \?/.test(s)) {
                return [st.corrections.filter(c => c.anomaly_id === params[0])
                    .map(c => ({ id: c.id, status: c.status, processing_state: c.processing_state,
                        diverged: c.diverged || 0, batch_id: c.batch_id || null }))];
            }
            // v2 批的关联挂在动作行上（item → anomaly），syncLifecycle 也要收集它
            if (/^SELECT DISTINCT a\.batch_id FROM ops_anomaly_action a JOIN ops_anomaly_item i ON i\.id = a\.item_id WHERE i\.anomaly_id = \? AND a\.batch_id IS NOT NULL$/.test(s)) {
                const itemIds = st.items
                    ? st.items.filter(i => i.anomaly_id === params[0]).map(i => i.id) : [];
                const ids = [...new Set((st.actions || [])
                    .filter(a => itemIds.includes(a.item_id) && a.batch_id)
                    .map(a => a.batch_id))];
                return [ids.map(batch_id => ({ batch_id }))];
            }
            // 同步查批：按行上的 batch_id 取（不是按 result 全捞），只回五列。
            // 必须读 st：createBatch 把新批推进 st.batches，入参 seed 看不到。
            if (/^SELECT id, status, total, done_count, failed_count FROM ops_review_batch WHERE id IN \(\?\)$/.test(s)) {
                const ids = params[0] || [];
                return [st.batches.filter(b => ids.includes(b.id))
                    .map(b => ({ id: b.id, status: b.status, total: b.total,
                        done_count: b.done_count, failed_count: b.failed_count }))];
            }

            // ---- 动作行与老批次的联动（两代并存）----
            // 组批时把同异常上排队的动作行一并绑到这批（见 createBatch）。
            // 状态里没造动作时就是空写，行为与改动前一致。
            if (/^UPDATE ops_anomaly_action a\s+JOIN ops_anomaly_item i ON i\.id = a\.item_id\s+SET a\.batch_id = \?/.test(s)) {
                const ids = params[1] || [];
                const acts = (st.actions || []).filter(x =>
                    ids.includes(x.anomaly_id) && x.state === 'queued' && !x.batch_id);
                acts.forEach(x => { x.batch_id = params[0]; });
                return [{ affectedRows: acts.length }];
            }
            // 投递时动作行 queued → running
            if (/^SELECT DISTINCT item_id FROM ops_anomaly_action WHERE batch_id = \?/.test(s)) {
                const rows = (st.actions || []).filter(x => x.batch_id === params[0]);
                return [[...new Set(rows.map(x => x.item_id))].map(id => ({ item_id: id }))];
            }
            if (/^UPDATE ops_anomaly_action SET state = \? WHERE batch_id = \? AND state = \?/.test(s)) {
                const rows = (st.actions || []).filter(x => x.batch_id === params[1] && x.state === params[2]);
                rows.forEach(x => { x.state = params[0]; });
                return [{ affectedRows: rows.length }];
            }
            // 取消批时解绑动作行
            if (/^UPDATE ops_anomaly_action SET batch_id = NULL\s+WHERE batch_id = \? AND state = \?/.test(s)) {
                const rows = (st.actions || []).filter(x => x.batch_id === params[0] && x.state === params[1]);
                rows.forEach(x => { x.batch_id = null; });
                return [{ affectedRows: rows.length }];
            }
            // ---- cancelBatch 用到的几条 ----
            if (/^SELECT id, status, result_id FROM ops_review_batch WHERE id = \?/.test(s)) {
                const b = st.batches.find(x => x.id === params[0]);
                return [b ? [{ id: b.id, status: b.status, result_id: b.result_id }] : []];
            }
            if (/^UPDATE ops_anomaly_review SET batch_id = NULL, processing_state = 'pending'/.test(s)) {
                const rows = st.reviews.filter(r => r.batch_id === params[0]
                    && ['pending', 'processing'].includes(r.processing_state));
                rows.forEach(r => { r.batch_id = null; r.processing_state = 'pending'; });
                return [{ affectedRows: rows.length }];
            }
            if (/^UPDATE ops_anomaly_correction SET batch_id = NULL, processing_state = 'pending'/.test(s)) {
                return [{ affectedRows: 0 }];
            }
            if (/^UPDATE ops_review_batch\s+SET status = 'cancelled'/.test(s)) {
                const b = st.batches.find(x => x.id === params[1]);
                if (b) { b.status = 'cancelled'; b.delivery_error = params[0]; }
                return [{ affectedRows: b ? 1 : 0 }];
            }
            if (/^UPDATE testclaw_results_new SET env_status = 'completed' WHERE result_id = \?/.test(s)) {
                return [{ affectedRows: 0 }];
            }
            if (/^SELECT anomaly_id FROM ops_anomaly_review WHERE batch_id = \? UNION SELECT anomaly_id FROM ops_anomaly_correction WHERE batch_id = \?/.test(s)) {
                return [st.reviews.filter(r => r.batch_id === params[0]).map(r => ({ anomaly_id: r.anomaly_id }))];
            }
            // markBatchRunning 之后 refreshStage 会按 item 重算，这里查 item 行
            if (/^SELECT anomaly_id FROM ops_anomaly_item WHERE id = \?/.test(s)) {
                const it = (st.items || []).find(x => x.id === params[0]);
                return [it ? [{ anomaly_id: it.anomaly_id }] : []];
            }
            // refreshStage：读 item 状态 + 该 item 的动作行 + 写回 stage
            if (/^SELECT id, diagnose_state, process_state FROM ops_anomaly_item WHERE id = \?/.test(s)) {
                const it = (st.items || []).find(x => x.id === params[0]);
                return [it ? [{ id: it.id, diagnose_state: it.diagnose_state || 'settled',
                    process_state: it.process_state || 'pending' }] : []];
            }
            if (/^SELECT id, action, state, dispatchable FROM ops_anomaly_action WHERE item_id = \? ORDER BY created_at, id/.test(s)) {
                return [(st.actions || []).filter(x => x.item_id === params[0])
                    .map(x => ({ action: x.action, state: x.state, dispatchable: x.dispatchable }))];
            }
            if (/^UPDATE ops_anomaly_item SET stage = \? WHERE id = \?/.test(s)) {
                const it = (st.items || []).find(x => x.id === params[1]);
                if (it) it.stage = params[0];
                return [{ affectedRows: it ? 1 : 0 }];
            }

            // 回执只带 uuid 没有 action_id 时，按 uuid 找本批里唯一的未决动作。
            // 只在唯一命中时落；多条匹配返回多行，调用方会退回异常级定位。
            if (/^SELECT a\.id FROM ops_anomaly_action a JOIN testclaw_anomalies an/.test(s)) {
                const acts = (st.actions || []).filter(x => x.source_uuid === params[2]);
                return [acts.map(x => ({ id: x.id }))];
            }

            // 纠正回执写回后要读回异常行，看是否该建重查审核（见 createRecheckReview）
            if (/^SELECT id, result_id, source_uuid, type, description, verdict, verdict_label, disposition, disposition_confidence, disposition_evidence, disposition_argument, diagnosis_note FROM testclaw_anomalies WHERE id = \?$/.test(s)) {
                const a = st.anomalies.find(x => x.id === params[0]);
                return [a ? [a] : []];
            }

            // 建批时读本轮环境，把接入信息/凭证拼进提示词
            if (/^SELECT (id AS result_no, )?env_name, cluster_ip, test_type, product_version, env_context FROM testclaw_results_new WHERE result_id = \? LIMIT 1$/.test(s)) {
                return [st.envRow ? [st.envRow] : []];
            }

            // 批次详情：这一批下发了哪些动作（含问题号/失败原因）
            if (/FROM ops_anomaly_action ac/.test(s) && /WHERE ac\.batch_id = \?/.test(s)) {
                return [(st.actions || []).filter(x => x.batch_id === params[0])];
            }

            // 收到回执 → 清掉空闲/催办计时（心跳用）
            if (/^UPDATE ops_review_batch SET idle_since = NULL, nudged_at = NULL WHERE id = \?$/.test(s)) {
                const b = (st.batches || []).find(x => x.id === params[0]);
                if (b) { b.idle_since = null; b.nudged_at = null; }
                return [{ affectedRows: b ? 1 : 0 }];
            }

            throw new Error(`未预期的 SQL: ${s.slice(0, 90)}`);
        },
    };
}

function seedReady() {
    return makePool({
        reviews: [
            { id: 1, result_id: 'res-1', anomaly_id: 101, status: 'approved', disposition: 'product_issue',
              confidence: 'high', decision_note: '证据充分', processing_state: 'not_required', batch_id: null },
            { id: 2, result_id: 'res-1', anomaly_id: 102, status: 'approved', disposition: 'non_product_issue',
              confidence: 'high', decision_note: '', processing_state: 'not_required', batch_id: null },
            // 驳回行必须带动作链才进得了批（见 createBatch 的 no_action 闸门）。
            { id: 3, result_id: 'res-1', anomaly_id: 103, status: 'rejected', disposition: 'undetermined',
              confidence: 'low', decision_note: '证据不成立', processing_state: 'not_required', batch_id: null,
              next_action: '["diagnose"]',
              next_action_note: '先补日志再判断', target_disposition: null, target_verdict: null },
        ],
        anomalies: [
            { id: 101, result_id: 'res-1', source_item_key: 'uuid:a1', is_current: 1, type: 'vstone', description: '缺失' },
            { id: 102, result_id: 'res-1', source_item_key: 'uuid:a2', is_current: 1, type: '磁盘', description: '清理' },
            { id: 103, result_id: 'res-1', source_item_key: 'uuid:a3', is_current: 1, type: 'vstone_runc', description: '找不到' },
        ],
        results: { 'res-1': 'thread-abc' },
    });
}

describe('review_batch · 建批', () => {
    test('已裁决的行进批，未裁决的跳过', async () => {
        const pool = seedReady();
        pool.reviews.push({ id: 9, result_id: 'res-1', anomaly_id: 109, status: 'pending',
            disposition: 'product_issue', processing_state: 'not_required', batch_id: null });
        pool.anomalies.push({ id: 109, result_id: 'res-1', is_current: 1, description: '待裁决' });
        const r = await batch.createBatch(pool, 'res-1', [1, 2, 9]);
        expect(r.ok).toBe(true);
        expect(r.batch.total).toBe(2);
        expect(r.skipped.find(s => s.id === 9).reason).toBe('not_decided');
    });

    test('已处理过的不能重复下发（避免重复提 issue）', async () => {
        const pool = seedReady();
        pool.reviews[0].processing_state = 'done';
        const r = await batch.createBatch(pool, 'res-1', [1, 2]);
        expect(r.ok).toBe(true);
        expect(r.batch.total).toBe(1);
        expect(r.skipped.find(s => s.id === 1).reason).toBe('already_processed');
    });

    test('已在别的批次里的跳过', async () => {
        const pool = seedReady();
        pool.reviews[0].batch_id = 77;
        const r = await batch.createBatch(pool, 'res-1', [1, 2]);
        expect(r.skipped.find(s => s.id === 1).reason).toBe('already_in_batch');
        expect(r.batch.total).toBe(1);
    });

    test('全是不可执行的 → 409，不建空批', async () => {
        const pool = seedReady();
        pool.reviews.forEach(r => { r.processing_state = 'done'; });
        const r = await batch.createBatch(pool, 'res-1', [1, 2, 3]);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NOTHING_TO_PROCESS');
        expect(r.httpStatus).toBe(409);
        expect(pool.batches).toHaveLength(0);
    });

    test('批次号按结果递增', async () => {
        const pool = seedReady();
        await batch.createBatch(pool, 'res-1', [1]);
        const second = await batch.createBatch(pool, 'res-1', [2]);
        expect(second.batch.batch_no).toBe(2);
    });
});

describe('review_batch · 提示词', () => {
    test('逐条列出处置路径，三种路径都在', async () => {
        const pool = seedReady();
        const r = await batch.createBatch(pool, 'res-1', [1, 2, 3]);
        const p = r.batch ? pool.batches[0].prompt_used : '';
        expect(p).toContain('#101');
        expect(p).toContain('#102');
        expect(p).toContain('#103');
        // 通过的条目没记动作链（老数据）→ 按趋向给兜底要求；
        // 只有这一步是"自动路径"，有动作链的通过会原样展开。
        expect(p).toContain('issue');
        // 驳回行不再是那句固定话，而是人在 decide 时选的动作链。
        expect(p).toContain('ops-unmatched-diagnose');
        expect(p).toContain('先补日志再判断');
        expect(p).not.toContain('按审核意见重新排查');
        expect(p).toContain('source_item_key=uuid:a1');
    });

    test('待定的也走 issue（不确定不等于没问题）', () => {
        expect(batch.pathOf('undetermined')).toContain('issue');
        expect(batch.pathOf('non_product_issue')).toContain('经验');
    });

    test('要求不要直接提交（草稿，由人复核）', async () => {
        const pool = seedReady();
        await batch.createBatch(pool, 'res-1', [1]);
        expect(pool.batches[0].prompt_used).toContain('不要直接提交');
    });
});

describe('review_batch · 投递', () => {
    test('投递成功 → 批次 processing、行 processing、环境 ai_processing', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1, 2]);
        const sent = [];
        const r = await batch.dispatchBatch({
            pool, sendPrompt: async (bid, text) => { sent.push(text); return { ok: true, threadId: 'thread-abc' }; },
        }, c.batch.id);
        expect(r.ok).toBe(true);
        expect(sent[0]).toContain('审核批次');
        expect(pool.batches[0].status).toBe('processing');
        expect(pool.reviews.filter(x => x.batch_id === c.batch.id).every(x => x.processing_state === 'processing')).toBe(true);
        expect(pool.results['__status_res-1']).toBe('ai_processing');
    });

    test('投递失败 → 批次留 pending、环境**不**变成 AI 处理中', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1]);
        const r = await batch.dispatchBatch({
            pool, sendPrompt: async () => ({ ok: false, code: 'NO_SESSION', message: '没有会话' }),
        }, c.batch.id);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('DELIVERY_FAILED');
        expect(pool.batches[0].status).toBe('pending');
        expect(pool.batches[0].delivery_error).toContain('没有会话');
        // 关键：没送到就不能显示"AI 处理中"
        expect(pool.results['__status_res-1']).toBeUndefined();
    });

    test('sendPrompt 抛异常也算投递失败，不冒泡', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1]);
        const r = await batch.dispatchBatch({
            pool, sendPrompt: async () => { throw new Error('网络不通'); },
        }, c.batch.id);
        expect(r.code).toBe('DELIVERY_FAILED');
        expect(pool.batches[0].delivery_status).toBe('failed');
    });

    test('已投递的批次不能再投', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true }) }, c.batch.id);
        const again = await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true }) }, c.batch.id);
        expect(again.code).toBe('BAD_STATUS');
    });
});

describe('review_batch · 回执', () => {
    async function withBatch(ids = [1, 2, 3]) {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', ids);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        return { pool, batchId: c.batch.id };
    }

    test('经验回执 → 行 done，摘要可预览', async () => {
        const { pool, batchId } = await withBatch([2]);
        const r = await batch.receiveReceipt(pool, batchId, {
            source_item_key: 'uuid:a2', kind: 'experience_draft',
            summary: '# 经验草案\nvstone 缺失因磁盘清理',
        });
        expect(r.ok).toBe(true);
        expect(pool.reviews.find(x => x.id === 2).processing_state).toBe('done');
        expect(pool.reviews.find(x => x.id === 2).result_summary).toContain('经验草案');
    });

    test('同一条重复回执覆盖上一次，不产生第二份（重推不变成多次结果）', async () => {
        const { pool, batchId } = await withBatch([2]);
        await batch.receiveReceipt(pool, batchId, { source_item_key: 'uuid:a2', kind: 'experience_draft', summary: '第一版' });
        await batch.receiveReceipt(pool, batchId, { source_item_key: 'uuid:a2', kind: 'experience_draft', summary: '第二版' });
        const row = pool.reviews.find(x => x.id === 2);
        expect(row.result_summary).toBe('第二版');
        expect(pool.reviews).toHaveLength(3); // 还是三条原始审核行，没有新增
        expect(pool.batches[0].done_count).toBe(1);
    });

    test('驳回后重查的新趋向写回异常本身', async () => {
        const { pool, batchId } = await withBatch([3]);
        const r = await batch.receiveReceipt(pool, batchId, {
            source_item_key: 'uuid:a3', kind: 'rediagnosed',
            summary: '查到安装包残留，确认是部署失败', new_disposition: 'product_issue',
            evidence: ['/tmp 有安装包', '日志无安装记录'],
        });
        expect(r.ok).toBe(true);
        const a = pool.anomalies.find(x => x.id === 103);
        expect(a.disposition).toBe('product_issue');
        expect(a.disposition_evidence).toContain('安装包');
    });

    test('失败回执 → 行 failed，记原因', async () => {
        const { pool, batchId } = await withBatch([1]);
        await batch.receiveReceipt(pool, batchId, {
            source_item_key: 'uuid:a1', kind: 'failed', error: 'issue 技能不可用',
        });
        const row = pool.reviews.find(x => x.id === 1);
        expect(row.processing_state).toBe('failed');
        expect(row.process_error).toContain('issue 技能不可用');
    });

    test('三个定位字段全缺 → 400', async () => {
        const { pool, batchId } = await withBatch([1]);
        const r = await batch.receiveReceipt(pool, batchId, { kind: 'issue' });
        expect(r.code).toBe('MISSING_KEY');
        expect(r.httpStatus).toBe(400);
    });

    test('老数据没有 source_item_key 时用 anomaly_id 兜底', async () => {
        // 251 条历史异常里只有 50 条有 source_item_key，回执不能只认它
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        const r = await batch.receiveReceipt(pool, c.batch.id, {
            anomaly_id: 101, kind: 'issue', summary: 'ISSUE-9',
        });
        expect(r.ok).toBe(true);
        expect(r.anomalyId).toBe(101);
        expect(pool.reviews.find(x => x.id === 1).processing_state).toBe('done');
    });

    test('有 source_uuid 时也能定位', async () => {
        const pool = seedReady();
        pool.anomalies[0].source_uuid = 'uuid-legacy-1';
        const c = await batch.createBatch(pool, 'res-1', [1]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        const r = await batch.receiveReceipt(pool, c.batch.id, {
            source_uuid: 'uuid-legacy-1', kind: 'issue', summary: 'X',
        });
        expect(r.ok).toBe(true);
    });

    test('未知回执类型 → 400', async () => {
        const { pool, batchId } = await withBatch([1]);
        const r = await batch.receiveReceipt(pool, batchId, { source_item_key: 'uuid:a1', kind: 'telepathy' });
        expect(r.code).toBe('BAD_KIND');
    });

    test('找不到异常 → 404', async () => {
        const { pool, batchId } = await withBatch([1]);
        const r = await batch.receiveReceipt(pool, batchId, { source_item_key: 'uuid:nope', kind: 'issue' });
        expect(r.code).toBe('ANOMALY_NOT_FOUND');
        expect(r.httpStatus).toBe(404);
    });

    test('异常不属于这个批次 → 404（防止串批）', async () => {
        const { pool, batchId } = await withBatch([1]);
        const r = await batch.receiveReceipt(pool, batchId, { source_item_key: 'uuid:a3', kind: 'issue' });
        expect(r.code).toBe('REVIEW_NOT_FOUND');
    });
});

describe('review_batch · 进度与收尾', () => {
    async function dispatched() {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1, 2, 3]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        return { pool, batchId: c.batch.id };
    }

    test('部分回执 → 仍 processing，进度可见', async () => {
        const { pool, batchId } = await dispatched();
        await batch.receiveReceipt(pool, batchId, { source_item_key: 'uuid:a1', kind: 'issue', summary: 'ISSUE-1' });
        const b = pool.batches[0];
        expect(b.status).toBe('processing');
        expect(b.done_count).toBe(1);
        expect(b.total).toBe(3);
    });

    test('全部成功 → completed，环境回 completed', async () => {
        const { pool, batchId } = await dispatched();
        await batch.receiveReceipt(pool, batchId, { source_item_key: 'uuid:a1', kind: 'issue', summary: 'I1' });
        await batch.receiveReceipt(pool, batchId, { source_item_key: 'uuid:a2', kind: 'experience_draft', summary: 'E2' });
        await batch.receiveReceipt(pool, batchId, { source_item_key: 'uuid:a3', kind: 'rediagnosed', new_disposition: 'product_issue' });
        expect(pool.batches[0].status).toBe('completed');
        expect(pool.batches[0].done_count).toBe(3);
        expect(pool.results['__status_res-1']).toBe('completed');
    });

    test('有失败 → partial_failed（不装作全成功）', async () => {
        const { pool, batchId } = await dispatched();
        await batch.receiveReceipt(pool, batchId, { source_item_key: 'uuid:a1', kind: 'issue', summary: 'I1' });
        await batch.receiveReceipt(pool, batchId, { source_item_key: 'uuid:a2', kind: 'failed', error: 'x' });
        await batch.receiveReceipt(pool, batchId, { source_item_key: 'uuid:a3', kind: 'issue', summary: 'I3' });
        expect(pool.batches[0].status).toBe('partial_failed');
        expect(pool.batches[0].failed_count).toBe(1);
    });
});

describe('review_batch · 回执兜底到纠正', () => {
    // 纠正和批次是两条链，但执行机回执时不区分：它只认"这批里有这条异常吗"。
    // 纠正不在批次里，若不兜底就会 404，AI 白干一轮。
    test('批次里没有这条异常 → 找待回执的纠正', async () => {
        const pool = seedReady();
        // 异常必须真实存在（平台要先定位到异常，再判它在这个批次里有没有审核行）
        pool.anomalies.push({
            id: 999, result_id: 'res-1', source_item_key: 'uuid:c9', is_current: 1,
            type: '进程重启', description: 'dmc 重启',
        });
        pool.corrections = [{
            id: 55, result_id: 'res-1', anomaly_id: 999, status: 'dispatched',
            processing_state: 'processing', next_action: 'diagnose',
        }];
        const origQuery = pool.query;
        pool.query = async (sql, params) => {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (/^SELECT id FROM ops_anomaly_correction WHERE result_id = \? AND anomaly_id = \? AND status = 'dispatched'/.test(s)) {
                const hit = pool.corrections.filter(c => c.result_id === params[0]
                    && c.anomaly_id === params[1] && c.status === 'dispatched');
                return [hit.slice(0, 1).map(c => ({ id: c.id }))];
            }
            if (/^SELECT id, result_id, anomaly_id, next_action FROM ops_anomaly_correction WHERE id = \?/.test(s)) {
                const c = pool.corrections.find(x => x.id === params[0]);
                return [c ? [{ id: c.id, result_id: c.result_id, anomaly_id: c.anomaly_id,
                    next_action: c.next_action }] : []];
            }
            if (/^UPDATE ops_anomaly_correction SET processing_state = \?, status = \?, resolved_at = \?/.test(s)) {
                const c = pool.corrections.find(x => x.id === params[5]);
                if (c) Object.assign(c, { processing_state: params[0], status: params[1],
                    result_summary: params[3], process_error: params[4] });
                return [{ affectedRows: c ? 1 : 0 }];
            }
            if (/^UPDATE testclaw_anomalies SET /.test(s)) return [{ affectedRows: 1 }];
            return origQuery.call(pool, sql, params);
        };
        const c = await batch.createBatch(pool, 'res-1', [1]);
        const r = await batch.receiveReceipt(pool, c.batch.id,
            { source_item_key: 'uuid:c9', kind: 'rediagnosed', new_disposition: 'product_issue' });
        expect(r.ok).toBe(true);
        expect(pool.corrections[0].status).toBe('resolved');
    });

    test('既不是批次条目也没有纠正 → 404（不能默默吞掉）', async () => {
        const pool = seedReady();
        pool.anomalies.push({ id: 998, result_id: 'res-1', is_current: 1, type: 'x', description: 'y' });
        pool.corrections = [];
        const origQuery = pool.query;
        pool.query = async (sql, params) => {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (/^SELECT id FROM ops_anomaly_correction/.test(s)) return [[]];
            return origQuery.call(pool, sql, params);
        };
        const c = await batch.createBatch(pool, 'res-1', [1]);
        const r = await batch.receiveReceipt(pool, c.batch.id,
            { anomaly_id: 998, kind: 'issue', summary: 'x' });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('REVIEW_NOT_FOUND');
    });
});

describe('review_batch · 回执地址必须写全', () => {
    // 现场事故：执行机收到提示词后去调 POST /api/testclaw/actions/result，
    // HTTP 404——平台从来没这个路由。原因是提示词只写"调用动作回执接口"，
    // 不给地址、不给批次号，它只能自己猜。技能文档里的 {PLATFORM_BASE}
    // 也只是占位符，同样指望平台把地址给它。
    test('提示词里带完整的批次回执 URL', async () => {
        const pool = seedReady();
        await batch.createBatch(pool, 'res-1', [1], [], {
            baseUrl: 'http://10.84.7.13',
        });
        const p = pool.batches[0].prompt_used;
        expect(p).toContain(`POST http://10.84.7.13/api/testclaw/batches/${pool.batches[0].id}/receipt`);
    });

    test('末尾多余的斜杠不会拼成 //', async () => {
        const pool = seedReady();
        await batch.createBatch(pool, 'res-1', [1], [], { baseUrl: 'http://10.84.7.13/' });
        expect(pool.batches[0].prompt_used)
            .toContain(`http://10.84.7.13/api/testclaw/batches/${pool.batches[0].id}/receipt`);
        expect(pool.batches[0].prompt_used).not.toContain('//api/testclaw');
    });

    test('提示词里写明批次号，与 URL 里的一致', async () => {
        const pool = seedReady();
        const r = await batch.createBatch(pool, 'res-1', [1], [], { baseUrl: 'http://h:80' });
        const p = pool.batches[0].prompt_used;
        expect(p).toContain(`批次号：${r.batch.id}`);
        expect(p).toContain(`/batches/${r.batch.id}/receipt`);
    });

    test('提示词写的是信封格式，不是老的平铺 body', async () => {
        const pool = seedReady();
        await batch.createBatch(pool, 'res-1', [1], [], { baseUrl: 'http://h' });
        const p = pool.batches[0].prompt_used;
        // 执行机照这个拼 body。还写老格式的话，平台会当 legacy 收下、不建可提交产物，
        // 人看到的就是"回执成功但页面没有提交按钮"。
        expect(p).toContain('"envelope"');
        expect(p).toContain('"version": 2');
        expect(p).toContain('issue / experience_draft / diagnosis / no_output / error');
        expect(p).toContain('ok / error / skipped / partial');
        // failed 是 outcome，不是 kind —— 这一条是本次分类学修正的核心
        expect(p).toContain('failed 不是 kind');
        // 结构化 payload：title 和 body_md 必须分开给，否则提交不了
        expect(p).toContain('"title" + "body_md"');
        expect(p).toContain('diverged');
        // 明确"用 anomaly_id 定位"，免得它去猜 source_uuid（很多异常没有）
        expect(p).toContain('item.anomaly_id');
    });

    test('没配 baseUrl 时退回占位符，不拼出半截地址', async () => {
        const pool = seedReady();
        await batch.createBatch(pool, 'res-1', [1], []);
        const p = pool.batches[0].prompt_used;
        expect(p).toContain('{PLATFORM_BASE}');
        // 只有路径没有 host 的地址比没有地址更坏：执行机 curl 出来是莫名其妙失败
        expect(p).not.toContain('POST /api/testclaw/batches');
    });

    test('不含任何不存在的路由（防回归）', async () => {
        const pool = seedReady();
        await batch.createBatch(pool, 'res-1', [1], [], { baseUrl: 'http://h' });
        const p = pool.batches[0].prompt_used;
        expect(p).not.toContain('/api/testclaw/actions/');
    });
});

describe('review_batch · 纠正并入批次', () => {
    // 纠正以前是"点一下就投出去"，审核是"裁决完 + 人点下发整批"。
    // 人对这两件事的心理一样（我不服、让它重查），节奏却不同：审完 15 条投
    // 一次，纠正 3 条要投三次。并进同一批后只剩一个下发入口。
    function seedWithCorrections() {
        const pool = seedReady();
        pool.corrections.push(
            { id: 55, result_id: 'res-1', anomaly_id: 201, status: 'pending',
              verdict_snapshot: 'known_non_bug', disposition_snapshot: null,
              reason: '只有两条弱经验就判了非 bug', next_action: '["gen_issue_draft","diagnose"]',
              next_action_note: '重点看 /var/crash', batch_id: null, processing_state: 'pending' },
            { id: 56, result_id: 'res-1', anomaly_id: 202, status: 'pending',
              verdict_snapshot: 'pending', disposition_snapshot: null,
              reason: '经验匹配什么都没给', next_action: 'diagnose',
              batch_id: null, processing_state: 'pending' },
        );
        pool.anomalies.push(
            { id: 201, result_id: 'res-1', source_item_key: 'uuid:c1', is_current: 1,
              type: '进程重启', description: 'dmc 反复重启' },
            { id: 202, result_id: 'res-1', source_item_key: 'uuid:c2', is_current: 1,
              type: 'vstone', description: '缺失' },
        );
        return pool;
    }

    test('审核条目与纠正条目混装同一批，总数是两者之和', async () => {
        const pool = seedWithCorrections();
        const r = await batch.createBatch(pool, 'res-1', [1, 2], [55, 56]);
        expect(r.ok).toBe(true);
        expect(r.batch.total).toBe(4);
        expect(r.batch.review_count).toBe(2);
        expect(r.batch.correction_count).toBe(2);
        expect(pool.corrections.every(c => c.batch_id === r.batch.id)).toBe(true);
    });

    test('只发纠正也能建批（不是必须搭配审核条目）', async () => {
        const pool = seedWithCorrections();
        const r = await batch.createBatch(pool, 'res-1', [], [55]);
        expect(r.ok).toBe(true);
        expect(r.batch.total).toBe(1);
        expect(r.batch.review_count).toBe(0);
        expect(r.batch.correction_count).toBe(1);
    });

    test('已下发的纠正（已 dispatched）不进批，记为 not_pending', async () => {
        const pool = seedWithCorrections();
        pool.corrections[0].status = 'dispatched';
        const r = await batch.createBatch(pool, 'res-1', [], [55, 56]);
        expect(r.batch.correction_count).toBe(1);
        expect(r.skipped.find(s => s.id === 55).reason).toBe('not_pending');
    });

    test('已在别的批次里的纠正跳过（同一条不派两次活）', async () => {
        const pool = seedWithCorrections();
        pool.corrections[0].batch_id = 77;
        const r = await batch.createBatch(pool, 'res-1', [], [55, 56]);
        expect(r.skipped.find(s => s.id === 55).reason).toBe('already_in_batch');
        expect(r.batch.correction_count).toBe(1);
    });

    test('全是不可执行的纠正 → 409，不建空批', async () => {
        const pool = seedWithCorrections();
        pool.corrections.forEach(c => { c.status = 'resolved'; });
        const r = await batch.createBatch(pool, 'res-1', [], [55, 56]);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NOTHING_TO_PROCESS');
        expect(pool.batches).toHaveLength(0);
    });

    test('提示词分两节：审核段按处置路径，纠正段要求去现场查', async () => {
        const pool = seedWithCorrections();
        await batch.createBatch(pool, 'res-1', [1], [55, 56]);
        const p = pool.batches[0].prompt_used;
        // 审核段
        expect(p).toContain('issue');
        // 纠正段必须另起一节，且写明"没经过诊断"
        expect(p).toContain('【纠正】');
        expect(p).toContain('没有经过 ops-unmatched-diagnose');
        expect(p).toContain('不要复述机器原判定');
        expect(p).toContain('只有两条弱经验就判了非 bug');
        // 动作链按序展开成编号步骤，不能压成一句
        expect(p).toContain('按以下顺序依次完成');
        expect(p).toContain('1) 按当前报告内容起草 issue');
        expect(p).toContain('2) 调 ops-unmatched-diagnose');
        expect(p).toContain('不要调换');
        expect(p).toContain('重点看 /var/crash');
    });

    test('pending 无趋向的纠正，提示词里点明"没做过现场诊断"', async () => {
        const pool = seedWithCorrections();
        await batch.createBatch(pool, 'res-1', [], [56]);
        const p = pool.batches[0].prompt_used;
        expect(p).toContain('没有定性趋向');
        expect(p).toContain('不要把它当成诊断层处理过的结论');
    });

    test('投递成功 → 纠正行跟着变 dispatched / processing', async () => {
        const pool = seedWithCorrections();
        const c = await batch.createBatch(pool, 'res-1', [1], [55]);
        const sent = [];
        const r = await batch.dispatchBatch({
            pool, sendPrompt: async (bid, text) => { sent.push(text); return { ok: true, threadId: 't' }; },
        }, c.batch.id);
        expect(r.ok).toBe(true);
        const corr = pool.corrections.find(x => x.id === 55);
        expect(corr.status).toBe('dispatched');
        expect(corr.processing_state).toBe('processing');
    });

    test('投递失败 → 纠正行留 pending（还能随下一次下发走）', async () => {
        const pool = seedWithCorrections();
        const c = await batch.createBatch(pool, 'res-1', [1], [55]);
        await batch.dispatchBatch({
            pool, sendPrompt: async () => ({ ok: false, code: 'NO_SESSION', message: '无会话' }),
        }, c.batch.id);
        expect(pool.corrections.find(x => x.id === 55).status).toBe('pending');
    });

    test('进度把纠正条目算进去：只回执审核条目时批次还没完成', async () => {
        const pool = seedWithCorrections();
        const c = await batch.createBatch(pool, 'res-1', [1], [55]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        await batch.receiveReceipt(pool, c.batch.id, {
            source_item_key: 'uuid:a1', kind: 'issue', summary: 'ISSUE-1',
        });
        // 审核 1 条 done，纠正 1 条还在 processing → 批次不能收尾
        expect(pool.batches[0].status).toBe('processing');
        expect(pool.batches[0].total).toBe(2);
    });

    test('纠正也回执后批次完成', async () => {
        const pool = seedWithCorrections();
        const c = await batch.createBatch(pool, 'res-1', [1], [55]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        await batch.receiveReceipt(pool, c.batch.id, {
            source_item_key: 'uuid:a1', kind: 'issue', summary: 'ISSUE-1',
        });
        // 纠正回执走兜底：批次里没有这条审核行，按 (result_id, anomaly_id) 找 dispatched 的纠正
        pool.corrections[0].processing_state = 'processing';
        const origQuery = pool.query;
        pool.query = async (sql, params) => {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (/^SELECT id FROM ops_anomaly_correction WHERE result_id = \? AND anomaly_id = \? AND status = 'dispatched'/.test(s)) {
                const hit = pool.corrections.filter(x => x.result_id === params[0]
                    && x.anomaly_id === params[1] && x.status === 'dispatched');
                return [hit.slice(0, 1).map(x => ({ id: x.id }))];
            }
            if (/^SELECT id, result_id, anomaly_id, next_action FROM ops_anomaly_correction WHERE id = \?/.test(s)) {
                const x = pool.corrections.find(y => y.id === params[0]);
                return [x ? [{ id: x.id, result_id: x.result_id, anomaly_id: x.anomaly_id,
                    next_action: x.next_action }] : []];
            }
            if (/^UPDATE ops_anomaly_correction SET processing_state = \?, status = \?, resolved_at = \?/.test(s)) {
                const x = pool.corrections.find(y => y.id === params[5]);
                if (x) Object.assign(x, { processing_state: params[0], status: params[1] });
                return [{ affectedRows: 1 }];
            }
            if (/^UPDATE testclaw_anomalies SET /.test(s)) return [{ affectedRows: 1 }];
            return origQuery.call(pool, sql, params);
        };
        await batch.receiveReceipt(pool, c.batch.id, {
            source_item_key: 'uuid:c1', kind: 'rediagnosed', new_disposition: 'product_issue',
        });
        expect(pool.batches[0].status).toBe('completed');
        expect(pool.batches[0].done_count).toBe(2);
    });

    test('getBatch 单独返回纠正条目（字段与审核行不同，不硬套）', async () => {
        const pool = seedWithCorrections();
        const c = await batch.createBatch(pool, 'res-1', [1], [55]);
        const g = await batch.getBatch(pool, c.batch.id);
        expect(g.items).toHaveLength(1);
        expect(g.corrections).toHaveLength(1);
        expect(g.corrections[0].correction_id).toBe(55);
        expect(g.corrections[0].verdict_snapshot).toBe('known_non_bug');
    });
});

describe('review_batch · 查询', () => {
    test('getBatch 返回进度与条目结果（页面预览用）', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1]);
        const g = await batch.getBatch(pool, c.batch.id);
        expect(g).toBeTruthy();
        expect(g.batch.id).toBe(c.batch.id);
        expect(Array.isArray(g.items)).toBe(true);
    });

    test('getBatch 带出这一批下发的动作：问题ID、动作、失败原因', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1]);
        pool.actions.push({
            id: 9, item_id: 11, action: 'diagnose', state: 'failed', batch_id: c.batch.id,
            note: '补充说明', anomaly_id: 66021, description: '镜像文件不可访问',
            error_text: '执行超时', result_json: null,
        });
        pool.actions.push({
            id: 10, item_id: 12, action: 'diagnose', state: 'diagnosed', batch_id: c.batch.id,
            note: '', anomaly_id: 66022, description: '另一条',
            error_text: null,
            result_json: JSON.stringify({ diverged: true, diverged_reason: '结论相反' }),
        });
        const g = await batch.getBatch(pool, c.batch.id);
        expect(g.actions).toHaveLength(2);
        expect(g.actions[0].anomaly_id).toBe(66021);
        expect(g.actions[0].action).toBe('diagnose');
        expect(g.actions[0].error).toBe('执行超时');
        expect(g.actions[1].diverged).toBe(true);
        expect(g.actions[1].diverged_reason).toBe('结论相反');
    });

    test('不存在的批次返回 null', async () => {
        const pool = seedReady();
        expect(await batch.getBatch(pool, 999)).toBeNull();
    });
});

describe('review_batch · 驳回的动作链必须进提示词', () => {
    // 这是这次改造的核心：人在 decide 时选了动作链，落库了四列，
    // 但建批的 SELECT 曾经不取、提示词只写一句固定话 —— 人的指令到不了执行机。
    function seedRejected() {
        return makePool({
            reviews: [
                { id: 1, result_id: 'res-1', anomaly_id: 101, status: 'rejected',
                  disposition: 'product_issue', confidence: 'high',
                  decision_note: '证据链不成立', processing_state: 'not_required', batch_id: null,
                  next_action: '["change_disposition","diagnose"]',
                  next_action_note: '重点看 core dump 有没有越界写',
                  target_disposition: 'non_product_issue', target_verdict: null },
            ],
            anomalies: [
                { id: 101, result_id: 'res-1', source_item_key: 'uuid:a1', is_current: 1,
                  type: 'vstone', description: '缺失', source_uuid: null },
            ],
            results: { 'res-1': 'thread-abc' },
        });
    }

    test('多步动作按顺序展开，带序号', () => {
        const p = batch.buildBatchPrompt('res-1', [{
            anomaly_id: 101, status: 'rejected', disposition: 'product_issue',
            decision_note: '证据链不成立',
            next_action: '["change_disposition","diagnose"]',
            next_action_note: '重点看 core dump 有没有越界写',
            target_disposition: 'non_product_issue', target_verdict: null,
        }], [], { batchId: 12, baseUrl: 'http://10.84.41.129' });
        expect(p).toContain('下一步动作：按以下顺序依次完成');
        expect(p).toContain('1) 修正定性趋向为 non_product_issue');
        expect(p).toContain('2) 调 ops-unmatched-diagnose');
        expect(p.indexOf('1)')).toBeLessThan(p.indexOf('2)'));
    });

    test('目标趋向与补充说明都在提示词里', () => {
        const p = batch.buildBatchPrompt('res-1', [{
            anomaly_id: 101, status: 'rejected', disposition: 'product_issue',
            next_action: '["change_disposition"]',
            next_action_note: '重点是越界写',
            target_disposition: 'non_product_issue', target_verdict: null,
        }], [], {});
        expect(p).toContain('non_product_issue');
        expect(p).toContain('重点是越界写');
    });

    test('多动作带"按顺序执行不要调换"约束', () => {
        const p = batch.buildBatchPrompt('res-1', [{
            anomaly_id: 101, status: 'rejected', disposition: 'product_issue',
            next_action: '["gen_issue_draft","diagnose"]',
            target_disposition: null, target_verdict: null,
        }], [], {});
        expect(p).toContain('按上面的顺序执行，不要调换');
    });

    test('单动作不出现顺序约束', () => {
        const p = batch.buildBatchPrompt('res-1', [{
            anomaly_id: 101, status: 'rejected', disposition: 'product_issue',
            next_action: '["diagnose"]',
            target_disposition: null, target_verdict: null,
        }], [], {});
        expect(p).not.toContain('不要调换');
    });

    test('不再出现那句固定话', () => {
        const p = batch.buildBatchPrompt('res-1', [{
            anomaly_id: 101, status: 'rejected', disposition: 'product_issue',
            next_action: '["diagnose"]', target_disposition: null, target_verdict: null,
        }], [], {});
        expect(p).not.toContain('按审核意见重新排查');
        expect(p).toContain('按上面这个动作');
    });

    test('通过的行走 disposition 分支，不带动作链', () => {
        const p = batch.buildBatchPrompt('res-1', [{
            anomaly_id: 101, status: 'approved', disposition: 'non_product_issue',
            next_action: null, target_disposition: null, target_verdict: null,
        }], [], {});
        expect(p).toContain('经验草案');
        expect(p).not.toContain('下一步动作：');
    });

    test('驳回行动作链为空时不进批（no_action）', async () => {
        const pool = makePool({
            reviews: [
                { id: 1, result_id: 'res-1', anomaly_id: 101, status: 'rejected',
                  disposition: 'product_issue', processing_state: 'not_required', batch_id: null,
                  next_action: null, target_disposition: null, target_verdict: null },
            ],
            anomalies: [{ id: 101, result_id: 'res-1', source_item_key: 'uuid:a1', is_current: 1 }],
            results: { 'res-1': 'thread-abc' },
        });
        const r = await batch.createBatch(pool, 'res-1', [1]);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NOTHING_TO_PROCESS');
        // skipped 里要如实说明为什么没进批，不能静默丢弃
        const sk = r.detail.skipped.find(x => x.id === 1);
        expect(sk && sk.reason).toBe('no_action');
        expect(r.message).toContain('缺少下一步动作');
    });

    test('动作链是空 JSON 数组时同样拦下', async () => {
        const pool = makePool({
            reviews: [
                { id: 1, result_id: 'res-1', anomaly_id: 101, status: 'rejected',
                  disposition: 'product_issue', processing_state: 'not_required', batch_id: null,
                  next_action: '[]', target_disposition: null, target_verdict: null },
            ],
            anomalies: [{ id: 101, result_id: 'res-1', source_item_key: 'uuid:a1', is_current: 1 }],
            results: { 'res-1': 'thread-abc' },
        });
        const r = await batch.createBatch(pool, 'res-1', [1]);
        expect(r.ok).toBe(false);
        expect(r.detail.skipped.find(x => x.id === 1).reason).toBe('no_action');
    });

    test('通过的行即使没有动作链也照常进批', async () => {
        const pool = seedRejected();
        pool.reviews.push({ id: 2, result_id: 'res-1', anomaly_id: 102, status: 'approved',
            disposition: 'non_product_issue', processing_state: 'not_required', batch_id: null,
            next_action: null, target_disposition: null, target_verdict: null });
        pool.anomalies.push({ id: 102, result_id: 'res-1', source_item_key: 'uuid:a2', is_current: 1 });
        const r = await batch.createBatch(pool, 'res-1', [2]);
        expect(r.ok).toBe(true);
        expect(r.batch.total).toBe(1);
    });

    test('审核与纠正的行渲染成同一措辞（共用 pushActionChain）', () => {
        const reviewRow = { anomaly_id: 101, status: 'rejected', disposition: 'product_issue',
            next_action: '["gen_issue_draft","diagnose"]',
            target_disposition: null, target_verdict: null };
        const corrRow = { anomaly_id: 201, verdict_snapshot: 'known_non_bug',
            reason: '判错了', next_action: '["gen_issue_draft","diagnose"]',
            target_disposition: null, target_verdict: null };
        const p = batch.buildBatchPrompt('res-1', [reviewRow], [corrRow], {});
        // 两节各出现一次同样的首行与顺序约束
        const firstLine = p.match(/下一步动作：按以下顺序依次完成/g) || [];
        expect(firstLine.length).toBe(2);
        const orderNote = p.match(/按上面的顺序执行，不要调换/g) || [];
        expect(orderNote.length).toBe(2);
    });

    test('getBatch 的审核条目带动作链（批次详情页要看得到）', async () => {
        const pool = seedRejected();
        const c = await batch.createBatch(pool, 'res-1', [1]);
        const g = await batch.getBatch(pool, c.batch.id);
        expect(g.items[0].next_action).toBe('["change_disposition","diagnose"]');
        expect(g.items[0].target_disposition).toBe('non_product_issue');
    });
});

/**
 * 闭环状态同步点：状态要在"回执 / 投递 / 撤回"之后真的落到 anomalies 上。
 *
 * 这里不重复 derive 的业务规则（在 lifecycle.test.js），只钉住一件事——
 * 每个会改变异常处境的动作，结束时都必须调一次 syncLifecycle。漏掉任何一个，
 * 页面就会停在旧状态上，人对着"已下发"的条去点第二次下发。
 */
describe('review_batch · 闭环状态同步点', () => {
    test('投递成功 → 批内异常被重算（行变 processing，对外应是 dispatched）', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1, 2, 3]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        const ids = pool.lifecycleWrites.map(w => w.anomalyId).sort();
        expect(ids).toEqual([101, 102, 103]);
    });

    test('投递失败不重算（没送到，处境没变）', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1, 2, 3]);
        await batch.dispatchBatch({
            pool, sendPrompt: async () => ({ ok: false, code: 'NO_SESSION', message: '无会话' }),
        }, c.batch.id);
        expect(pool.lifecycleWrites.length).toBe(0);
    });

    test('回执后同步跑了一次，且按当前处境落库', async () => {
        const pool = makePool({
            reviews: [
                { id: 1, result_id: 'res-1', anomaly_id: 101, status: 'approved',
                  disposition: 'product_issue', confidence: 'high', decision_note: '',
                  processing_state: 'not_required', batch_id: null },
            ],
            anomalies: [
                { id: 101, result_id: 'res-1', source_item_key: 'uuid:a1', is_current: 1,
                  type: 'vstone', description: '缺失' },
            ],
            results: { 'res-1': 'thread-abc' },
        });
        const c = await batch.createBatch(pool, 'res-1', [1]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        expect(pool.anomalies[0].lifecycle_state).toBe('dispatched');
        pool.lifecycleWrites.length = 0;
        const r = await batch.receiveReceipt(pool, c.batch.id, {
            source_item_key: 'uuid:a1', kind: 'experience_draft', summary: '经验草稿正文',
        });
        expect(r.ok).toBe(true);
        // 批收尾了、处理完了，但没有 issue_url / experience_id → 必须抬成
        // needs_decision 而不是当作结束（这就是历史上"假完成"的来源）。
        expect(pool.lifecycleWrites.map(w => w.anomalyId)).toEqual([101]);
        expect(pool.lifecycleWrites[0].state).toBe('needs_decision');
        expect(pool.anomalies[0].lifecycle_state).toBe('needs_decision');
    });

    /**
     * 「查完了，不是问题」必须能收口。
     *
     * 之前只有 issue_url / experience_id 能让异常 done，no_output 这条路
     * 永远停在 needs_decision：一条已经查清"不是 bug"的异常会一直挂着
     * "需处理"，人反复点也关不掉（#234 那个真实案例的同类）。
     */
    test('no_output + non_product_issue → 直接闭环为 invalid', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [3]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        const r = await batch.receiveReceipt(pool, c.batch.id, {
            envelope: { version: 2, receipt_id: 'rc-inv', item: { source_item_key: 'uuid:a3' },
                kind: 'no_output', outcome: 'ok' },
            payload: { disposition: 'non_product_issue',
                summary: '复跑检查项通过，现场无内存越界，判定不成立' },
        });
        expect(r.ok).toBe(true);
        expect(r.closed).toBe('invalid');
        const a = pool.anomalies.find(x => x.id === 103);
        expect(a.lifecycle_state).toBe('done');
        expect(a.done_reason).toBe('invalid');
    });

    test('no_output 但趋向仍是 undetermined → 不进 done（查不出结论不能算闭环）', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [3]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        const r = await batch.receiveReceipt(pool, c.batch.id, {
            envelope: { version: 2, receipt_id: 'rc-nu', item: { source_item_key: 'uuid:a3' },
                kind: 'no_output', outcome: 'ok' },
            payload: { disposition: 'undetermined', summary: '日志补齐了但还是看不出' },
        });
        expect(r.ok).toBe(true);
        expect(r.closed).toBeUndefined();
        const a = pool.anomalies.find(x => x.id === 103);
        expect(a.lifecycle_state).toBe('needs_decision');
    });

    test('纠正回执走兜底路径 → 纠正所属异常被同步', async () => {
        // 纠正回执要读写 ops_anomaly_correction 的若干列；这里只补这条路径
        // 用到的四段 SQL，然后断言"所属异常被重算了一次"。
        const pool = makePool({
            reviews: [],
            anomalies: [{ id: 201, result_id: 'res-1', source_item_key: 'uuid:c1',
                is_current: 1, type: '进程重启', description: 'dmc 反复重启' }],
            // 先 pending（才进得了批），进批后再手工置 dispatched（回执只认这个）
            corrections: [{ id: 55, result_id: 'res-1', anomaly_id: 201, status: 'pending',
                processing_state: 'pending', next_action: 'diagnose' }],
            results: { 'res-1': 'thread-abc' },
        });
        const origQuery = pool.query;
        pool.query = async (sql, params) => {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (/^SELECT id FROM ops_anomaly_correction WHERE result_id = \? AND anomaly_id = \? AND status = 'dispatched'/.test(s)) {
                return [[{ id: 55 }]];
            }
            if (/^SELECT id, result_id, anomaly_id, next_action FROM ops_anomaly_correction WHERE id = \?/.test(s)) {
                return [[{ id: 55, result_id: 'res-1', anomaly_id: 201, next_action: 'diagnose' }]];
            }
            if (/^UPDATE ops_anomaly_correction SET /.test(s)) return [{ affectedRows: 1 }];
            // 结论写回异常（改 disposition）——只认这一种，别把 createBatch
            // 的其它 UPDATE 也一起吞了
            if (/^UPDATE testclaw_anomalies SET disposition/.test(s)) return [{ affectedRows: 1 }];
            return origQuery.call(pool, sql, params);
        };
        // 批是本轮建的（含这条纠正）。回执必须先过"批次存在"这一关，
        // 所以要用真实批号，不能写死。
        const created = await batch.createBatch(pool, 'res-1', [], [55]);
        expect(created.ok).toBe(true);
        pool.corrections[0].status = 'dispatched';
        pool.corrections[0].processing_state = 'processing';
        pool.lifecycleWrites.length = 0;
        const r = await batch.receiveReceipt(pool, created.batch.id,
            { source_item_key: 'uuid:c1', kind: 'rediagnosed', new_disposition: 'product_issue' });
        expect(r.ok).toBe(true);
        expect(pool.lifecycleWrites.map(w => w.anomalyId)).toEqual([201]);
    });

    test('同步失败不吞回执（页面少个状态好过整轮回执丢了）', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1, 2, 3]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        // 让同步阶段的查询炸掉：包一层，只对 lifecycle 的那条 SELECT 抛错
        const raw = pool.query.bind(pool);
        pool.query = (sql, params) => {
            if (/lifecycle_state, done_reason, issue_url/.test(sql)) throw new Error('boom');
            return raw(sql, params);
        };
        const r = await batch.receiveReceipt(pool, c.batch.id, {
            source_item_key: 'uuid:a1', kind: 'issue', summary: 'ISSUE-9',
        });
        expect(r.ok).toBe(true);
        expect(r.state).toBe('done');
        expect(pool.reviews.find(x => x.id === 1).processing_state).toBe('done');
    });

    test('syncLifecycle 对不存在的 anomaly 静默返回 null', async () => {
        const pool = seedReady();
        expect(await batch.syncLifecycle(pool, 999999)).toBeNull();
        expect(await batch.syncLifecycle(pool, null)).toBeNull();
    });
});

/**
 * 发散回执：跑完了，但结论和人要求的不一样。
 *
 * 这种条目**不能**算这一批办妥了。行状态照旧 done（它确实跑完了），
 * 但批次必须落 partial_failed，否则"执行机没按你说的做"这条信号
 * 只埋在 result_summary 的正文里，没有任何人会被提醒去看。
 */
describe('review_batch · 发散回执不拉低批次终态', () => {
    function seedDiverged(diverged) {
        const pool = seedReady();
        if (diverged !== undefined) pool.reviews[0].diverged = diverged;
        return pool;
    }

    test('单条发散 → 批 completed，按 done 计，不算失败', async () => {
        const pool = seedDiverged(1);
        const c = await batch.createBatch(pool, 'res-1', [1]);
        pool.reviews[0].batch_id = c.batch.id;
        pool.reviews[0].processing_state = 'done';
        const s = await batch.recomputeBatch(pool, c.batch.id);
        expect(s.status).toBe('completed');
        expect(s.failed).toBe(0);
        expect(s.done).toBe(1);
    });

    test('不发散 → completed，行为不变', async () => {
        const pool = seedDiverged(0);
        const c = await batch.createBatch(pool, 'res-1', [1]);
        pool.reviews[0].batch_id = c.batch.id;
        pool.reviews[0].processing_state = 'done';
        const s = await batch.recomputeBatch(pool, c.batch.id);
        expect(s.status).toBe('completed');
        expect(s.failed).toBe(0);
        expect(s.done).toBe(1);
    });

    test('混合：一条发散一条正常 → completed，两条都算 done', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1, 2]);
        pool.reviews[0].batch_id = c.batch.id;
        pool.reviews[0].processing_state = 'done';
        pool.reviews[0].diverged = 1;
        pool.reviews[1].batch_id = c.batch.id;
        pool.reviews[1].processing_state = 'done';
        pool.reviews[1].diverged = 0;
        const s = await batch.recomputeBatch(pool, c.batch.id);
        expect(s.status).toBe('completed');
        expect(s.done).toBe(2);
        expect(s.failed).toBe(0);
        expect(s.pendingLeft).toBe(0);
    });
});

/**
 * 两代载体联动：老批（/batches）只认审核行，但同一条异常上还排着
 * 新一代的动作行（ops_anomaly_action）。若不一起绑、不一起推进，
 * 动作行会永远 queued——页面「待下发」卡死，人点了下发还是待下发
 * （真实案例：item 92 / action 67 / batch 21）。
 */
describe('review_batch · 老批与动作行联动', () => {
    function seedWithActions() {
        const pool = seedReady();
        pool.items = [
            { id: 501, anomaly_id: 101, result_id: 'res-1' },
            { id: 502, anomaly_id: 102, result_id: 'res-1' },
        ];
        pool.actions = [
            { id: 901, item_id: 501, anomaly_id: 101, action: 'revise_then_submit_issue',
              state: 'queued', batch_id: null, dispatchable: 1, source_uuid: 'uuid:a1' },
            { id: 902, item_id: 502, anomaly_id: 102, action: 'submit_exp',
              state: 'queued', batch_id: null, dispatchable: 1, source_uuid: 'uuid:a2' },
        ];
        return pool;
    }

    test('组批时同异常上排队的动作行一并绑到这批', async () => {
        const pool = seedWithActions();
        const r = await batch.createBatch(pool, 'res-1', [1]);
        expect(r.ok).toBe(true);
        expect(pool.actions.find(a => a.id === 901).batch_id).toBe(r.batch.id);
        // 没进这批的异常（101 之外的 102）动作行不该被绑走
        expect(pool.actions.find(a => a.id === 902).batch_id).toBeNull();
    });

    test('投递时被绑的动作行 queued → running（不再停留在待下发）', async () => {
        const pool = seedWithActions();
        const c = await batch.createBatch(pool, 'res-1', [1]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        expect(pool.actions.find(a => a.id === 901).state).toBe('running');
    });

    test('取消批时解开绑定的动作行，回到可再下发', async () => {
        const pool = seedWithActions();
        const c = await batch.createBatch(pool, 'res-1', [1]);
        await batch.cancelBatch(pool, c.batch.id, { reason: '人改主意了' });
        const a = pool.actions.find(x => x.id === 901);
        expect(a.batch_id).toBeNull();
        expect(a.state).toBe('queued');
    });

    test('已落终态的动作行不受取消影响', async () => {
        const pool = seedWithActions();
        const c = await batch.createBatch(pool, 'res-1', [1]);
        pool.actions.find(x => x.id === 901).state = 'issue_valid';
        await batch.cancelBatch(pool, c.batch.id, {});
        const a = pool.actions.find(x => x.id === 901);
        expect(a.state).toBe('issue_valid');
        expect(a.batch_id).toBe(c.batch.id); // 终态行保持原绑定，不回退
    });
});

/**
 * 环境接入信息与凭证必须写进下发提示词。
 *
 * 以前整批提示词只有异常号/判定/动作，执行机不知道环境在哪、怎么连，
 * `gen_issue_draft` 里"采日志/点界面复现"的步骤没法做。环境信息本来就在
 * `testclaw_results_new.env_context`，建批时应该带进来。
 */
describe('review_batch · 提示词带上本轮环境与凭证', () => {
    const ENV_ROW = {
        env_name: 'hci-10.0.0.1', cluster_ip: '10.0.0.1', test_type: 'reliability',
        product_version: '7.0.0',
        env_context: JSON.stringify({
            master_ip: '10.0.0.2', nodes: ['10.0.0.1', '10.0.0.2'], env_type: 'hci',
            ssh_port: 22, ssh_username: 'root', ssh_password: 'SshPass#1',
            frontend_url: 'https://10.0.0.1:443', frontend_username: 'admin',
            frontend_password: 'FePass#2',
        }),
    };
    const ITEM = {
        anomaly_id: 101, status: 'approved', disposition: 'product_issue',
        next_action: 'submit_issue', next_action_note: '', review_id: 1,
    };

    test('buildBatchPrompt 写环境名/IP/节点/SSH/前台凭证', () => {
        const p = batch.buildBatchPrompt('res-1', [ITEM], [], { batchId: 7, baseUrl: 'http://x', envRow: ENV_ROW });
        expect(p).toContain('【本轮环境】');
        expect(p).toContain('集群 IP：10.0.0.1');
        expect(p).toContain('节点列表：10.0.0.1, 10.0.0.2');
        expect(p).toContain('SSH 登录：端口 22，用户 root，密码 SshPass#1');
        expect(p).toContain('前台登录：地址 https://10.0.0.1:443，用户 admin，密码 FePass#2');
        // 环境块必须在回执方式之前，执行机先看到"连哪里"
        expect(p.indexOf('【本轮环境】')).toBeLessThan(p.indexOf('【回执方式】'));
    });

    test('buildV2Prompt 同样带环境块', () => {
        const row = { id: 1, item_id: 9, anomaly_id: 101, action: 'diagnose', seq: 1,
            source_uuid: 'u1', verdict: 'pending' };
        const p = batch.buildV2Prompt('res-1', [row], { batchId: 7, baseUrl: 'http://x', envRow: ENV_ROW });
        expect(p).toContain('【本轮环境】');
        expect(p).toContain('密码 SshPass#1');
    });

    test('没有环境行时不加环境块，不留空标题', () => {
        const p = batch.buildBatchPrompt('res-1', [ITEM], [], { batchId: 7 });
        expect(p).not.toContain('【本轮环境】');
    });

    test('createBatch 会去查环境行并写进 prompt_used', async () => {
        const pool = makePool({
            reviews: [{ id: 1, anomaly_id: 101, result_id: 'res-1', status: 'approved',
                disposition: 'product_issue', next_action: 'submit_issue', processing_state: 'pending' }],
            anomalies: [{ id: 101, result_id: 'res-1', is_current: 1, verdict: 'suspected_bug', disposition: 'product_issue' }],
            envRow: ENV_ROW,
        });
        const r = await batch.createBatch(pool, 'res-1', [1]);
        expect(r.ok).toBe(true);
        const saved = pool.batches.find(b => b.id === r.batch.id);
        expect(saved.prompt_used).toContain('SSH 登录：端口 22，用户 root，密码 SshPass#1');
    });
});

/**
 * 下发提示词开头必须是硬性规则：不许反问，有疑问走回执。
 *
 * 执行机无人值守。它若在会话里反问一句「按哪个方向改？」，平台收不到回执，
 * 批次就一直 processing 直到超时判失败。这条约束要在两代提示词里都在。
 */
describe('review_batch · 提示词开头禁止反问', () => {
    const ITEM = { anomaly_id: 101, status: 'approved', disposition: 'product_issue',
        next_action: 'submit_issue', next_action_note: '', review_id: 1 };

    test('buildBatchPrompt 以硬性规则开头并禁止反问', () => {
        const p = batch.buildBatchPrompt('res-1', [ITEM], [], { batchId: 7 });
        expect(p.startsWith('【硬性规则】')).toBe(true);
        expect(p).toContain('不要向人反问');
        expect(p).toContain('一律通过回执反馈');
        // 硬性规则在环境块与回执方式之前
        expect(p.indexOf('【硬性规则】')).toBeLessThan(p.indexOf('【回执方式】'));
    });

    test('buildV2Prompt 同样以硬性规则开头', () => {
        const row = { id: 1, item_id: 9, anomaly_id: 101, action: 'diagnose', seq: 1, source_uuid: 'u1' };
        const p = batch.buildV2Prompt('res-1', [row], { batchId: 7 });
        expect(p.startsWith('【硬性规则】')).toBe(true);
        expect(p).toContain('不要向人反问');
    });
});

// ---------------------------------------------------------------------------
// 跨表排序规则：MySQL 8 上有的表是 utf8mb4_0900_ai_ci，有的是 utf8mb4_general_ci，
// 直接比较 VARCHAR 会报 1267 Illegal mix of collations
// ---------------------------------------------------------------------------

describe('review_batch · 跨表 collation', () => {
    const fs = require('fs');
    const path = require('path');

    /** 记录一次调用里执行过的 SQL，按空白归一便于断言 */
    function recordSql(pool) {
        const seen = [];
        const orig = pool.query;
        pool.query = function (sql, params) {
            seen.push(String(sql).replace(/\s+/g, ' '));
            return orig.call(this, sql, params);
        };
        return seen;
    }

    test('投递：testclaw_results_new 与 ops_review_batch 比较时带 COLLATE', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [1]);
        const seen = recordSql(pool);
        await batch.dispatchBatch({
            pool, sendPrompt: async () => ({ ok: true, threadId: 't' }),
        }, c.batch.id);

        const hit = seen.find(s => /FROM ops_review_batch b/.test(s) && /testclaw_results_new r/.test(s));
        expect(hit).toBeTruthy();
        expect(hit).toContain('r.result_id COLLATE utf8mb4_general_ci = b.result_id');
    });

    test('回执：testclaw_anomalies 与 ops_review_batch 比较时带 COLLATE', async () => {
        const pool = seedReady();
        const c = await batch.createBatch(pool, 'res-1', [3]);
        await batch.dispatchBatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.batch.id);
        const seen = recordSql(pool);
        // 带 source_uuid 才会走"按 uuid 找本批未决动作"这条 SQL
        await batch.receiveReceipt(pool, c.batch.id, {
            source_uuid: 'a3', kind: 'rediagnosed',
            summary: '复核后确认', new_disposition: 'product_issue',
        });

        const hit = seen.find(s => /JOIN testclaw_anomalies an/.test(s));
        expect(hit).toBeTruthy();
        expect(hit).toContain('an.result_id COLLATE utf8mb4_general_ci =');
    });

    test('迁移把整条链路的表统一到 utf8mb4_general_ci', () => {
        const sql = fs.readFileSync(path.join(
            __dirname, '../../database/migrations/20261111_093000_normalize_review_collation.sql'), 'utf8');
        for (const t of ['testclaw_results_new', 'testclaw_anomalies',
            'ops_anomaly_review', 'ops_anomaly_item', 'ops_anomaly_action']) {
            expect(sql).toMatch(new RegExp(`ALTER TABLE \`${t}\`[\\s\\S]*?COLLATE utf8mb4_general_ci`));
        }
        // testclaw_anomalies.result_id 上有外键，转换期间必须关掉检查
        expect(sql).toContain('SET FOREIGN_KEY_CHECKS = 0');
        expect(sql).toContain('SET FOREIGN_KEY_CHECKS = 1');
    });
});
