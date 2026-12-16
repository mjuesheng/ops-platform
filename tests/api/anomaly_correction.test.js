'use strict';

/**
 * 异常纠正：推翻机器已给出的结论。
 *
 * 盯住几条语义：
 *  - 同一异常只能有一条进行中的纠正（人点两下不该派两次活）；
 *  - 提示词必须写出"机器原来怎么判的"，否则 AI 复述一遍就交差；
 *  - 投递失败不改任何状态、可重投；
 *  - 回执能写回判定与趋向——只改趋向不改判定等于没纠正。
 */

const correction = require('../../Service/dfx_platform/anomaly_correction');
const actionLib = require('../../Service/dfx_platform/item_action');

function makePool(seed = {}) {
    const st = {
        corrections: seed.corrections || [],
        anomalies: seed.anomalies || [],
        reviews: seed.reviews || [],
        artifacts: seed.artifacts || [],
        nextId: seed.nextId || 1,
    };
    return {
        get corrections() { return st.corrections; },
        get anomalies() { return st.anomalies; },
        get artifacts() { return st.artifacts; },
        get reviews() { return st.reviews; },
        async query(sql, params = []) {
            const s = sql.replace(/\s+/g, ' ').trim();

            if (/^SELECT id, verdict, verdict_label, disposition FROM testclaw_anomalies WHERE result_id = \? AND id = \? AND is_current = 1/.test(s)) {
                const hit = st.anomalies.filter(a => a.result_id === params[0]
                    && a.id === params[1] && a.is_current === 1);
                return [hit.slice(0, 1).map(a => ({ id: a.id, verdict: a.verdict,
                    verdict_label: a.verdict_label, disposition: a.disposition }))];
            }
            // 纠正前要读审核行的终结状态：pending+有趋向时，只有审核完结才放开
            if (/^SELECT status, processing_state FROM ops_anomaly_review/.test(s)) {
                const hit = (st.reviews || []).filter(r => r.result_id === params[0]
                    && r.anomaly_id === params[1]);
                return [hit.slice(-1).map(r => ({ status: r.status,
                    processing_state: r.processing_state }))];
            }
            if (/^SELECT id FROM ops_anomaly_correction WHERE result_id = \? AND anomaly_id = \? AND status IN \('pending','dispatched'\)/.test(s)) {
                const hit = st.corrections.filter(c => c.result_id === params[0]
                    && c.anomaly_id === params[1]
                    && (c.status === 'pending' || c.status === 'dispatched'));
                return [hit.slice(0, 1).map(c => ({ id: c.id }))];
            }
            if (/^INSERT INTO ops_anomaly_correction/.test(s)) {
                const row = {
                    id: st.nextId++, result_id: params[0], anomaly_id: params[1],
                    verdict_snapshot: params[2], disposition_snapshot: params[3],
                    reason: params[4], next_action: params[5], next_action_note: params[6],
                    target_disposition: params[7], target_verdict: params[8],
                    created_by: params[9], status: 'pending',
                    processing_state: 'pending', delivery_status: null,
                };
                st.corrections.push(row);
                return [{ insertId: row.id, affectedRows: 1 }];
            }
            // 重查回流审核线（createRecheckReview）：
            // 1) 读回写后的异常行；2) 放开旧的 done 审核行；3) 建新审核行；4) 补提示词
            if (/^SELECT id, result_id, source_uuid, type, description, verdict, verdict_label, disposition, disposition_confidence, disposition_evidence, disposition_argument, diagnosis_note FROM testclaw_anomalies WHERE id = \?$/.test(s)) {
                const a = st.anomalies.find(x => x.id === params[0]);
                return [a ? [a] : []];
            }
            if (/^UPDATE ops_anomaly_review SET processing_state = 'not_required'/.test(s)) {
                (st.reviews || []).forEach(r => {
                    if (r.result_id === params[0] && r.anomaly_id === params[1]
                        && r.processing_state === 'done') r.processing_state = 'not_required';
                });
                return [{ affectedRows: 1 }];
            }
            if (/^SELECT id FROM ops_anomaly_review WHERE result_id = \? AND anomaly_id = \? AND status = 'pending'/.test(s)) {
                const hit = (st.reviews || []).filter(r => r.result_id === params[0]
                    && r.anomaly_id === params[1] && r.status === 'pending');
                return [hit.slice(0, 1).map(r => ({ id: r.id }))];
            }
            if (/^SELECT id FROM ops_anomaly_review WHERE result_id = \? AND anomaly_id = \? AND processing_state = 'done'/.test(s)) {
                const hit = (st.reviews || []).filter(r => r.result_id === params[0]
                    && r.anomaly_id === params[1] && r.processing_state === 'done');
                return [hit.slice(0, 1).map(r => ({ id: r.id }))];
            }
            if (/^INSERT INTO ops_anomaly_review/.test(s)) {
                const row = {
                    id: st.nextId++, result_id: params[0], anomaly_id: params[1],
                    disposition: params[2], confidence: params[3],
                    evidence_snapshot: params[4], diagnosis_snapshot: params[5],
                    prompt_used: params[6], status: 'pending',
                    processing_state: 'pending',
                };
                (st.reviews = st.reviews || []).push(row);
                return [{ insertId: row.id, affectedRows: 1 }];
            }
            if (/^UPDATE ops_anomaly_review SET prompt_used = \? WHERE id = \?$/.test(s)) {
                const r = (st.reviews || []).find(x => x.id === params[1]);
                if (r) r.prompt_used = params[0];
                return [{ affectedRows: r ? 1 : 0 }];
            }
            // 产物落库（anomaly_artifact.createFromReceipt）：
            // 列顺序见该函数 INSERT，receipt_id 唯一，重发要能认出是重复
            if (/^INSERT INTO ops_anomaly_artifact/.test(s)) {
                // 列序含 action_id（v2 动作组对账用）
                const [, resultId, batchId, reviewId, correctionId,
                    actionId, receiptId, kind, payloadJson, envelopeJson] = params;
                if (receiptId && st.artifacts.some(a => a.receipt_id === receiptId)) {
                    const err = new Error('Duplicate entry for key uk_receipt');
                    err.code = 'ER_DUP_ENTRY';
                    throw err;
                }
                const row = {
                    id: st.nextId++, anomaly_id: params[0], result_id: resultId,
                    batch_id: batchId, review_id: reviewId, correction_id: correctionId,
                    action_id: actionId, receipt_id: receiptId, kind, status: 'proposed',
                    payload_json: payloadJson, envelope_json: envelopeJson,
                };
                st.artifacts.push(row);
                return [{ insertId: row.id, affectedRows: 1 }];
            }
            if (/^SELECT id FROM ops_anomaly_artifact WHERE receipt_id = \?/.test(s)) {
                const hit = st.artifacts.filter(a => a.receipt_id === params[0]);
                return [hit.slice(0, 1).map(a => ({ id: a.id }))];
            }
            if (/^SELECT c\.\*, a\.source_item_key, a\.source_uuid, a\.type, a\.description FROM ops_anomaly_correction c/.test(s)) {
                const c = st.corrections.find(x => x.id === params[0]);
                if (!c) return [[]];
                const a = st.anomalies.find(x => x.id === c.anomaly_id && x.is_current === 1) || {};
                return [[Object.assign({}, c, {
                    source_item_key: a.source_item_key, source_uuid: a.source_uuid,
                    type: a.type, description: a.description,
                })]];
            }
            if (/^UPDATE ops_anomaly_correction SET delivery_status = 'failed'/.test(s)) {
                const c = st.corrections.find(x => x.id === params[1]);
                if (c) { c.delivery_status = 'failed'; c.delivery_error = params[0]; }
                return [{ affectedRows: c ? 1 : 0 }];
            }
            if (/^UPDATE ops_anomaly_correction SET status = 'dispatched'/.test(s)) {
                const c = st.corrections.find(x => x.id === params[1]);
                if (c) Object.assign(c, {
                    status: 'dispatched', processing_state: 'processing', delivery_status: 'delivered',
                });
                return [{ affectedRows: c ? 1 : 0 }];
            }
            if (/^SELECT id, result_id, anomaly_id, next_action FROM ops_anomaly_correction WHERE id = \?/.test(s)) {
                const c = st.corrections.find(x => x.id === params[0]);
                return [c ? [{ id: c.id, result_id: c.result_id, anomaly_id: c.anomaly_id, next_action: c.next_action }] : []];
            }
            if (/^UPDATE ops_anomaly_correction SET processing_state = \?, status = \?, resolved_at = \?/.test(s)) {
                const c = st.corrections.find(x => x.id === params[5]);
                if (c) Object.assign(c, {
                    processing_state: params[0], status: params[1],
                    result_summary: params[3], process_error: params[4],
                });
                return [{ affectedRows: c ? 1 : 0 }];
            }
            if (/^UPDATE testclaw_anomalies SET /.test(s)) {
                const a = st.anomalies.find(x => x.id === params[params.length - 1]);
                if (!a) return [{ affectedRows: 0 }];
                let i = 0;
                if (/SET .*disposition = \?/.test(s) && !/disposition_evidence/.test(s.split('WHERE')[0].replace('disposition_evidence = ?', ''))) {
                    // 顺序与代码一致：disposition → verdict → evidence → diagnosis_note
                }
                // 按 SQL 里出现的 set 子句顺序取值
                const setPart = s.slice(s.indexOf('SET') + 3, s.indexOf('WHERE'));
                setPart.split(',').forEach(clause => {
                    // 用完整赋值左值匹配，避免 diagnosis_note 里含 "verdict" 之类误命中
                    const m = /^\s*([a-z_]+)\s*=\s*\?/.exec(clause);
                    const col = m ? m[1] : clause.split('=')[0].trim();
                    if (col === 'disposition') a.disposition = params[i++];
                    else if (col === 'verdict_label') a.verdict_label = params[i++];
                    else if (col === 'verdict') a.verdict = params[i++];
                    else if (col === 'disposition_evidence') a.disposition_evidence = params[i++];
                    else if (col === 'disposition_argument') a.disposition_argument = params[i++];
                    else if (col === 'diagnosis_note') a.diagnosis_note = params[i++];
                });
                return [{ affectedRows: 1 }];
            }
            // 拉回待下达：要读 anomaly_id 打日志
            if (/^SELECT id, status, batch_id, anomaly_id FROM ops_anomaly_correction WHERE id = \?/.test(s)) {
                const c = st.corrections.find(x => x.id === params[0]);
                return [c ? [{ id: c.id, status: c.status,
                    batch_id: c.batch_id || null, anomaly_id: c.anomaly_id }] : []];
            }
            // 撤回要读 batch_id 与 anomaly_id：已随批次投出去的纠正撤掉后
            // 要重算批次进度，并且把这条例外重新推导一遍闭环状态。
            if (/^SELECT id, anomaly_id, status, batch_id FROM ops_anomaly_correction WHERE id = \?/.test(s)) {
                const c = st.corrections.find(x => x.id === params[0]);
                return [c ? [{ id: c.id, anomaly_id: c.anomaly_id, status: c.status,
                    batch_id: c.batch_id || null }] : []];
            }
            if (/^SELECT id, status FROM ops_anomaly_correction WHERE id = \?/.test(s)) {
                const c = st.corrections.find(x => x.id === params[0]);
                return [c ? [{ id: c.id, status: c.status }] : []];
            }
            // 环境行（拼提示词用）：这里不给数据，环境段就整体不出现
            if (/^SELECT env_name, cluster_ip, test_type, report_time, env_status,\s+env_context, product_version, init_prompt\s+FROM testclaw_results_new/.test(s)) {
                return [[]];
            }
            // 待下达列表（页面计数用）
            if (/^SELECT c\.id, c\.anomaly_id, c\.verdict_snapshot, c\.disposition_snapshot, c\.reason, c\.next_action/.test(s)) {
                return [st.corrections.filter(c => c.result_id === params[0] && c.status === 'pending')
                    .map(c => {
                        const a = st.anomalies.find(x => x.id === c.anomaly_id && x.is_current === 1) || {};
                        return Object.assign({}, c, {
                            anomaly_type: a.type, anomaly_description: a.description,
                        });
                    })];
            }
            // 撤回已入批的纠正 → 重算批次进度（审核行的分组计数 + 纠正行的分组计数）
            if (/^SELECT processing_state, diverged, COUNT\(\*\) n FROM ops_anomaly_review WHERE batch_id = \? GROUP BY processing_state, diverged/.test(s)) {
                return [[{ processing_state: 'done', diverged: 0, n: 1 }]];
            }
            if (/^SELECT processing_state, diverged, COUNT\(\*\) n FROM ops_anomaly_correction WHERE batch_id = \? GROUP BY processing_state, diverged/.test(s)) {
                const rows = st.corrections.filter(c => c.batch_id === params[0]);
                const g = {};
                rows.forEach(c => {
                    const k = `${c.processing_state}|${c.diverged ? 1 : 0}`;
                    g[k] = (g[k] || 0) + 1;
                });
                return [Object.entries(g).map(([k, n]) => {
                    const [ps, dv] = k.split('|');
                    return { processing_state: ps, diverged: Number(dv), n };
                })];
            }
            if (/^UPDATE ops_review_batch SET status = \?, done_count = \?, failed_count = \?, total = \?/.test(s)) {
                return [{ affectedRows: 1 }];
            }
            if (/^SELECT result_id FROM ops_review_batch WHERE id = \?/.test(s)) {
                return [[{ result_id: st.corrections[0] ? st.corrections[0].result_id : 'res-1' }]];
            }
            if (/^UPDATE ops_anomaly_correction SET status = 'dismissed'/.test(s)) {
                const c = st.corrections.find(x => x.id === params[0]);
                if (c) Object.assign(c, { status: 'dismissed', processing_state: 'not_required' });
                return [{ affectedRows: c ? 1 : 0 }];
            }
            // 拉回待下达（补救"已下达但无批次号"的历史纠正）
            if (/^UPDATE ops_anomaly_correction SET status = 'pending', processing_state = 'pending'/.test(s)) {
                const c = st.corrections.find(x => x.id === params[0]);
                if (c) Object.assign(c, { status: 'pending', processing_state: 'pending',
                    delivery_status: 'failed' });
                return [{ affectedRows: c ? 1 : 0 }];
            }
            throw new Error(`未预期的 SQL: ${s.slice(0, 90)}`);
        },
    };
}

function seed() {
    return makePool({
        anomalies: [
            { id: 201, result_id: 'res-9', is_current: 1, verdict: 'known_non_bug',
              disposition: null, source_item_key: 'uuid:c1', type: '进程重启', description: 'dmc 重启' },
        ],
    });
}

describe('anomaly_correction · 可纠正范围', () => {
    // 纠正的对象是「结论来自经验匹配、没进过诊断层」的异常。
    // 分界线是"进没进过诊断层"，不是 verdict 字面值。pending 有两种：
    // 有趋向 = 诊断层判过（归审核）；没趋向 = 经验匹配挑不出结论就交了（可纠正）。
    /**
     * 没有审核行 ≠ 审核未完。
     *
     * 原来这里判"不可纠正，请先走审核"，但这条根本没有审核行——没人能裁决。
     * 审核说"去纠正"、纠正说"先去审核"，两条路互指，#234 就这样被锁死
     * （重查过一次之后彻底没有出口）。现在无审核行放行，结论回流成待裁记录。
     */
    test('pending 有趋向但没有审核行 → 允许纠正（否则永远是死锁）', async () => {
        const pool = makePool({ anomalies: [
            { id: 301, result_id: 'res-9', is_current: 1, verdict: 'pending', disposition: 'undetermined' },
        ] });
        const r = await correction.create(pool, 'res-9', 301, { action: 'diagnose' });
        expect(r.ok).toBe(true);
        expect(pool.corrections).toHaveLength(1);
    });

    test('pending 但没有趋向 → 可纠正（从没做过现场诊断）', async () => {
        const pool = makePool({ anomalies: [
            { id: 302, result_id: 'res-9', is_current: 1, verdict: 'pending', disposition: null },
        ] });
        const r = await correction.create(pool, 'res-9', 302, {
            reason: '只有经验匹配结论，没做现场诊断',
            action: ['gen_issue_draft', 'diagnose'],
        });
        expect(r.ok).toBe(true);
        expect(pool.corrections).toHaveLength(1);
        expect(actionLib.parseActions(pool.corrections[0].next_action))
            .toEqual(['gen_issue_draft', 'diagnose']);
    });

    // 审核已完结（人裁过 + 后续动作做完或无需做）也可以纠正：
    // 裁决时看的证据可能不成立，完结不等于结论正确。
    test('pending + 有趋向 + 审核已通过且无需处理 → 可纠正', async () => {
        const pool = makePool({
            anomalies: [{ id: 401, result_id: 'res-9', is_current: 1,
                verdict: 'pending', disposition: 'product_issue' }],
            reviews: [{ result_id: 'res-9', anomaly_id: 401,
                status: 'approved', processing_state: 'not_required' }],
        });
        // 纠正入口是"补充处理"阶段：只能重查或出草稿。
        // 想改定性趋向要走驳回路径（那是审核阶段的动作集）。
        const r = await correction.create(pool, 'res-9', 401, { action: 'diagnose' });
        expect(r.ok).toBe(true);
    });

    test('审核已驳回且后续已完成 → 可纠正', async () => {
        const pool = makePool({
            anomalies: [{ id: 402, result_id: 'res-9', is_current: 1,
                verdict: 'pending', disposition: 'non_product_issue' }],
            reviews: [{ result_id: 'res-9', anomaly_id: 402,
                status: 'rejected', processing_state: 'done' }],
        });
        const r = await correction.create(pool, 'res-9', 402, { action: 'diagnose' });
        expect(r.ok).toBe(true);
    });

    test('审核还在 pending（没裁决）→ 仍然拦，别绕开正在进行的审核', async () => {
        const pool = makePool({
            anomalies: [{ id: 403, result_id: 'res-9', is_current: 1,
                verdict: 'pending', disposition: 'undetermined' }],
            reviews: [{ result_id: 'res-9', anomaly_id: 403,
                status: 'pending', processing_state: 'not_required' }],
        });
        const r = await correction.create(pool, 'res-9', 403, { action: 'diagnose' });
        expect(r.code).toBe('NOT_CORRECTABLE_PENDING');
        expect(r.message).toContain('正在审核中');
    });

    test('审核行处理失败（failed）不算完结 → 拦', async () => {
        // 那轮后续动作没落地，这时候提纠正会和它抢同一件事
        const pool = makePool({
            anomalies: [{ id: 404, result_id: 'res-9', is_current: 1,
                verdict: 'pending', disposition: 'product_issue' }],
            reviews: [{ result_id: 'res-9', anomaly_id: 404,
                status: 'approved', processing_state: 'failed' }],
        });
        const r = await correction.create(pool, 'res-9', 404, { action: 'diagnose' });
        expect(r.code).toBe('NOT_CORRECTABLE_PENDING');
    });

    test('superseded 不算完结（被取代不等于有结论）→ 拦', async () => {
        const pool = makePool({
            anomalies: [{ id: 405, result_id: 'res-9', is_current: 1,
                verdict: 'pending', disposition: 'product_issue' }],
            reviews: [{ result_id: 'res-9', anomaly_id: 405,
                status: 'superseded', processing_state: 'not_required' }],
        });
        const r = await correction.create(pool, 'res-9', 405, { action: 'diagnose' });
        expect(r.code).toBe('NOT_CORRECTABLE_PENDING');
    });

    test('pending 且趋向是空串 → 也按"没有趋向"处理', async () => {
        // 不同写入路径可能留下空串而不是 NULL，语义一样
        const pool = makePool({ anomalies: [
            { id: 303, result_id: 'res-9', is_current: 1, verdict: 'pending', disposition: '  ' },
        ] });
        const r = await correction.create(pool, 'res-9', 303, { action: 'diagnose' });
        expect(r.ok).toBe(true);
    });

    test('pending 无趋向的提示词说明它为什么是待确认', async () => {
        // 否则执行机以为"待确认"是诊断层判过的，猜不透为什么还要纠正一次
        const p = correction.buildPrompt('res-9', {
            anomaly_id: 302, verdict_snapshot: 'pending', disposition_snapshot: null,
            next_action: actionLib.serializeActions(['diagnose']),
        }, {});
        expect(p).toContain('没有定性趋向');
        expect(p).toContain('不要把它当成诊断层处理过的结论');
    });

    test('pending 有趋向的情形不会走到纠正，故提示词无需该说明', async () => {
        const p = correction.buildPrompt('res-9', {
            anomaly_id: 301, verdict_snapshot: 'suspected_bug',
            disposition_snapshot: null, next_action: 'diagnose',
        }, {});
        expect(p).not.toContain('没有定性趋向');
    });

    test('四种未诊断的 verdict 都可纠正', async () => {
        for (const v of ['suspected_bug', 'known_non_bug', 'known_bug', 'manual_processing']) {
            const pool = makePool({ anomalies: [
                { id: 301, result_id: 'res-9', is_current: 1, verdict: v },
            ] });
            const r = await correction.create(pool, 'res-9', 301, { action: 'diagnose' });
            expect(r.ok).toBe(true);
        }
    });

    test('没有 verdict 的异常无从纠正', async () => {
        const pool = makePool({ anomalies: [
            { id: 301, result_id: 'res-9', is_current: 1, verdict: null },
        ] });
        const r = await correction.create(pool, 'res-9', 301, { action: 'diagnose' });
        expect(r.code).toBe('NOT_CORRECTABLE_VERDICT');
        expect(r.message).toContain('还没有机器判定');
    });

    test('未知 verdict 被拒并列出合法值', async () => {
        const pool = makePool({ anomalies: [
            { id: 301, result_id: 'res-9', is_current: 1, verdict: 'weird' },
        ] });
        const r = await correction.create(pool, 'res-9', 301, { action: 'diagnose' });
        expect(r.code).toBe('NOT_CORRECTABLE_VERDICT');
        expect(r.message).toContain('suspected_bug');
    });

    test('CORRECTABLE_VERDICTS 与 REVIEW_VERDICT 不重叠', () => {
        expect(correction.CORRECTABLE_VERDICTS).not.toContain(correction.REVIEW_VERDICT);
        expect(correction.REVIEW_VERDICT).toBe('pending');
    });
});

describe('anomaly_correction · 建纠正', () => {
    test('带上动作与理由建单，并快照原判定', async () => {
        const pool = seed();
        const r = await correction.create(pool, 'res-9', 201, {
            reason: '漏看 coredump', action: 'diagnose', note: '重点看 /var/crash',
            createdBy: 'E1',
        });
        expect(r.ok).toBe(true);
        const c = pool.corrections[0];
        // 动作存 JSON 数组（有序），单个也存在数组里：读写只有一种形态，
        // 不必到处判"这行是旧的单值还是新的数组"
        expect(actionLib.parseActions(c.next_action)).toEqual(['diagnose']);
        expect(c.verdict_snapshot).toBe('known_non_bug');
        expect(c.reason).toBe('漏看 coredump');
        expect(c.status).toBe('pending');
    });

    test('多个动作按顺序入库（顺序是纠正人定的）', async () => {
        const pool = seed();
        const r = await correction.create(pool, 'res-9', 201, {
            reason: '先出 issue 草稿，再重查补证据',
            action: ['gen_issue_draft', 'diagnose'],
        });
        expect(r.ok).toBe(true);
        expect(actionLib.parseActions(pool.corrections[0].next_action))
            .toEqual(['gen_issue_draft', 'diagnose']);
    });

    test('链里动作互斥 → 建单前就拒，不落库', async () => {
        const pool = seed();
        const r = await correction.create(pool, 'res-9', 201, {
            action: ['close_ignore', 'diagnose'],
        });
        expect(r.code).toBe('CLOSE_EXCLUSIVE');
        expect(pool.corrections).toHaveLength(0);
    });

    test('动作非法直接拒，不入库', async () => {
        const pool = seed();
        const r = await correction.create(pool, 'res-9', 201, { action: 'bogus' });
        expect(r.code).toBe('BAD_ACTION');
        expect(pool.corrections).toHaveLength(0);
    });

    test('纠正入口不能改定性趋向 → 阶段闸门拦（那是驳回路径的动作）', async () => {
        const pool = seed();
        const r = await correction.create(pool, 'res-9', 201, { action: 'change_disposition' });
        expect(r.code).toBe('ACTION_NOT_ALLOWED');
    });

    test('异常不存在 → 404', async () => {
        const pool = seed();
        const r = await correction.create(pool, 'res-9', 999, { action: 'diagnose' });
        expect(r.code).toBe('ANOMALY_NOT_FOUND');
        expect(r.httpStatus).toBe(404);
    });

    test('同一异常已有进行中的纠正 → 409（人点两下不该派两次活）', async () => {
        const pool = seed();
        await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        const again = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        expect(again.code).toBe('ALREADY_CORRECTING');
        expect(pool.corrections).toHaveLength(1);
    });

    test('已结案的纠正不挡新的（改错了要能再改）', async () => {
        const pool = seed();
        await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'resolved';
        const again = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        expect(again.ok).toBe(true);
        expect(pool.corrections).toHaveLength(2);
    });
});

describe('anomaly_correction · 提示词', () => {
    test('必须写出机器原判定（不然 AI 只会复述一遍）', () => {
        const p = correction.buildPrompt('res-9', {
            anomaly_id: 201, verdict_snapshot: 'known_non_bug',
            disposition_snapshot: null, next_action: 'diagnose',
            reason: '漏看 coredump', next_action_note: '重点看 /var/crash',
        }, { source_item_key: 'uuid:c1', type: '进程重启', description: 'dmc 重启' });
        expect(p).toContain('机器原判定：known_non_bug');
        expect(p).toContain('纠正理由：漏看 coredump');
        expect(p).toContain('source_item_key=uuid:c1');
        expect(p).toContain('补');
        expect(p).toContain('/var/crash');
    });

    test('没有 source_item_key 时退回 anomaly_id', () => {
        const p = correction.buildPrompt('res-9', {
            anomaly_id: 201, verdict_snapshot: 'bug', next_action: 'diagnose',
        }, {});
        expect(p).toContain('anomaly_id=201');
    });

    test('重新诊断的动作要求按现场证据更新定性趋向', () => {
        const p = correction.buildPrompt('res-9', {
            anomaly_id: 201, verdict_snapshot: 'known_non_bug', next_action: 'diagnose',
        }, {});
        expect(p).toContain('ops-unmatched-diagnose');
    });

    test('多个动作 → 提示词里是带序号的步骤，并写明不许调换', () => {
        const p = correction.buildPrompt('res-9', {
            anomaly_id: 201, verdict_snapshot: 'known_non_bug',
            next_action: actionLib.serializeActions(['gen_issue_draft', 'diagnose']),
        }, {});
        expect(p).toContain('1)');
        expect(p).toContain('2)');
        expect(p).toContain('不要调换');
        expect(p.indexOf('1)')).toBeLessThan(p.indexOf('2)'));
    });

    test('单个动作 → 不带序号，也不带"不要调换"那句（没顺序可调）', () => {
        const p = correction.buildPrompt('res-9', {
            anomaly_id: 201, verdict_snapshot: 'known_non_bug',
            next_action: actionLib.serializeActions(['diagnose']),
        }, {});
        expect(p).not.toContain('1)');
        expect(p).not.toContain('不要调换');
    });

    test('旧数据（单值字符串）照样能渲染出动作', () => {
        const p = correction.buildPrompt('res-9', {
            anomaly_id: 201, verdict_snapshot: 'known_non_bug', next_action: 'diagnose',
        }, {});
        expect(p).toContain('ops-unmatched-diagnose');
    });

    test('链里有改定性 → 提示词要求回执 payload 带 disposition', () => {
        const p = correction.buildPrompt('res-9', {
            anomaly_id: 201, verdict_snapshot: 'known_non_bug',
            next_action: actionLib.serializeActions(['change_disposition']),
            target_disposition: 'non_product_issue',
        }, {});
        expect(p).toContain('disposition');
    });

    test('动作缺失时提示词不空着——让 AI 按理由自己判断', () => {
        const p = correction.buildPrompt('res-9', {
            anomaly_id: 201, verdict_snapshot: 'known_non_bug', next_action: null,
            reason: '判定可疑',
        }, {});
        expect(p).toContain('未指定');
    });
});

describe('anomaly_correction · 下达', () => {
    test('下达成功 → dispatched、processing', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose', reason: 'x' });
        let sent = '';
        const r = await correction.dispatch({
            pool, sendPrompt: async (rid, text) => { sent = text; return { ok: true, threadId: 't1' }; },
        }, c.correction.id);
        expect(r.ok).toBe(true);
        expect(sent).toContain('【异常纠正】');
        expect(pool.corrections[0].status).toBe('dispatched');
        expect(pool.corrections[0].processing_state).toBe('processing');
    });

    test('下达失败 → 留 pending、记 delivery_error、可重投', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        const r = await correction.dispatch({
            pool, sendPrompt: async () => ({ ok: false, code: 'NO_SESSION', message: '没有会话' }),
        }, c.correction.id);
        expect(r.code).toBe('DELIVERY_FAILED');
        expect(pool.corrections[0].status).toBe('pending');
        expect(pool.corrections[0].delivery_status).toBe('failed');
        expect(pool.corrections[0].delivery_error).toContain('没有会话');
    });

    test('sendPrompt 抛异常也当失败处理，不冒泡', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        const r = await correction.dispatch({
            pool, sendPrompt: async () => { throw new Error('断网'); },
        }, c.correction.id);
        expect(r.code).toBe('DELIVERY_FAILED');
    });

    test('已下达的不能重复下达', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        await correction.dispatch({ pool, sendPrompt: async () => ({ ok: true, threadId: 't' }) }, c.correction.id);
        const again = await correction.dispatch({ pool, sendPrompt: async () => ({ ok: true }) }, c.correction.id);
        expect(again.code).toBe('BAD_STATUS');
    });
});

describe('anomaly_correction · 回执', () => {
    test('回执带新判定与新趋向 → 两者都写回异常', async () => {
        const pool = seed();
        // 入口动作用纠正阶段允许的 diagnose；回执里带新的判定+趋向是常态
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose', reason: 'x' });
        pool.corrections[0].status = 'dispatched';
        const r = await correction.receiveReceipt(pool, c.correction.id, {
            envelope: { version: 2, receipt_id: 'rc-c1', item: { anomaly_id: 201 },
                kind: 'diagnosis', outcome: 'ok' },
            payload: { disposition: 'product_issue', verdict: 'suspected_bug',
                summary: '查到 coredump，确是产品问题',
                evidence: ['/var/crash 有 dmc core'] },
        });
        expect(r.state).toBe('done');
        const a = pool.anomalies[0];
        expect(a.verdict).toBe('suspected_bug');
        // 判定和标签必须一起改，否则页面显示旧标签配新判定
        expect(a.verdict_label).toBe('🔴 疑似BUG');
        expect(a.disposition).toBe('product_issue');
        expect(pool.corrections[0].status).toBe('resolved');
        expect(pool.corrections[0].result_summary).toContain('coredump');
    });

    test('只想改判定时不带新趋向也不报错', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'dispatched';
        const r = await correction.receiveReceipt(pool, c.correction.id, {
            envelope: { version: 2, receipt_id: 'rc-c2', item: { anomaly_id: 201 },
                kind: 'diagnosis', outcome: 'ok' },
            payload: { verdict: 'known_non_bug', summary: 's', disposition: 'undetermined' },
        });
        expect(r.ok).toBe(true);
        expect(pool.anomalies[0].verdict).toBe('known_non_bug');
        expect(pool.anomalies[0].verdict_label).toBe('✅ 已知非BUG');
        // 信封要求 diagnosis 必带 disposition，回执里总会有一个值。
        // 写回规矩是"给了什么写什么"：这条给 undetermined 就落 undetermined，
        // 没有"悄悄保留旧值"的隐式行为。
        expect(pool.anomalies[0].disposition).toBe('undetermined');
    });

    test('failed 回执 → 退回 pending，能重投（不能卡在 dispatched）', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'dispatched';
        const r = await correction.receiveReceipt(pool, c.correction.id, {
            envelope: { version: 2, receipt_id: 'rc-c3', item: { anomaly_id: 201 },
                kind: 'error', outcome: 'error' },
            payload: { error: '采集平台不可达', stage: 'collect' },
        });
        expect(r.state).toBe('failed');
        expect(pool.corrections[0].status).toBe('pending');
        expect(pool.corrections[0].process_error).toContain('不可达');
        // 原判定不动：没查出结论就不该改
        expect(pool.anomalies[0].verdict).toBe('known_non_bug');
    });

    test('错误信息截到 500 字符（平台列宽有上限）', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'dispatched';
        await correction.receiveReceipt(pool, c.correction.id, {
            envelope: { version: 2, receipt_id: 'rc-c4', item: { anomaly_id: 201 },
                kind: 'error', outcome: 'error' },
            payload: { error: 'x'.repeat(900) },
        });
        expect(pool.corrections[0].process_error.length).toBe(500);
    });

    /**
     * 老格式（无 envelope）过渡期仍要能收——执行机上跑的还是旧版技能。
     * 平台把它映射成等价的新结构；映射走的是和审核侧同一份 receipt_envelope，
     * 不是纠正侧自己再解一遍。
     */
    test('老格式 rediagnosed 仍能收（过渡期兼容）', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'dispatched';
        const r = await correction.receiveReceipt(pool, c.correction.id, {
            kind: 'rediagnosed', summary: '老格式结论',
            new_disposition: 'non_product_issue', evidence: ['a'],
        });
        expect(r.state).toBe('done');
        expect(pool.anomalies[0].disposition).toBe('non_product_issue');
        expect(pool.corrections[0].result_summary).toContain('老格式结论');
        // 老格式没有 envelope，不该建可提交产物（见 receipt_envelope.artifactKindOf）
        expect(pool.artifacts).toEqual([]);
    });

    test('纠正回执带 issue 产物 → 建 artifact，页面有提交按钮', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'dispatched';
        const r = await correction.receiveReceipt(pool, c.correction.id, {
            envelope: { version: 2, receipt_id: 'rc-iss', item: { anomaly_id: 201 },
                kind: 'issue', outcome: 'ok' },
            payload: { title: 'dmc 重启栈越界', body_md: '## 现场\n...',
                repo: { baseUrl: 'https://gitlab.example.com', project: 'dfx/dmc' } },
        });
        expect(r.ok).toBe(true);
        // 纠正的结果可能是"没问题"，结论不硬写
        expect(pool.anomalies[0].verdict).toBe('known_non_bug');
        expect(pool.artifacts.length).toBe(1);
        expect(pool.artifacts[0]).toMatchObject({
            anomaly_id: 201, correction_id: c.correction.id,
            receipt_id: 'rc-iss', kind: 'issue', status: 'proposed',
        });
    });

    test('纠正回执的诊断同时带 issue + 经验草稿 → 各建一份，receipt_id 带 kind 区分', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'dispatched';
        const r = await correction.receiveReceipt(pool, c.correction.id, {
            envelope: { version: 2, receipt_id: 'rc-both', item: { anomaly_id: 201 },
                kind: 'diagnosis', outcome: 'ok' },
            payload: {
                disposition: 'product_issue', verdict: 'suspected_bug',
                summary: '驱动程序缺陷', evidence: ['dmesg 有网卡异常'],
                issue_draft: { title: '网卡驱动异常', body_md: '## 现象\n...' },
                experience_draft: { title: '网卡驱动排查经验', body_md: '## 步骤\n...' },
            },
        });
        expect(r.ok).toBe(true);
        expect(pool.artifacts.length).toBe(2);
        const kinds = pool.artifacts.map(x => x.kind).sort();
        expect(kinds).toEqual(['experience', 'issue']);
        // payload 各自取 draft，不把 disposition/evidence 混进草稿正文
        const iss = pool.artifacts.find(x => x.kind === 'issue');
        const exp = pool.artifacts.find(x => x.kind === 'experience');
        expect(JSON.parse(iss.payload_json).title).toBe('网卡驱动异常');
        expect(JSON.parse(exp.payload_json).title).toBe('网卡驱动排查经验');
        // 一份回执两件产物：receipt_id 必须带 kind 才不撞唯一键
        expect(iss.receipt_id).toBe('rc-both:issue');
        expect(exp.receipt_id).toBe('rc-both:experience');
    });

    /**
     * 这条是 #234 那个真实案例的回归测试：纠正查出了结论，但页面只剩
     * 「需处理」和一个关闭按钮——审核没建单、纠正已完结所以不给纠正按钮，
     * 两条路同时关着。现在重查结论必须回流成一条待裁决的审核行。
     */
    test('重查带出新结论 → 自动建审核行，异常重新有出口', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'dispatched';
        const r = await correction.receiveReceipt(pool, c.correction.id, {
            envelope: { version: 2, receipt_id: 'rc-rr', item: { anomaly_id: 201 },
                kind: 'diagnosis', outcome: 'ok' },
            payload: { disposition: 'product_issue', verdict: 'suspected_bug',
                summary: 'dmesg 显示 OOM killer 杀掉 dmc 进程',
                evidence: ['dmesg 有 Out of memory: Killed process (dmc)'] },
        });
        expect(r.ok).toBe(true);
        expect(r.reReview).toBeTruthy();
        const rv = pool.reviews.filter(x => x.anomaly_id === 201 && x.status === 'pending');
        expect(rv.length).toBe(1);
        expect(rv[0].disposition).toBe('product_issue');
        // 提示词必须写明这是重查结论，否则和首次提审长得一样，人分不清
        expect(rv[0].prompt_used).toContain(`纠正 #${c.correction.id}`);
        expect(rv[0].prompt_used).toContain('OOM killer');
    });

    test('重查结论为空（只写 summary 不改结论）→ 不建审核行', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'dispatched';
        // no_output：查了但没结论，没有新趋向可裁
        const r = await correction.receiveReceipt(pool, c.correction.id, {
            envelope: { version: 2, receipt_id: 'rc-no', item: { anomaly_id: 201 },
                kind: 'no_output', outcome: 'ok' },
            payload: { summary: '日志已补齐，暂未见异常' },
        });
        expect(r.ok).toBe(true);
        expect(r.reReview).toBe(null);
        expect(pool.reviews).toEqual([]);
    });

    test('已有待审记录 → 不重复建（幂等）', async () => {
        const pool = seed();
        pool.reviews.push({ id: 900, result_id: 'res-9', anomaly_id: 201,
            status: 'pending', processing_state: 'pending', disposition: 'product_issue' });
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'dispatched';
        const r = await correction.receiveReceipt(pool, c.correction.id, {
            envelope: { version: 2, receipt_id: 'rc-dup', item: { anomaly_id: 201 },
                kind: 'diagnosis', outcome: 'ok' },
            payload: { disposition: 'product_issue', summary: 'x' },
        });
        expect(r.ok).toBe(true);
        expect(r.reReview).toBe(null);
        expect(pool.reviews.filter(x => x.status === 'pending').length).toBe(1);
    });

    test('信封缺定位字段 → 400，不动状态', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'dispatched';
        const r = await correction.receiveReceipt(pool, c.correction.id, {
            envelope: { version: 2, kind: 'diagnosis', outcome: 'ok', item: {} },
            payload: { disposition: 'product_issue' },
        });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('MISSING_KEY');
        expect(pool.corrections[0].status).toBe('dispatched');
    });

    test('diverged=true 不给理由 → 拒收（半条信号没法裁决）', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'dispatched';
        const r = await correction.receiveReceipt(pool, c.correction.id, {
            envelope: { version: 2, receipt_id: 'rc-c5', item: { anomaly_id: 201 },
                kind: 'diagnosis', outcome: 'ok', diverged: true },
            payload: { disposition: 'product_issue', summary: 'x' },
        });
        expect(r.code).toBe('DIVERGED_WITHOUT_REASON');
    });
});

describe('anomaly_correction · 撤回', () => {
    test('进行中的可以撤回', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        const r = await correction.dismiss(pool, c.correction.id, 'E1');
        expect(r.ok).toBe(true);
        expect(pool.corrections[0].status).toBe('dismissed');
    });

    test('已结案的不能撤回（结论已经出来了）', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        pool.corrections[0].status = 'resolved';
        const r = await correction.dismiss(pool, c.correction.id, 'E1');
        expect(r.code).toBe('ALREADY_CLOSED');
    });

    test('不存在 → 404', async () => {
        const pool = seed();
        const r = await correction.dismiss(pool, 999, 'E1');
        expect(r.code).toBe('NOT_FOUND');
    });
});

describe('anomaly_correction · 拉回待下达（补救无批次号的已下达纠正）', () => {
    // 现场事故：早先纠正"点了就单条投"，消息里没有批次号，执行机回执时
    // 无批次可指，自己拼了 /api/testclaw/actions/result（404）。
    // 修好提示词只对之后的批次有效，躺在会话里那几条得重新发一遍——
    // 重新发的前提是它得能进批。
    async function dispatchedNoBatch() {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        const row = pool.corrections.find(x => x.id === c.correction.id);
        Object.assign(row, { status: 'dispatched', processing_state: 'processing',
            batch_id: null, delivery_status: 'delivered' });
        return { pool, id: c.correction.id };
    }

    test('已下达无批次 → 拉回 pending，可以随下一批走', async () => {
        const { pool, id } = await dispatchedNoBatch();
        const r = await correction.requeue(pool, id, 'E1');
        expect(r.ok).toBe(true);
        expect(r.changed).toBe(true);
        const row = pool.corrections.find(x => x.id === id);
        expect(row.status).toBe('pending');
        expect(row.processing_state).toBe('pending');
        // 标 failed 而不是清空：投递确实没成功，页面要显示"未送达"而不是"待投"
        expect(row.delivery_status).toBe('failed');
    });

    test('拉回后能在待下达列表里查到', async () => {
        const { pool, id } = await dispatchedNoBatch();
        await correction.requeue(pool, id, 'E1');
        const pend = await correction.listPending(pool, 'res-9');
        expect(pend.map(p => p.id)).toContain(id);
    });

    test('本来是 pending 的 → 不重复改，changed=false', async () => {
        const pool = seed();
        const c = await correction.create(pool, 'res-9', 201, { action: 'diagnose' });
        const r = await correction.requeue(pool, c.correction.id, 'E1');
        expect(r.ok).toBe(true);
        expect(r.changed).toBe(false);
    });

    test('已挂批的不许拉回（会和本批抢同一件事）', async () => {
        const { pool, id } = await dispatchedNoBatch();
        pool.corrections.find(x => x.id === id).batch_id = 7;
        const r = await correction.requeue(pool, id, 'E1');
        expect(r.code).toBe('IN_BATCH');
        expect(pool.corrections.find(x => x.id === id).status).toBe('dispatched');
    });

    test('已结案的（resolved / dismissed）不给拉回', async () => {
        const { pool, id } = await dispatchedNoBatch();
        pool.corrections.find(x => x.id === id).status = 'resolved';
        const r = await correction.requeue(pool, id, 'E1');
        expect(r.code).toBe('BAD_STATUS');
    });

    test('不存在 → 404', async () => {
        const pool = seed();
        const r = await correction.requeue(pool, 999, 'E1');
        expect(r.code).toBe('NOT_FOUND');
    });
});

describe('anomaly_correction · 单条提示词的回执地址', () => {
    // 单条纠正（不经批次）以前也说"调用动作回执接口"，不给地址。
    test('有批次号和地址时写完整 URL', () => {
        const text = correction.buildPrompt('res-9',
            { anomaly_id: 201, verdict: 'known_non_bug', type: '进程重启', description: 'x' },
            { anomaly_id: 201, verdict: 'known_non_bug' },
            { batchId: 8, baseUrl: 'http://10.84.7.13' });
        expect(text).toContain('POST http://10.84.7.13/api/testclaw/batches/8/receipt');
    });

    test('明确要求不要自己拼地址', () => {
        const text = correction.buildPrompt('res-9',
            { anomaly_id: 201, verdict: 'known_non_bug', type: 't', description: 'd' },
            { anomaly_id: 201, verdict: 'known_non_bug' },
            { batchId: 8, baseUrl: 'http://h' });
        expect(text).toContain('不要自己拼');
        expect(text).not.toContain('/api/testclaw/actions/');
    });

    test('地址未知时不给半截 URL', () => {
        const text = correction.buildPrompt('res-9',
            { anomaly_id: 201, verdict: 'known_non_bug', type: 't', description: 'd' },
            { anomaly_id: 201, verdict: 'known_non_bug' }, {});
        expect(text).not.toContain('POST /api/testclaw/batches');
        expect(text).toContain('{平台地址}');
    });
});
