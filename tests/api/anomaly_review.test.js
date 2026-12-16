'use strict';

/**
 * 异常审核服务：状态流转与会话复用。
 *
 * 重点盯住几条容易踩的语义：
 *  - 没有趋向的异常不进审核队列（还没排查完，审也没得审）；
 *  - 重复入库不堆多条待审（幂等）；
 *  - 只能 pending → approved/rejected，不能重复裁决、不能跳过；
 *  - 驳回重审是**新开一行**、旧行 superseded（审核历史不丢）；
 *  - 非平台下发时没有原会话是**合法状态**，不是错误。
 */

const review = require('../../Service/dfx_platform/anomaly_review');
const actionLib = require('../../Service/dfx_platform/item_action');

/** 极简内存版连接池，够用即可。 */
function makePool(seed = {}) {
    const reviews = seed.reviews || [];
    let nextId = seed.nextId || 1;
    const results = seed.results || {};
    // 已裁决未入批的动作：listByResult 把它们挂到 pending_actions 上，下发给预览用
    const pendingActions = seed.pendingActions || [];
    return {
        reviews,
        results,
        pendingActions,
        async query(sql, params = []) {
            const s = sql.replace(/\s+/g, ' ').trim();

            if (/^SELECT id FROM ops_anomaly_review WHERE result_id = \? AND anomaly_id = \? AND status = 'pending'/.test(s)) {
                const [resultId, anomalyId] = params;
                const hit = reviews.filter(r => r.result_id === resultId
                    && r.anomaly_id === anomalyId && r.status === 'pending');
                return [hit.slice(0, 1)];
            }
            // 「已处理不再排队」判重：有 done 行就跳过（见 ensureReviewRow）
            if (/^SELECT id FROM ops_anomaly_review WHERE result_id = \? AND anomaly_id = \? AND processing_state = 'done'/.test(s)) {
                const [resultId, anomalyId] = params;
                const hit = reviews.filter(r => r.result_id === resultId
                    && r.anomaly_id === anomalyId && r.processing_state === 'done');
                return [hit.slice(0, 1)];
            }
            if (/^INSERT INTO ops_anomaly_review/.test(s)) {
                const row = {
                    id: nextId++, result_id: params[0], anomaly_id: params[1],
                    disposition: params[2], confidence: params[3],
                    evidence_snapshot: params[4], diagnosis_snapshot: params[5],
                    prompt_used: params[6], status: 'pending',
                };
                reviews.push(row);
                return [{ insertId: row.id, affectedRows: 1 }];
            }
            if (/^SELECT id, status FROM ops_anomaly_review WHERE id = \?/.test(s)) {
                const hit = reviews.filter(r => r.id === params[0]);
                return [hit.map(r => ({ id: r.id, status: r.status }))];
            }
            if (/^UPDATE ops_anomaly_review SET status = \?, decided_by/.test(s)) {
                const r = reviews.find(x => x.id === params[params.length - 1]);
                if (r) Object.assign(r, {
                    status: params[0], decided_by: params[1], note: params[2],
                    next_action: params[3], next_action_note: params[4],
                    target_disposition: params[5], target_verdict: params[6],
                    review_before_submit: params[7],
                });
                return [{ affectedRows: r ? 1 : 0 }];
            }
            if (/^SELECT id, result_id, anomaly_id, status FROM ops_anomaly_review WHERE id = \?/.test(s)) {
                const hit = reviews.filter(r => r.id === params[0]);
                return [hit.map(r => ({ id: r.id, result_id: r.result_id,
                    anomaly_id: r.anomaly_id, status: r.status }))];
            }
            if (/^UPDATE ops_anomaly_review SET status = 'superseded' WHERE id = \?/.test(s)) {
                const r = reviews.find(x => x.id === params[0]);
                if (r) r.status = 'superseded';
                return [{ affectedRows: r ? 1 : 0 }];
            }
            if (/^SELECT codex_thread_id FROM testclaw_results_new WHERE result_id = \?/.test(s)) {
                const v = results[params[0]];
                return [v === undefined ? [] : [{ codex_thread_id: v }]];
            }
            if (/^UPDATE testclaw_results_new SET codex_thread_id = \?/.test(s)) {
                if (results[params[1]] == null || results[params[1]] === '') {
                    results[params[1]] = params[0];
                    return [{ affectedRows: 1 }];
                }
                return [{ affectedRows: 0 }];
            }
            if (/^SELECT r\.id/.test(s)) {
                return [reviews.filter(r => r.result_id === params[0])];
            }
            // 已裁决未入批的动作（listByResult 的第二条查询）
            if (/^SELECT a\.id, a\.item_id, a\.action, a\.state, a\.seq, a\.group_id, i\.anomaly_id FROM ops_anomaly_action a JOIN ops_anomaly_item i/.test(s)) {
                const [resultId, st] = params;
                return [pendingActions.filter(a =>
                    (a.result_id === undefined || a.result_id === resultId)
                    && (a.state || 'queued') === st)];
            }
            if (/^SELECT result_id FROM testclaw_results_new WHERE id = \?/.test(s)) {
                const hit = Object.entries(seed.ids || {}).find(([, pid]) => String(pid) === String(params[0]));
                return [hit ? [{ result_id: hit[0] }] : []];
            }
            // 投递时把动作一起读出来（重投不用人再选一遍动作）
            if (/^SELECT id, result_id, anomaly_id, disposition, confidence, status, next_action/.test(s)) {
                const r = reviews.find(x => x.id === params[0]);
                return [r ? [{ id: r.id, result_id: r.result_id, anomaly_id: r.anomaly_id,
                    disposition: r.disposition, confidence: r.confidence, status: r.status,
                    next_action: r.next_action, next_action_note: r.next_action_note,
                    target_disposition: r.target_disposition, target_verdict: r.target_verdict }] : []];
            }
            if (/^UPDATE ops_anomaly_review SET delivery_status = \?/.test(s)) {
                const r = reviews.find(x => x.id === params[3]);
                if (r) Object.assign(r, { delivery_status: params[0], delivery_error: params[1] });
                return [{ affectedRows: r ? 1 : 0 }];
            }
            // 「直接关闭」不投递，只写 not_required
            if (/^UPDATE ops_anomaly_review SET delivery_status = 'not_required'/.test(s)) {
                const r = reviews.find(x => x.id === params[0]);
                if (r) Object.assign(r, { delivery_status: 'not_required', delivery_error: null });
                return [{ affectedRows: r ? 1 : 0 }];
            }
            // 拼提示词用的环境行：默认没有；需要时用 seed.env 喂
            if (/^SELECT env_name, cluster_ip, test_type, report_time, env_status,\s+env_context, product_version, init_prompt\s+FROM testclaw_results_new/.test(s)) {
                return [seed.env ? [seed.env] : []];
            }
            throw new Error(`未预期的 SQL: ${s.slice(0, 80)}`);
        },
    };
}

describe('anomaly_review · 生成待审记录', () => {
    test('有趋向才建；没趋向的不进队列', async () => {
        const pool = makePool();
        const r1 = await review.ensureReviewRow(pool, 'res-1', 101,
            { disposition: 'product_issue', disposition_confidence: 'high' });
        expect(r1.created).toBe(true);

        const r2 = await review.ensureReviewRow(pool, 'res-1', 102, { disposition: null });
        expect(r2.created).toBe(false);
        expect(r2.skipped).toBe('no_disposition');
        expect(pool.reviews).toHaveLength(1);
    });

    test('非法趋向值拒绝', async () => {
        const pool = makePool();
        const r = await review.ensureReviewRow(pool, 'res-1', 103, { disposition: 'maybe' });
        expect(r.created).toBe(false);
        expect(r.skipped).toContain('bad_disposition');
    });

    test('「无需处理」不建待审行：已知问题/已知非问题/待人工处理不该进裁决队列', async () => {
        const pool = makePool();
        for (const v of ['known_bug', 'known_non_bug', 'manual_processing']) {
            const r = await review.ensureReviewRow(pool, 'res-1', 201,
                { disposition: 'product_issue', verdict: v });
            expect(r.created).toBe(false);
            expect(r.skipped).toBe('none_needed');
        }
        expect(pool.reviews).toHaveLength(0);
    });

    test('「待处理」照常建待审行（不能被上一条收紧误伤）', async () => {
        for (const v of ['pending', 'suspected_bug']) {
            const pool = makePool();
            const r = await review.ensureReviewRow(pool, 'res-1', 202,
                { disposition: 'product_issue', verdict: v });
            expect(r.created).toBe(true);
        }
    });

    test('重复入库不堆多条待审（幂等）', async () => {
        const pool = makePool();
        await review.ensureReviewRow(pool, 'res-1', 101, { disposition: 'product_issue' });
        const again = await review.ensureReviewRow(pool, 'res-1', 101,
            { disposition: 'product_issue' });
        expect(again.created).toBe(false);
        expect(again.skipped).toBe('already_pending');
        expect(pool.reviews).toHaveLength(1);
    });

    test('已处理过的异常不再进待审队列（重推不要求重审）', async () => {
        // 前一天审过、AI 也处理完了；报告重推时这条又带着趋向上来
        const pool = makePool({
            reviews: [{
                id: 1, result_id: 'res-1', anomaly_id: 101,
                status: 'approved', processing_state: 'done',
            }],
            nextId: 2,
        });
        const r = await review.ensureReviewRow(pool, 'res-1', 101,
            { disposition: 'product_issue', disposition_confidence: 'high' });
        expect(r.created).toBe(false);
        expect(r.skipped).toBe('already_processed');
        expect(pool.reviews).toHaveLength(1);
    });

    test('处理失败的可以重新排队（上次没成，要再看一眼）', async () => {
        const pool = makePool({
            reviews: [{
                id: 1, result_id: 'res-1', anomaly_id: 102,
                status: 'approved', processing_state: 'failed',
            }],
            nextId: 2,
        });
        const r = await review.ensureReviewRow(pool, 'res-1', 102,
            { disposition: 'product_issue' });
        expect(r.created).toBe(true);
        expect(pool.reviews).toHaveLength(2);
    });

    test('提示词指明是第几条问题（会话是整次检查的，必须靠提示词定位）', async () => {
        const pool = makePool();
        await review.ensureReviewRow(pool, 'res-1', 105, {
            disposition: 'non_product_issue', disposition_confidence: 'high',
            diagnosis_note: '物理网线未插', type: 'node_offline', description: '节点掉线',
        });
        const row = pool.reviews[0];
        expect(row.prompt_used).toContain('#105');
        expect(row.prompt_used).toContain('节点掉线');
        expect(row.prompt_used).toContain('non_product_issue');
    });
});

describe('anomaly_review · 提示词要能独立支撑一次追问', () => {
    // 审核弹窗的「去会话里追问」可能落到一个**没有原始上下文**的新会话。
    // 那种情况下 AI 只有提示词可用，所以这三样必须都在：
    // 用哪个身份指认这条、判断依据是什么、在哪台机器上出的事。
    const state = {
        env: {
            env_name: '演示环境', cluster_ip: '198.51.100.122', test_type: '巡检',
            report_time: '2026-10-30T08:31:56.000Z', env_status: 'checked',
            env_context: '{"product_version":"V300R001C10"}',
            product_version: 'V300R001C10', init_prompt: '演示',
        },
    };

    test('提示词用 uuid 指认，短 id 只作辅助', () => {
        const p = review.buildPrompt(261, {
            source_uuid: 'dddd0000-0000-4000-8000-000000000001',
            type: 'node_offline', description: '节点掉线', disposition: 'product_issue',
        });
        expect(p).toContain('dddd0000-0000-4000-8000-000000000001');
        expect(p).toContain('#261');
        // uuid 在短 id 之前：先给身份，再给人看的记录号
        expect(p.indexOf('dddd0000')).toBeLessThan(p.indexOf('#261'));
    });

    test('没有 source_uuid 时按同一规则派生，不退回只用短 id', () => {
        const p = review.buildPrompt(261, {
            result_id: '20261030083156_2977cafd', type: 't', description: 'd',
            disposition: 'product_issue',
        });
        expect(p).toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    });

    test('证据链逐条列出（没有原会话时这是唯一判断依据）', () => {
        const p = review.buildPrompt(261, {
            disposition: 'product_issue',
            disposition_evidence: JSON.stringify(['dmesg 复位 17 次', '三台复现']),
        });
        expect(p).toContain('证据链：');
        expect(p).toContain('1. dmesg 复位 17 次');
        expect(p).toContain('2. 三台复现');
    });

    test('环境段带机器、版本、检查说明', () => {
        const p = review.buildPrompt(261, { disposition: 'product_issue' }, state.env);
        expect(p).toContain('环境：');
        expect(p).toContain('集群 IP：198.51.100.122');
        expect(p).toContain('产品版本：V300R001C10');
        expect(p).toContain('检查说明：演示');
    });

    test('没有环境行时不编造环境段', () => {
        const p = review.buildPrompt(261, { disposition: 'product_issue' }, null);
        expect(p).not.toContain('集群 IP：');
        expect(p).not.toContain('环境：');
    });

    test('原始检查数据非空才带，空对象不占版面', () => {
        const withRaw = review.buildPrompt(261, {
            disposition: 'product_issue', raw_data: JSON.stringify({ dmesg: 'eth2 reset' }),
        });
        expect(withRaw).toContain('原始检查数据：');
        expect(withRaw).toContain('eth2 reset');

        const empty = review.buildPrompt(261, {
            disposition: 'product_issue', raw_data: '{}',
        });
        expect(empty).not.toContain('原始检查数据：');
    });

    test('建审核行时真的把环境写进了 prompt_used', async () => {
        const pool = makePool({ env: state.env });
        const r = await review.ensureReviewRow(pool, 'res-9', 901, {
            disposition: 'product_issue', source_uuid: 'uuid-901',
        });
        expect(r.created).toBe(true);
        const row = pool.reviews.find(x => x.id === r.review.id);
        expect(row.prompt_used).toContain('uuid-901');
        expect(row.prompt_used).toContain('集群 IP：198.51.100.122');
    });

    test('环境表查不到也照样建审核行（环境只用来拼提示词）', async () => {
        const pool = makePool({ env: null });
        const r = await review.ensureReviewRow(pool, 'res-9', 902, {
            disposition: 'product_issue',
        });
        expect(r.created).toBe(true);
        expect(pool.reviews[0].prompt_used).not.toContain('集群 IP：');
    });
});

describe('anomaly_review · 裁决', () => {
    test('pending → approved', async () => {
        const pool = makePool({ reviews: [{ id: 1, result_id: 'r', anomaly_id: 1, status: 'pending' }] });
        const r = await review.decide(pool, 1, { status: 'approved', decidedBy: '59032' });
        expect(r.ok).toBe(true);
        expect(pool.reviews[0].status).toBe('approved');
    });

    test('不能重复裁决（409）', async () => {
        const pool = makePool({ reviews: [{ id: 1, status: 'approved' }] });
        const r = await review.decide(pool, 1, {
            status: 'rejected', action: { action: 'diagnose' },
        });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('ALREADY_DECIDED');
        expect(r.httpStatus).toBe(409);
    });

    test('status 只能是 approved/rejected', async () => {
        const pool = makePool({ reviews: [{ id: 1, status: 'pending' }] });
        const r = await review.decide(pool, 1, { status: 'pending' });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('BAD_STATUS');
    });

    test('不存在的记录 404', async () => {
        const pool = makePool();
        const r = await review.decide(pool, 999, { status: 'approved' });
        expect(r.httpStatus).toBe(404);
    });

    // 驳回只给理由，执行机就只知道"你判错了"，不知道你要它干什么：
    // 补日志？重跑？还是直接改判定？所以动作是驳回的必填项。
    test('驳回必须带下一步动作', async () => {
        const pool = makePool({ reviews: [{ id: 1, status: 'pending' }] });
        const r = await review.decide(pool, 1, { status: 'rejected', note: '证据不成立' });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NO_ACTION');
        expect(r.httpStatus).toBe(400);
        // 没落库：不能出现"理由存了、动作没有"的半截状态
        expect(pool.reviews[0].status).toBe('pending');
    });

    test('驳回动作非法 → 400，且不落库', async () => {
        const pool = makePool({ reviews: [{ id: 1, status: 'pending' }] });
        const r = await review.decide(pool, 1, {
            status: 'rejected', note: 'x', action: { action: 'nuke' },
        });
        expect(r.code).toBe('BAD_ACTION');
        expect(pool.reviews[0].status).toBe('pending');
    });

    test('驳回带动作 → 动作与目标值一起落库', async () => {
        const pool = makePool({ reviews: [{ id: 1, status: 'pending' }] });
        const r = await review.decide(pool, 1, {
            status: 'rejected', note: '应为产品问题',
            action: { action: 'change_disposition', note: '看 coredump',
                      target_disposition: 'product_issue' },
        });
        expect(r.ok).toBe(true);
        const row = pool.reviews[0];
        expect(row.status).toBe('rejected');
        // 存的是有序 JSON 数组，单个动作也包成数组
        expect(actionLib.parseActions(row.next_action)).toEqual(['change_disposition']);
        expect(row.next_action_note).toBe('看 coredump');
        expect(row.target_disposition).toBe('product_issue');
        // 返回值把动作摊平成 action 数组，前端/投递都直接吃
        expect(r.action.action).toEqual(['change_disposition']);
    });

    test('驳回可带多个动作，顺序原样保留', async () => {
        // 改定性和诊断是互斥的（AMBIGUOUS_TARGET），所以这里用两个真正
        // 互不依赖的动作验证「一次下发多条、顺序按人选的来」。
        const pool = makePool({ reviews: [{ id: 1, status: 'pending' }] });
        const r = await review.decide(pool, 1, {
            status: 'rejected', note: '重查并顺手起草 issues',
            action: { action: ['diagnose', 'gen_issue_draft'], note: '顺序别换' },
        });
        expect(r.ok).toBe(true);
        expect(actionLib.parseActions(pool.reviews[0].next_action))
            .toEqual(['diagnose', 'gen_issue_draft']);
        expect(r.action.action).toEqual(['diagnose', 'gen_issue_draft']);
    });

    test('通过可以不带动作（不强制）', async () => {
        const pool = makePool({ reviews: [{ id: 1, status: 'pending' }] });
        const r = await review.decide(pool, 1, { status: 'approved' });
        expect(r.ok).toBe(true);
        expect(pool.reviews[0].next_action).toBeNull();
    });
});

describe('anomaly_review · 驳回后重审', () => {
    test('旧行 superseded，新开一条 pending（历史不丢）', async () => {
        const pool = makePool({
            reviews: [{ id: 1, result_id: 'res-1', anomaly_id: 101, status: 'rejected' }],
            nextId: 2,
        });
        const r = await review.resubmit(pool, 1, { disposition: 'product_issue' });
        expect(r.ok).toBe(true);
        expect(pool.reviews.find(x => x.id === 1).status).toBe('superseded');
        const fresh = pool.reviews.find(x => x.id === 2);
        expect(fresh.status).toBe('pending');
        expect(pool.reviews).toHaveLength(2);
    });

    test('不是 rejected 的不能重审', async () => {
        const pool = makePool({ reviews: [{ id: 1, result_id: 'r', anomaly_id: 1, status: 'pending' }] });
        const r = await review.resubmit(pool, 1, { disposition: 'product_issue' });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NOT_REJECTED');
    });

    test('重审没带趋向 → 拒绝', async () => {
        const pool = makePool({
            reviews: [{ id: 1, result_id: 'res-1', anomaly_id: 1, status: 'rejected' }],
            nextId: 2,
        });
        const r = await review.resubmit(pool, 1, {});
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NO_DISPOSITION');
    });
});

describe('anomaly_review · 裁决投递到会话', () => {
    function decided(over = {}) {
        return Object.assign({
            id: 7, result_id: 'res-1', anomaly_id: 101,
            disposition: 'product_issue', confidence: 'high', status: 'approved',
        }, over);
    }

    test('已入队的动作不单独投递，交给整批下发', async () => {
        // 回归：以前裁决落库就投一次，点「下发整批处理」又投一次，
        // 同一批动作被派了两遍（会话 01a1a1aa 的真实事故）。
        const pool = makePool({ reviews: [decided({ next_action: '["diagnose"]' })] });
        let called = 0;
        const r = await review.deliverDecision(
            { pool, sendPrompt: async () => { called++; return { ok: true }; } }, 7, '');
        expect(called).toBe(0);
        expect(r.notRequired).toBe(true);
        expect(r.queuedOnly).toBe(true);
        expect(pool.reviews[0].delivery_status).toBe('not_required');
    });

    test('通过且无动作 → 提示词说清是产品问题、走 issue，且要求只出草稿', async () => {
        const pool = makePool({ reviews: [decided()] });
        const sent = [];
        const r = await review.deliverDecision(
            { pool, sendPrompt: async (rid, text) => { sent.push([rid, text]); return { ok: true, threadId: 't1' }; } },
            7, '证据充分');
        expect(r.ok).toBe(true);
        expect(sent[0][0]).toBe('res-1');
        expect(sent[0][1]).toContain('#101');
        expect(sent[0][1]).toContain('已通过');
        expect(sent[0][1]).toContain('issue');
        expect(sent[0][1]).toContain('不要直接提交');
        expect(sent[0][1]).toContain('证据充分');
        expect(await pool.reviews[0].delivery_status).toBe('delivered');
    });

    test('非产品问题 → 走经验，不提 issue', async () => {
        const pool = makePool({ reviews: [decided({ disposition: 'non_product_issue' })] });
        let text = '';
        await review.deliverDecision(
            { pool, sendPrompt: async (_, t) => { text = t; return { ok: true }; } }, 7, '');
        expect(text).toContain('经验');
        expect(text).not.toContain('issue 技能');
    });

    test('待定 → 仍按问题走 issue（不确定不等于没问题）', async () => {
        const pool = makePool({ reviews: [decided({ disposition: 'undetermined' })] });
        let text = '';
        await review.deliverDecision(
            { pool, sendPrompt: async (_, t) => { text = t; return { ok: true }; } }, 7, '');
        expect(text).toContain('issue');
    });

    test('驳回但没有动作 → 提示词说清被驳回与理由，不编下一步', async () => {
        const pool = makePool({ reviews: [decided({ status: 'rejected' })] });
        let text = '';
        await review.deliverDecision(
            { pool, sendPrompt: async (_, t) => { text = t; return { ok: true }; } }, 7, '证据链不成立');
        expect(text).toContain('被驳回');
        expect(text).toContain('证据链不成立');
        expect(text).toContain('未指定');
        expect(text).not.toContain('issue 技能');
    });

    test('驳回动作带目标趋向 → 提示词带上目标趋向', async () => {
        const pool = makePool({ reviews: [decided({
            status: 'rejected', next_action: '["change_disposition"]',
            target_disposition: 'product_issue',
        })] });
        let text = '';
        const r = await review.deliverDecision(
            { pool, sendPrompt: async (_, t) => { text = t; return { ok: true }; } }, 7, '应为产品问题');
        // change_disposition 可下发 → 不在此投递，但提示词本身仍要带目标趋向
        expect(r.queuedOnly).toBe(true);
        expect(r.prompt).toContain('product_issue');
        expect(r.prompt).toContain('重新提审');
    });

    test('老数据没有动作 → 如实说"未指定"，不假装有指示', async () => {
        const pool = makePool({ reviews: [decided({ status: 'rejected' })] });
        let text = '';
        await review.deliverDecision(
            { pool, sendPrompt: async (_, t) => { text = t; return { ok: true }; } }, 7, '证据链不成立');
        expect(text).toContain('未指定');
    });

    test('直接关闭 → 不往执行机投递', async () => {
        // close_ignore 入队时就落终态（dispatchable=0），执行机没有任何事可做。
        // 投过去会让它多跑一轮、回一条与本次决策无关的回执。
        const pool = makePool({ reviews: [decided({ status: 'rejected', next_action: '["close_ignore"]' })] });
        let called = 0;
        const r = await review.deliverDecision(
            { pool, sendPrompt: async () => { called++; return { ok: true }; } }, 7, '不是问题');
        expect(called).toBe(0);
        expect(r.ok).toBe(true);
        expect(r.delivered).toBe(false);
        expect(r.notRequired).toBe(true);
        expect(pool.reviews[0].delivery_status).toBe('not_required');
    });

    test('直接关闭 + 其它动作 → 也不在这里投递，等批次一起走', async () => {
        // diagnose 是 dispatchable，它必须从批次出去；如果这里也投，
        // 同一条异常会被派两次。
        const pool = makePool({ reviews: [decided({
            status: 'rejected', next_action: '["close_ignore","diagnose"]' })] });
        let called = 0;
        const r = await review.deliverDecision(
            { pool, sendPrompt: async () => { called++; return { ok: true }; } }, 7, '');
        expect(called).toBe(0);
        expect(r.queuedOnly).toBe(true);
    });

    test('投递失败 → 裁决不回滚，但要记失败原因', async () => {
        const pool = makePool({ reviews: [decided()] });
        const r = await review.deliverDecision(
            { pool, sendPrompt: async () => ({ ok: false, code: 'NO_SESSION', message: '没有会话' }) },
            7, '');
        expect(r.ok).toBe(false);
        expect(r.code).toBe('DELIVERY_FAILED');
        expect(r.httpStatus).toBe(502);
        // 关键：status 还是 approved —— 人已经决定了，投递失败不能改回去
        expect(pool.reviews[0].status).toBe('approved');
        expect(pool.reviews[0].delivery_status).toBe('failed');
        expect(pool.reviews[0].delivery_error).toContain('没有会话');
    });

    test('sendPrompt 抛异常也算投递失败，不冒泡成 500', async () => {
        const pool = makePool({ reviews: [decided()] });
        const r = await review.deliverDecision(
            { pool, sendPrompt: async () => { throw new Error('网络不通'); } }, 7, '');
        expect(r.code).toBe('DELIVERY_FAILED');
        expect(pool.reviews[0].delivery_status).toBe('failed');
    });

    test('没裁决的不能投递', async () => {
        const pool = makePool({ reviews: [decided({ status: 'pending' })] });
        const r = await review.deliverDecision(
            { pool, sendPrompt: async () => ({ ok: true }) }, 7, '');
        expect(r.code).toBe('NOT_DECIDED');
        expect(r.httpStatus).toBe(409);
    });

    test('记录不存在 → 404', async () => {
        const pool = makePool();
        const r = await review.deliverDecision({ pool, sendPrompt: async () => ({ ok: true }) }, 999, '');
        expect(r.httpStatus).toBe(404);
    });
});

describe('anomaly_review · 会话复用', () => {
    test('有原会话 → 复用，带原始上下文', async () => {
        const pool = makePool({ results: { 'res-1': 'thread-abc' } });
        const r = await review.resolveSession(pool, 'res-1');
        expect(r.ok).toBe(true);
        expect(r.reused).toBe(true);
        expect(r.hasContext).toBe(true);
        expect(r.threadId).toBe('thread-abc');
    });

    test('非平台下发（无会话）→ 合法状态，要新建并说明', async () => {
        const pool = makePool({ results: { 'res-2': null } });
        const r = await review.resolveSession(pool, 'res-2');
        // 关键：这不是错误
        expect(r.ok).toBe(true);
        expect(r.reused).toBe(false);
        expect(r.hasContext).toBe(false);
        expect(r.needsNewSession).toBe(true);
        expect(r.note).toContain('没有可复用的原会话');
        expect(r.note).toContain('只能依据报告数据');
    });

    test('结果不存在才 404', async () => {
        const pool = makePool({ results: {} });
        const r = await review.resolveSession(pool, 'res-x');
        expect(r.ok).toBe(false);
        expect(r.httpStatus).toBe(404);
    });

    test('新建会话后回填；已有会话不被覆盖', async () => {
        const pool = makePool({ results: { 'res-3': null, 'res-4': 'keep-me' } });
        const a = await review.bindSession(pool, 'res-3', 'new-thread');
        expect(a.updated).toBe(true);
        expect(pool.results['res-3']).toBe('new-thread');

        const b = await review.bindSession(pool, 'res-4', 'other');
        expect(b.updated).toBe(false);
        expect(pool.results['res-4']).toBe('keep-me');
    });
});

describe('item_action · target_disposition 校验', () => {
    // 之前 target_disposition 只要有值就放过，人可以填任意字符串，
    // 执行机照着执行，最后把非法值填进会写回 anomalies.disposition 的回执里。
    //
    // 「重新诊断」和「按指定方向重新诊断」已合并成一个 diagnose：方向改成可选参数。
    // change_disposition 仍可从 approve/supplement 路径进来，两个动作共用同一段校验。
    const plan = (acts, stage, ctx) => actionLib.planActions(acts, stage, ctx);

    // change_disposition 扁平化后不再出现在任何阶段的可选集里（界面已无入口），
    // 但词表和老数据还在，校验分支不能失效——这里不传 stage，直接测校验本身。
    test('合法目标趋向通过（改定性）', () => {
        expect(plan(['change_disposition'], null,
            { target_disposition: 'non_product_issue' }).ok).toBe(true);
    });

    test('合法目标趋向通过（诊断带方向）', () => {
        expect(plan(['diagnose'], 'reject_fixing',
            { target_disposition: 'product_issue' }).ok).toBe(true);
    });

    test('三个合法值都通过', () => {
        ['product_issue', 'non_product_issue', 'undetermined'].forEach(d => {
            expect(plan(['diagnose'], 'reject_fixing',
                { target_disposition: d }).ok).toBe(true);
        });
    });

    test('非法目标趋向被拒（BAD_TARGET_DISPOSITION）', () => {
        const v = plan(['diagnose'], 'reject_fixing', { target_disposition: 'bogus' });
        expect(v.ok).toBe(false);
        expect(v.code).toBe('BAD_TARGET_DISPOSITION');
    });

    test('诊断不给方向也合法（自由排查）', () => {
        expect(plan(['diagnose'], 'reject_fixing', {}).ok).toBe(true);
    });

    test('改定性和诊断不能同时选 → AMBIGUOUS_TARGET', () => {
        const v = plan(['change_disposition', 'diagnose'],
            null, { target_disposition: 'product_issue' });
        expect(v.ok).toBe(false);
        expect(v.code).toBe('AMBIGUOUS_TARGET');
    });

    test('给了目标趋向但链里没有能消费它的动作（ORPHAN）', () => {
        const v = actionLib.planActions(['gen_issue_draft'], 'supplement',
            { target_disposition: 'product_issue' });
        expect(v.ok).toBe(false);
        expect(v.code).toBe('ORPHAN_TARGET_DISPOSITION');
    });

    test('重新诊断与生成草稿并存、不带方向也通过', () => {
        expect(actionLib.planActions(['diagnose', 'gen_issue_draft'], 'supplement').ok).toBe(true);
    });

    test('VALID_DISPOSITION 与 anomaly_review 的白名单一致', () => {
        expect(actionLib.VALID_DISPOSITION).toEqual(['product_issue', 'non_product_issue', 'undetermined']);
    });

    test('decide 驳回时非法目标趋向 400，不落库', async () => {
        const pool = makePool({
            reviews: [{ id: 1, result_id: 'res-1', anomaly_id: 101, status: 'pending',
                disposition: 'product_issue', processing_state: 'not_required', batch_id: null }],
            anomalies: [{ id: 101, result_id: 'res-1', source_item_key: 'uuid:a1', is_current: 1 }],
            results: { 'res-1': 'thread-1' },
        });
        const r = await review.decide(pool, 1, {
            status: 'rejected', note: '不对',
            action: { action: ['diagnose'], target_disposition: 'nonsense' },
        });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('BAD_TARGET_DISPOSITION');
        expect(pool.reviews.find(x => x.id === 1).status).toBe('pending');
    });

    test('decide 驳回时目标值无对应动作 400（ORPHAN）', async () => {
        const pool = makePool({
            reviews: [{ id: 1, result_id: 'res-1', anomaly_id: 101, status: 'pending',
                disposition: 'product_issue', processing_state: 'not_required', batch_id: null }],
            anomalies: [{ id: 101, result_id: 'res-1', source_item_key: 'uuid:a1', is_current: 1 }],
            results: { 'res-1': 'thread-1' },
        });
        // diagnose 现在能消费方向，所以换成不带方向能力的动作来触发 ORPHAN
        const r = await review.decide(pool, 1, {
            status: 'rejected', note: '不对',
            action: { action: ['gen_issue_draft'], target_disposition: 'product_issue' },
        });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('ORPHAN_TARGET_DISPOSITION');
    });
});
describe('anomaly_review · 通过也要带动作链', () => {
    // 规格：通过之后的下一步可以是 提交issue/提交经验/改草稿/直接关闭，
    // 而且一个问题可以同时提 issue + 提经验。以前通过走"看 disposition
    // 自动三分支"，这两条都做不到。
    test('通过 + 提交issue+提交经验 → 两个都落库（可以同时提）', async () => {
        const pool = makePool({ reviews: [{ id: 1, status: 'pending' }] });
        const r = await review.decide(pool, 1, {
            status: 'approved', stage: 'review_pending_diagnosed',
            action: { action: ['submit_issue', 'submit_exp'], note: null },
        });
        expect(r.ok).toBe(true);
        expect(pool.reviews[0].status).toBe('approved');
        const saved = JSON.parse(pool.reviews[0].next_action);
        expect(saved.sort()).toEqual(['submit_exp', 'submit_issue']);
    });

    test('通过 + 修改后提交：动作与「提交前再复核」一起落库', async () => {
        const pool = makePool({ reviews: [{ id: 1, status: 'pending' }] });
        const r = await review.decide(pool, 1, {
            status: 'approved', stage: 'approve_pending',
            action: {
                action: ['revise_then_submit_issue'], note: '标题太笼统',
                review_before_submit: true,
            },
        });
        expect(r.ok).toBe(true);
        expect(JSON.parse(pool.reviews[0].next_action)).toEqual(['revise_then_submit_issue']);
        expect(pool.reviews[0].review_before_submit).toBe(1);
    });

    test('通过 + 阶段不允许的动作 → ACTION_NOT_ALLOWED，不落库', async () => {
        // 诊断后待审核现在**允许**重新诊断（结论不成立时的出口），
        // 所以用一个真正不在该阶段的动作：生成草稿（还没有产物才给）。
        const pool = makePool({ reviews: [{ id: 1, status: 'pending' }] });
        const r = await review.decide(pool, 1, {
            status: 'approved', stage: 'review_pending_diagnosed',
            action: { action: ['gen_issue_draft'] },
        });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('ACTION_NOT_ALLOWED');
        expect(pool.reviews[0].status).toBe('pending');
    });

    test('通过 + 重新诊断 → 允许（结论不成立时的出口）', async () => {
        const pool = makePool({ reviews: [{ id: 1, status: 'pending' }] });
        const r = await review.decide(pool, 1, {
            status: 'approved', stage: 'review_pending_diagnosed',
            action: { action: ['diagnose'] },
        });
        expect(r.ok).toBe(true);
        expect(JSON.parse(pool.reviews[0].next_action)).toEqual(['diagnose']);
    });

    test('通过不带动作 → 允许（老调用方兼容，不强制）', async () => {
        const pool = makePool({ reviews: [{ id: 1, status: 'pending' }] });
        const r = await review.decide(pool, 1, { status: 'approved' });
        expect(r.ok).toBe(true);
        expect(pool.reviews[0].next_action).toBeNull();
    });

    test('驳回带"只能给通过用"的新词表动作 → 按阶段拒', async () => {
        const pool = makePool({ reviews: [{ id: 1, status: 'pending' }] });
        // submit_exp 只在 item_action 词表里，不是旧词表动作 → 必走阶段闸门
        const r = await review.decide(pool, 1, {
            status: 'rejected', stage: 'reject_fixing', note: 'x',
            action: { action: ['submit_exp'] },
        });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('ACTION_NOT_ALLOWED');
        expect(pool.reviews[0].status).toBe('pending');
    });
});

describe('anomaly_review · 审核列表带出待下发动作', () => {
    // 下发前预览要说清"这批到底送什么"。审核行只有 next_action 一段文字，
    // 说不出是哪几条动作、也没法在预览里逐条撤回——所以列表要把
    // ops_anomaly_action 上未入批的 queued 动作一并带回来。
    test('未入批的 queued 动作按 anomaly_id 挂到 pending_actions', async () => {
        const pool = makePool({
            reviews: [
                { id: 1, result_id: 'res-1', anomaly_id: 101, status: 'approved' },
                { id: 2, result_id: 'res-1', anomaly_id: 102, status: 'pending' },
            ],
            pendingActions: [
                { id: 9, item_id: 7, anomaly_id: 101, action: 'submit_issue', state: 'queued', seq: 0, group_id: 'g1' },
                { id: 10, item_id: 7, anomaly_id: 101, action: 'submit_exp', state: 'queued', seq: 1, group_id: 'g1' },
            ],
        });
        const rows = await review.listByResult(pool, 'res-1');
        const r101 = rows.find(r => r.anomaly_id === 101);
        const r102 = rows.find(r => r.anomaly_id === 102);
        expect(r101.pending_actions.map(a => a.action)).toEqual(['submit_issue', 'submit_exp']);
        expect(r101.pending_actions[0].group_id).toBe('g1');
        // 没有在队动作的条目给空数组，页面不用再判 undefined
        expect(r102.pending_actions).toEqual([]);
    });

    test('已入批或非 queued 的动作不带出来（那是正在跑/已跑完的）', async () => {
        const pool = makePool({
            reviews: [{ id: 1, result_id: 'res-1', anomaly_id: 101, status: 'approved' }],
            pendingActions: [
                { id: 9, item_id: 7, anomaly_id: 101, action: 'submit_issue', state: 'running', seq: 0 },
            ],
        });
        const rows = await review.listByResult(pool, 'res-1');
        expect(rows[0].pending_actions).toEqual([]);
    });

    test('另一份结果的待下发动作不会串进来', async () => {
        const pool = makePool({
            reviews: [{ id: 1, result_id: 'res-1', anomaly_id: 101, status: 'approved' }],
            pendingActions: [
                { id: 9, item_id: 7, result_id: 'res-1', anomaly_id: 101, action: 'submit_issue', state: 'queued', seq: 0 },
                { id: 11, item_id: 8, result_id: 'res-2', anomaly_id: 201, action: 'submit_exp', state: 'queued', seq: 0 },
            ],
        });
        const rows = await review.listByResult(pool, 'res-1');
        expect(rows[0].pending_actions.map(a => a.id)).toEqual([9]);
    });
});
