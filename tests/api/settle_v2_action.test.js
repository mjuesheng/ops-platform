'use strict';

/**
 * `settleV2Action` —— 回执按 action_id 落到动作行。
 *
 * 这里是"执行机的结果能不能真的落回来"的接缝。三条最容易写错、
 * 错了也不报错的规则，逐条钉住：
 *   1. 不属于本批的 action_id 必须拒绝（否则 A 批的回执改了 B 批的动作）；
 *   2. 已到终态的行不被覆盖（重复回执幂等，但也不能把"已提交"改回"驳回"）；
 *   3. 落库顺序：先动作 → 再阶段 → 最后 lifecycle（顺序反了中间态会算错）。
 *
 * syncLifecycle 依赖 abnormalities/reviews/corrections/batches 四张表，
 * 与本节无关，整体 mock 掉——测的是 `settleV2Action` 自己的判断。
 */

jest.mock('../../Service/dfx_platform/review_batch', () => {
    const actual = jest.requireActual('../../Service/dfx_platform/review_batch');
    return actual;
});

const rb = require('../../Service/dfx_platform/review_batch');
const ia = require('../../Service/dfx_platform/item_action');

const { STATE } = ia;

function makePool(seed = {}) {
    const st = {
        actions: seed.actions || [],
        items: seed.items || [],
        anomalies: seed.anomalies || [],
        review: seed.review || null,
        reviews: seed.reviews || [],
        failArtifact: !!seed.failArtifact,
        artifacts: [],
        batches: seed.batches || [],
        queries: [],
    };
    return {
        st,
        async query(sql, params = []) {
            const s = sql.replace(/\s+/g, ' ').trim();
            st.queries.push(s);

            if (/^SELECT a\.id, a\.item_id, a\.action, a\.batch_id, a\.state, a\.review_before_submit, i\.anomaly_id, i\.result_id FROM ops_anomaly_action a JOIN ops_anomaly_item i ON i\.id = a\.item_id WHERE a\.id = \?$/.test(s)) {
                const a = st.actions.find(x => x.id === params[0]);
                if (!a) return [[]];
                const it = st.items.find(i => i.id === a.item_id) || {};
                return [[{
                    id: a.id, item_id: a.item_id, action: a.action,
                    batch_id: a.batch_id, state: a.state,
                    review_before_submit: a.review_before_submit,
                    anomaly_id: it.anomaly_id, result_id: it.result_id,
                }]];
            }
            if (/^SELECT id, action, state, dispatchable FROM ops_anomaly_action WHERE item_id = \? ORDER BY created_at, id$/.test(s)) {
                return [st.actions.filter(a => a.item_id === params[0])];
            }
            if (/^SELECT id, item_id, action FROM ops_anomaly_action WHERE id = \?$/.test(s)) {
                const a = st.actions.find(x => x.id === params[0]);
                return [a ? [{ id: a.id, item_id: a.item_id, action: a.action }] : []];
            }
            if (/^SELECT id FROM ops_anomaly_action WHERE receipt_id = \? AND id <> \?$/.test(s)) {
                return [st.actions.filter(a => a.receipt_id === params[0] && a.id !== params[1])
                    .map(a => ({ id: a.id }))];
            }
            if (/^UPDATE ops_anomaly_action SET state = \?, receipt_id = COALESCE/.test(s)) {
                const [state, receiptId, artifactId, errorText, resultJson, , actionId] = params;
                const a = st.actions.find(x => x.id === actionId);
                if (a) {
                    a.state = state;
                    if (receiptId != null) a.receipt_id = receiptId;
                    if (artifactId != null) a.artifact_id = artifactId;
                    a.error_text = errorText;
                    if (resultJson != null) a.result_json = resultJson;
                }
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^UPDATE ops_anomaly_action SET state = \?, error_text = \? WHERE id = \?$/.test(s)) {
                const a = st.actions.find(x => x.id === params[2]);
                if (a) { a.state = params[0]; a.error_text = params[1]; }
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^UPDATE ops_anomaly_action SET error_text = \? WHERE id = \?$/.test(s)) {
                const a = st.actions.find(x => x.id === params[1]);
                if (a) a.error_text = params[0];
                return [{ affectedRows: a ? 1 : 0 }];
            }
            // lifecycle.close：提交类动作回执真提交了要闭环
            if (/^UPDATE testclaw_anomalies SET lifecycle_state = \?, done_reason = \?, done_at = NOW\((?:, \w+ = \?)*\) WHERE id = \?$/.test(s)
                || /^UPDATE testclaw_anomalies SET lifecycle_state = \?, done_reason = \?, done_at = NOW\(\)/.test(s)) {
                const id = params[params.length - 1];
                const an = st.anomalies.find(x => x.id === id);
                if (an) {
                    an.lifecycle_state = 'done';
                    an.done_reason = params[1];
                    const urls = params.slice(2, -1);
                    if (urls.length) an.issue_url = urls[0];
                }
                return [{ affectedRows: an ? 1 : 0 }];
            }
            if (/^UPDATE ops_anomaly_action SET artifact_id = \? WHERE id = \?$/.test(s)) {
                const a = st.actions.find(x => x.id === params[1]);
                if (a) a.artifact_id = params[0];
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^UPDATE testclaw_anomalies SET disposition = \?, disposition_evidence = \?, disposition_argument = \?, diagnosis_note = \? WHERE id = \?$/.test(s)) {
                const an = st.anomalies.find(x => x.id === params[4]);
                if (an) {
                    an.disposition = params[0];
                    an.disposition_evidence = params[1];
                    an.disposition_argument = params[2];
                    an.diagnosis_note = params[3];
                }
                return [{ affectedRows: an ? 1 : 0 }];
            }
            if (/^UPDATE ops_anomaly_item SET diagnose_state = \?, diagnose_summary_json = \? WHERE id = \?$/.test(s)) {
                const it = st.items.find(i => i.id === params[2]);
                if (it) {
                    it.diagnose_state = params[0];
                    it.diagnose_summary_json = params[1];
                }
                return [{ affectedRows: it ? 1 : 0 }];
            }
            if (/^SELECT state, COUNT\(\*\) n FROM ops_anomaly_action WHERE batch_id = \? GROUP BY state$/.test(s)) {
                const counts = {};
                st.actions.filter(a => a.batch_id === params[0])
                    .forEach(a => { counts[a.state] = (counts[a.state] || 0) + 1; });
                return [Object.entries(counts).map(([state, n]) => ({ state, n }))];
            }
            if (/^UPDATE ops_review_batch SET /.test(s)) return [{ affectedRows: 1 }];
            if (/^SELECT result_id FROM ops_review_batch WHERE id = \?$/.test(s)) {
                const b = st.batches.find(x => x.id === params[0]);
                return [b ? [{ result_id: b.result_id }] : []];
            }
            if (/^SELECT id FROM ops_review_batch WHERE result_id = \? AND status = 'processing' AND id <> \? LIMIT 1$/.test(s)) {
                return [st.batches.filter(b => b.result_id === params[0]
                    && b.status === 'processing' && b.id !== params[1]).slice(0, 1).map(b => ({ id: b.id }))];
            }
            if (/^UPDATE testclaw_results_new SET env_status = 'completed' WHERE result_id = \?$/.test(s)) {
                return [{ affectedRows: 1 }];
            }
            if (/^INSERT INTO ops_anomaly_artifact/.test(s)) {
                if (st.failArtifact) throw new Error('mock insert failed');
                const id = 9000 + st.artifacts.length;
                st.artifacts.push({ id, params });
                return [{ insertId: id }];
            }
            if (/^SELECT stage FROM ops_anomaly_item WHERE id = \?$/.test(s)) {
                const it = st.items.find(i => i.id === params[0]);
                return [it ? [{ stage: it.stage || 'queued' }] : []];
            }
            // syncLifecycle 的四张表读取：给空集，让它安静地什么都不做
            if (/^SELECT id, result_id, lifecycle_state/.test(s)) return [[]];
            if (/SELECT id, status FROM ops_anomaly_review/.test(s)) {
                return [st.review ? [{ id: st.review.id, status: st.review.status }] : []];
            }
            if (/UPDATE ops_anomaly_review\s+SET diverged = 1/.test(s)) {
                if (st.review) {
                    st.review.diverged = 1;
                    st.review.diverged_reason = params[0];
                }
                return [{ affectedRows: st.review ? 1 : 0 }];
            }
            if (/UPDATE ops_anomaly_review\s+SET status = 'pending'/.test(s)) {
                if (st.review) {
                    st.review.status = 'pending';
                    st.review.decided_by = null;
                }
                return [{ affectedRows: st.review ? 1 : 0 }];
            }
            // 草稿回流：ensureReviewRow 的 pending/done 判重与建行
            if (/^SELECT id FROM ops_anomaly_review WHERE result_id = \? AND anomaly_id = \? AND status = 'pending'/.test(s)) {
                return [st.reviews.filter(r => r.result_id === params[0]
                    && r.anomaly_id === params[1] && r.status === 'pending').slice(0, 1)];
            }
            if (/^SELECT id FROM ops_anomaly_review WHERE result_id = \? AND anomaly_id = \? AND processing_state = 'done'/.test(s)) {
                return [st.reviews.filter(r => r.result_id === params[0]
                    && r.anomaly_id === params[1] && r.processing_state === 'done').slice(0, 1)];
            }
            if (/^INSERT INTO ops_anomaly_review/.test(s)) {
                const row = {
                    id: 7000 + st.reviews.length, result_id: params[0], anomaly_id: params[1],
                    disposition: params[2], prompt_used: params[6], status: 'pending',
                };
                st.reviews.push(row);
                return [{ insertId: row.id, affectedRows: 1 }];
            }
            if (/^UPDATE ops_anomaly_item SET process_state = 'pending' WHERE id = \?$/.test(s)) {
                const it = st.items.find(i => i.id === params[0]);
                if (it) it.process_state = 'pending';
                return [{ affectedRows: it ? 1 : 0 }];
            }
            if (/^SELECT id, result_id, source_uuid, type, description, verdict,/.test(s)) {
                const an = st.anomalies.find(x => x.id === params[0]);
                return [an ? [an] : []];
            }
            if (/FROM ops_anomaly_review WHERE anomaly_id = \?/.test(s)) return [[]];
            if (/FROM ops_anomaly_correction WHERE anomaly_id = \?/.test(s)) return [[]];
            if (/FROM ops_anomaly_artifact WHERE anomaly_id = \?/.test(s)) return [[]];
            if (/^SELECT \* FROM ops_review_batch WHERE id IN/.test(s)) return [[]];
            if (/^UPDATE ops_anomaly_item SET stage = \? WHERE id = \?$/.test(s)) {
                const it = st.items.find(i => i.id === params[1]);
                if (it) it.stage = params[0];
                return [{ affectedRows: 1 }];
            }
            if (/^SELECT id, diagnose_state, process_state FROM ops_anomaly_item WHERE id = \?$/.test(s)) {
                const it = st.items.find(i => i.id === params[0]);
                return [it ? [{ id: it.id, diagnose_state: it.diagnose_state,
                    process_state: it.process_state || 'pending' }] : []];
            }
            // 未预期的 SQL 一律抛错：多余语句会立刻暴露，而不是静默返回空
            throw new Error(`未预期的 SQL: ${s}`);
        },
    };
}

const rc = (over = {}) => Object.assign({
    actionId: 500, receiptId: 'rc-1', kind: 'diagnosis', outcome: 'ok',
    diverged: false, payload: { disposition: 'product_issue', evidence: ['e1'] },
}, over);

const seedOf = (over = {}) => Object.assign({
    items: [{ id: 1, anomaly_id: 234, result_id: 'r1', diagnose_state: 'none', stage: 'queued' }],
    anomalies: [{ id: 234, disposition: null, disposition_evidence: null, diagnosis_note: null }],
    actions: [{
        id: 500, item_id: 1, action: 'diagnose', state: STATE.RUNNING,
        batch_id: 12, seq: 0, group_id: 'g1', dispatchable: 1,
    }],
    batches: [{ id: 12, result_id: 'r1', status: 'processing' }],
}, over);

describe('settleV2Action · 定位', () => {
    test('action_id 不存在 → null（调用方要能退回老的定位路径）', async () => {
        const pool = makePool(seedOf());
        await expect(rb.settleV2Action(pool, 12, rc({ actionId: 99999 }))).resolves.toBeNull();
    });

    test('动作不属于这个批 → null，且不改任何状态', async () => {
        const pool = makePool(seedOf());
        const r = await rb.settleV2Action(pool, 99, rc());
        expect(r).toBeNull();
        // 关键：B 批的回执不许动 A 批的动作
        expect(pool.st.actions[0].state).toBe(STATE.RUNNING);
    });
});

describe('settleV2Action · 落库', () => {
    test('diagnosis 回执 → diagnosed，并写回异常与 diagnose_state', async () => {
        const pool = makePool(seedOf());
        const r = await rb.settleV2Action(pool, 12, rc());
        expect(r.ok).toBe(true);
        expect(pool.st.actions[0].state).toBe(STATE.DIAGNOSED);
        expect(pool.st.anomalies[0].disposition).toBe('product_issue');
        // 诊断跑过了，diagnose_state 必须跟着走，否则阶段永远停在"未诊断"
        expect(pool.st.items[0].diagnose_state).toBe('settled');
    });

    test('undetermined 的诊断 → diagnose_state=undetermined（不能压成 settled）', async () => {
        const pool = makePool(seedOf());
        await rb.settleV2Action(pool, 12, rc({
            payload: { disposition: 'undetermined', evidence: ['e'], blocked_reason: '缺 dmesg' },
        }));
        expect(pool.st.items[0].diagnose_state).toBe('undetermined');
    });

    test('已到终态的动作不被覆盖（重复回执幂等但不可倒退）', async () => {
        const pool = makePool(seedOf({
            actions: [{
                id: 500, item_id: 1, action: 'submit_issue', state: STATE.ISSUE_VALID,
                batch_id: 12, seq: 0, group_id: 'g1', dispatchable: 1,
            }],
        }));
        const r = await rb.settleV2Action(pool, 12, rc({ kind: 'error', outcome: 'error', payload: { error: 'x' } }));
        expect(r.ok).toBe(true);
        expect(r.duplicate).toBe(true);
        expect(pool.st.actions[0].state).toBe(STATE.ISSUE_VALID);
    });

    test('非法组合（草稿动作报"已提交"）→ 前置校验拒掉，不落库', async () => {
        const pool = makePool(seedOf({
            actions: [{
                id: 500, item_id: 1, action: 'gen_issue_draft', state: STATE.RUNNING,
                batch_id: 12, seq: 0, group_id: 'g1', dispatchable: 1,
            }],
        }));
        // kind=experience_draft 对 gen_issue_draft 是非法：它只能产出 issue 草稿
        const r = await rb.settleV2Action(pool, 12, rc({
            kind: 'experience_draft', payload: { title: 't', body_md: 'b' },
        }));
        expect(r.ok).toBe(false);
        expect(pool.st.actions[0].state).toBe(STATE.RUNNING);
    });

    test('issue 回执建产物，并回填 artifact_id 指回动作', async () => {
        const pool = makePool(seedOf({
            actions: [{
                id: 500, item_id: 1, action: 'gen_issue_draft', state: STATE.RUNNING,
                batch_id: 12, seq: 0, group_id: 'g1', dispatchable: 1,
            }],
        }));
        const r = await rb.settleV2Action(pool, 12, rc({
            kind: 'issue', payload: { title: '数据库连接泄漏', body_md: '# 现象' },
        }));
        expect(r.ok).toBe(true);
        expect(pool.st.artifacts).toHaveLength(1);
        expect(pool.st.actions[0].artifact_id).toBe(9000);
    });

    // 真实事故（结果 6171 的异常 73535/73537）：经验判定 manual_processing（无需处理），
    // 但重新诊断带回 product_issue + issue 草稿。deriveStage 算 approve_pending，
    // 页面却按 process_state=none_needed 渲染「待人工处理」——草稿看不到也提交不了。
    test('「无需处理」条目重新诊断出草稿 → 补审核行并翻回 pending', async () => {
        const pool = makePool(seedOf({
            items: [{ id: 1, anomaly_id: 234, result_id: 'r1',
                diagnose_state: 'none', process_state: 'none_needed', stage: 'no_review' }],
            anomalies: [{ id: 234, result_id: 'r1', verdict: 'manual_processing',
                disposition: null, disposition_evidence: null, diagnosis_note: null }],
        }));
        const r = await rb.settleV2Action(pool, 12, rc({
            kind: 'diagnosis',
            payload: {
                disposition: 'product_issue', evidence: ['e1'],
                issue_draft: { title: '存储快照检查误报', body_md: '# 现象' },
            },
        }));
        expect(r.ok).toBe(true);
        expect(pool.st.artifacts).toHaveLength(1);
        // 补了 pending 审核行，草稿才有裁决/提交入口
        expect(pool.st.reviews).toHaveLength(1);
        expect(pool.st.reviews[0]).toMatchObject({
            result_id: 'r1', anomaly_id: 234, disposition: 'product_issue', status: 'pending',
        });
        // process_state 翻回 pending，阶段重算成 approve_pending（草稿等人决定）
        expect(pool.st.items[0].process_state).toBe('pending');
        expect(pool.st.items[0].stage).toBe('approve_pending');
    });

    test('「待处理」条目出草稿不重复建审核行（不能误伤正常裁决）', async () => {
        const pool = makePool(seedOf({
            anomalies: [{ id: 234, result_id: 'r1', verdict: 'suspected_bug',
                disposition: null, disposition_evidence: null, diagnosis_note: null }],
        }));
        await rb.settleV2Action(pool, 12, rc({
            kind: 'diagnosis',
            payload: {
                disposition: 'product_issue', evidence: ['e1'],
                issue_draft: { title: 't', body_md: 'b' },
            },
        }));
        expect(pool.st.reviews).toHaveLength(0);
        expect(pool.st.items[0].process_state).toBeUndefined();
    });

    // 真实事故（anomaly 271）：执行机按 submit_issue 真建了 GitLab issue 并回报，
    // 平台又把这份回执建成 proposed 草稿 → 详情页「已提交」+「提交」两个入口同屏，
    // 异常永远不闭环。
    test('submit_issue 带 issue_url → 不再建待提交草稿，直接落 issue_valid', async () => {
        const pool = makePool(seedOf({
            actions: [{
                id: 500, item_id: 1, action: 'submit_issue', state: STATE.RUNNING,
                batch_id: 12, seq: 0, group_id: 'g1', dispatchable: 1,
            }],
        }));
        const r = await rb.settleV2Action(pool, 12, rc({
            kind: 'issue', payload: {
                issue_url: 'http://mq.code.sangfor.org/52253/dfx-issues/issues/892',
                project: '52253/dfx-issues', issue_iid: 892,
            },
        }));
        expect(r.ok).toBe(true);
        expect(pool.st.actions[0].state).toBe(STATE.ISSUE_VALID);
        expect(pool.st.artifacts).toHaveLength(0);
    });

    test('revise_then_submit_exp 勾复核、只回正文 → 仍落草稿等人复核', async () => {
        const pool = makePool(seedOf({
            items: [{ id: 1, anomaly_id: 234, result_id: 'r1',
                diagnose_state: 'settled', stage: 'queued' }],
            actions: [{
                id: 501, item_id: 1, action: 'revise_then_submit_exp', state: STATE.RUNNING,
                batch_id: 12, seq: 0, group_id: 'g1', dispatchable: 1,
                review_before_submit: 1,
            }],
        }));
        const r = await rb.settleV2Action(pool, 12, rc({
            actionId: 501,
            kind: 'experience_draft', outcome: 'ok',
            payload: { title: '草稿标题', body_md: '## 现象\n内容' },
        }));
        expect(r.ok).toBe(true);
        expect(pool.st.actions[0].state).toBe(STATE.EXP_DRAFT_READY);
        expect(pool.st.artifacts).toHaveLength(1);
        expect(String(pool.st.actions[0].error_text || '')).not.toContain('提交前再复核');
    });

    // 真实事故（anomaly 67481）：revise_then_submit_exp 勾了「提交前再复核」，
    // 执行机却已经推送成功并带 experience_id 回来。平台按复核把目标当成草稿态，
    // 又找不到草稿 id，把成功回执降级成 failed → 执行机重试重复提交同一经验。
    test('revise_then_submit_exp 勾复核但回执已带 experience_id → 落已提交并闭环', async () => {
        const pool = makePool(seedOf({
            items: [{ id: 1, anomaly_id: 234, result_id: 'r1',
                diagnose_state: 'settled', stage: 'queued' }],
            actions: [{
                id: 500, item_id: 1, action: 'revise_then_submit_exp', state: STATE.RUNNING,
                batch_id: 12, seq: 0, group_id: 'g1', dispatchable: 1,
                review_before_submit: 1,
            }],
        }));
        const r = await rb.settleV2Action(pool, 12, rc({
            kind: 'experience_draft', outcome: 'ok',
            payload: {
                experience_id: 'cbf03e7e',
                commit: '7aa9967ee32a94591c7dab0a7e2e2fe950da6cc6',
                stage: 'pushed',
            },
        }));
        expect(r.ok).toBe(true);
        expect(pool.st.actions[0].state).toBe(STATE.EXP_SUBMITTED);
        // 不再被降级成草稿失败，但执行机跳过复核这件事要留痕
        expect(String(pool.st.actions[0].error_text || '')).not.toContain('未创建成功');
        expect(String(pool.st.actions[0].error_text || '')).toContain('提交前再复核');
        expect(pool.st.anomalies[0].lifecycle_state).toBe('done');
    });

    test('gen_issue_draft 却带了 issue_url → 照常建草稿，但把冲突写进 error_text', async () => {
        const pool = makePool(seedOf({
            actions: [{
                id: 500, item_id: 1, action: 'gen_issue_draft', state: STATE.RUNNING,
                batch_id: 12, seq: 0, group_id: 'g1', dispatchable: 1,
            }],
        }));
        await rb.settleV2Action(pool, 12, rc({
            kind: 'issue', payload: {
                title: 't', body_md: 'b', issue_url: 'http://x/1',
            },
        }));
        expect(pool.st.artifacts).toHaveLength(1);
        expect(String(pool.st.actions[0].error_text)).toContain('issue_url');
    });

    test('outcome=error → failed，阶段进驳回修正', async () => {
        const pool = makePool(seedOf());
        const r = await rb.settleV2Action(pool, 12, rc({
            kind: 'error', outcome: 'error', payload: { error: '缺 token' },
        }));
        expect(pool.st.actions[0].state).toBe(STATE.FAILED);
        expect(pool.st.actions[0].error_text).toBe('缺 token');
    });

    test('diverged → 不算失败，按结论落 diagnosed，差异留在回执和审核行上', async () => {
        const pool = makePool(seedOf());
        await rb.settleV2Action(pool, 12, rc({
            diverged: true, divergedReason: '结论相反',
            payload: { disposition: 'non_product_issue', evidence: ['iSCSI no route'],
                       summary: '证据指向存储链路' },
        }));
        expect(pool.st.actions[0].state).toBe(STATE.DIAGNOSED);
        const saved = JSON.parse(pool.st.actions[0].result_json);
        expect(saved.diverged).toBe(true);
        expect(saved.diverged_reason).toBe('结论相反');
    });

    test('失败回执的正文落库，不只留一行 error_text', async () => {
        // 回归：以前只写 error_text，summary / evidence 在 V2 路径上全丢，
        // 人在「需要你给下一步指示」面板里看不到 AI 查到了什么。
        const pool = makePool(seedOf());
        await rb.settleV2Action(pool, 12, rc({
            kind: 'error', outcome: 'error',
            payload: { error: 'ssh 超时', summary: '连不上 10.103.94.203' },
        }));
        const saved = JSON.parse(pool.st.actions[0].result_json);
        expect(saved.error).toBe('ssh 超时');
        expect(saved.summary).toBe('连不上 10.103.94.203');
    });

    test('发散回执落 diverged_reason 与 evidence', async () => {
        const pool = makePool(seedOf());
        await rb.settleV2Action(pool, 12, rc({
            diverged: true, divergedReason: '日志只有一次性噪音',
            payload: { disposition: 'non_product_issue', summary: '未发现可复用模式',
                       evidence: ['只出现 1 次'] },
        }));
        const saved = JSON.parse(pool.st.actions[0].result_json);
        expect(saved.diverged).toBe(true);
        expect(saved.diverged_reason).toBe('日志只有一次性噪音');
        expect(saved.evidence).toEqual(['只出现 1 次']);
    });

    test('说交了草稿但产物没落库 → 降级为已诊断并退回审核，不留死状态', async () => {
        const pool = makePool(seedOf({
            failArtifact: true,
            review: { id: 78, status: 'approved', diverged: 0, diverged_reason: null },
        }));
        await rb.settleV2Action(pool, 12, rc({
            kind: 'diagnosis',
            payload: { disposition: 'product_issue', evidence: ['e'], summary: 's',
                       issue_draft: { title: '草稿', body_md: '正文' } },
        }));
        expect(pool.st.actions[0].state).toBe('diagnosed');
        expect(pool.st.actions[0].error_text).toContain('草稿未入库');
        expect(pool.st.review.status).toBe('pending');
    });

    test('发散回执把审核行退回 pending，人走正常审核而不是只能重新下发', async () => {
        const pool = makePool(seedOf({
            review: { id: 77, status: 'rejected', diverged: 0, diverged_reason: null },
        }));
        await rb.settleV2Action(pool, 12, rc({
            diverged: true, divergedReason: '结论相反',
            payload: { disposition: 'non_product_issue', evidence: ['iSCSI no route'],
                       summary: '证据指向存储链路' },
        }));
        expect(pool.st.review.status).toBe('pending');
        expect(pool.st.review.decided_by).toBeNull();
        expect(pool.st.review.diverged).toBe(1);
        expect(pool.st.review.diverged_reason).toBe('结论相反');
    });

    test('发散的非产品结论不自动闭环，等人工裁决', async () => {
        const pool = makePool(seedOf());
        await rb.settleV2Action(pool, 12, rc({
            diverged: true, divergedReason: '结论相反',
            payload: { disposition: 'non_product_issue', evidence: ['e'], summary: 's' },
        }));
        expect(pool.st.items[0].diagnose_state).toBe('settled');
        // 未发散的同类回执才允许直接判"无效"）
        expect(pool.st.queries.some(q => /UPDATE testclaw_anomalies[\s\S]*lifecycle_state/.test(q)))
            .toBe(false);
    });
});

describe('settleV2Action · 顺序', () => {
    test('先落动作，再重算阶段（顺序反了会在中间态上算错）', async () => {
        const pool = makePool(seedOf());
        await rb.settleV2Action(pool, 12, rc());
        const idxUpdate = pool.st.queries.findIndex(q =>
            /^UPDATE ops_anomaly_action SET state = \?, receipt_id = COALESCE/.test(q.replace(/\s+/g, ' ')));
        const idxRefresh = pool.st.queries.findIndex(q =>
            /^UPDATE ops_anomaly_item SET stage = \?/.test(q.replace(/\s+/g, ' ')));
        expect(idxUpdate).toBeGreaterThan(-1);
        expect(idxRefresh).toBeGreaterThan(idxUpdate);
    });

    test('批进度重算在动作落库之后', async () => {
        const pool = makePool(seedOf());
        await rb.settleV2Action(pool, 12, rc());
        const idxAct = pool.st.queries.findIndex(q =>
            /^UPDATE ops_anomaly_action SET state/.test(q));
        const idxBatch = pool.st.queries.findIndex(q =>
            /^SELECT state, COUNT\(\*\) n FROM ops_anomaly_action/.test(q.replace(/\s+/g, ' ')));
        expect(idxBatch).toBeGreaterThan(idxAct);
    });
});

describe('recomputeV2Batch · 分母', () => {
    test('cancelled 不计入分母（否则批永远收不了尾）', async () => {
        const pool = makePool({
            actions: [
                { id: 1, item_id: 1, action: 'diagnose', state: 'diagnosed', batch_id: 12 },
                { id: 2, item_id: 1, action: 'submit_issue', state: 'cancelled', batch_id: 12 },
            ],
            batches: [{ id: 12, result_id: 'r1', status: 'processing' }],
        });
        const r = await rb.recomputeV2Batch(pool, 12);
        expect(r.total).toBe(1);
        expect(r.done).toBe(1);
        expect(r.status).toBe('completed');
    });

    test('全 cancelled → 批也收尾（分母为 0 不是"永远处理中"）', async () => {
        const pool = makePool({
            actions: [{ id: 1, item_id: 1, action: 'diagnose', state: 'cancelled', batch_id: 12 }],
            batches: [{ id: 12, result_id: 'r1', status: 'processing' }],
        });
        const r = await rb.recomputeV2Batch(pool, 12);
        expect(r.total).toBe(0);
        expect(r.pendingLeft).toBe(0);
        expect(r.status).toBe('completed');
    });

    test('有 failed → partial_failed，不是 completed', async () => {
        const pool = makePool({
            actions: [
                { id: 1, item_id: 1, action: 'diagnose', state: 'diagnosed', batch_id: 12 },
                { id: 2, item_id: 1, action: 'submit_issue', state: 'failed', batch_id: 12 },
            ],
            batches: [{ id: 12, result_id: 'r1', status: 'processing' }],
        });
        const r = await rb.recomputeV2Batch(pool, 12);
        expect(r.status).toBe('partial_failed');
        expect(r.failed).toBe(1);
    });

    test('还有 running → 保持 processing', async () => {
        const pool = makePool({
            actions: [
                { id: 1, item_id: 1, action: 'diagnose', state: 'diagnosed', batch_id: 12 },
                { id: 2, item_id: 1, action: 'submit_issue', state: 'running', batch_id: 12 },
            ],
            batches: [{ id: 12, result_id: 'r1', status: 'processing' }],
        });
        const r = await rb.recomputeV2Batch(pool, 12);
        expect(r.status).toBe('processing');
        expect(r.pendingLeft).toBe(1);
    });
});
