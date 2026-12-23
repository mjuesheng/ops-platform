'use strict';

/**
 * 审核状态三分类计数（待处理 / AI处理中 / 已闭环）。
 *
 * 这是列表页「审核状态」列的数字来源，也是详情页 tcReviewStatus3 的口径基准。
 * 最要紧的一条：三类之和必须等于异常总数——列表上要显示 "6 / 9" 这种
 * 可自证的分数，少一个数字用户就不知道剩下那条哪去了。
 */

const { computeStageCounts, classifyStage } = require('../../Service/dfx_platform/result_stage');

// deriveStage 认的状态值（见 Service/dfx_platform/item_action.js）
const A = {
    closed: [{ id: 1, action: 'submit_issue', state: 'issue_valid' }],
    running: [{ id: 1, action: 'diagnose', state: 'running' }],
    queued: [{ id: 1, action: 'diagnose', state: 'queued' }],
};

/** 造一条异常 + 可选 item/审核行 */
function build({ anomalies, items = {}, actions = {}, reviews = {} }) {
    const itemByAnomaly = new Map();
    for (const [anomalyId, it] of Object.entries(items)) itemByAnomaly.set(Number(anomalyId), it);
    return { anomalies, itemByAnomaly, actionsByItem: actions, reviewRowsByAnomaly: reviews };
}

function anomaliesOf(n) {
    return Array.from({ length: n }, (_, i) => ({ id: i + 1, verdict: 'pending' }));
}

describe('computeStageCounts · 基础分类', () => {
    test('没有异常 → 全 0', () => {
        expect(computeStageCounts(build({ anomalies: [] })))
            .toEqual({ pending: 0, untouched: 0, followup: 0, queued: 0, processing: 0, done: 0, closed: 0, skipped: 0, without_item: 0 });
    });

    test('全部闭环（动作到终态）→ 全算已闭环', () => {
        const r = computeStageCounts(build({
            anomalies: anomaliesOf(3),
            items: { 1: { id: 11, diagnose_state: 'done', process_state: 'review' },
                     2: { id: 12, diagnose_state: 'done', process_state: 'review' },
                     3: { id: 13, diagnose_state: 'done', process_state: 'review' } },
            actions: { 11: A.closed, 12: A.closed, 13: A.closed },
        }));
        expect(r).toEqual({ pending: 0, untouched: 0, followup: 0, queued: 0, processing: 0, done: 3, closed: 3, skipped: 0, without_item: 0 });
    });

    test('全部「无需处理」→ 全算已闭环', () => {
        const r = computeStageCounts(build({
            anomalies: anomaliesOf(2),
            items: { 1: { id: 11, process_state: 'none_needed' },
                     2: { id: 12, process_state: 'none_needed' } },
        }));
        expect(r).toEqual({ pending: 0, untouched: 0, followup: 0, queued: 0, processing: 0, done: 2, closed: 0, skipped: 2, without_item: 0 });
    });

    test('无审核行 + AI 在跑 → 处理中', () => {
        const r = computeStageCounts(build({
            anomalies: anomaliesOf(1),
            items: { 1: { id: 11, diagnose_state: 'done', process_state: 'review' } },
            actions: { 11: A.running },
        }));
        expect(r.processing).toBe(1);
    });

    test('无审核行 + 动作排队中 → 待处理（不是等待中的"处理中"）', () => {
        // 排队的动作还没下发，得有人/调度去推
        const r = computeStageCounts(build({
            anomalies: anomaliesOf(1),
            items: { 1: { id: 11, diagnose_state: 'done', process_state: 'review' } },
            actions: { 11: A.queued },
        }));
        expect(r.pending).toBe(1);
    });
});

describe('computeStageCounts · 审核行优先', () => {
    const item = { id: 11, diagnose_state: 'done', process_state: 'review' };

    test('审核行 pending → 待处理', () => {
        const r = computeStageCounts(build({
            anomalies: anomaliesOf(1),
            items: { 1: item },
            reviews: { 1: [{ id: 1, status: 'pending', processing_state: null }] },
        }));
        expect(r.pending).toBe(1);
    });

    test('审核行 done 但 stage 未终结 → 待处理（stage 优先，别被旧审核行骗了）', () => {
        // 实测：一个异常「修改后提交」失败后 stage=reject_fixing（需重新指示），
        // 但审核行是上一轮留下的 approved/done。若先看审核行，它会被算成已闭环，
        // 于是整张表看起来"全部闭环"，而实际还等着人重新指示。
        const r = computeStageCounts(build({
            anomalies: anomaliesOf(1),
            items: { 1: { id: 11, diagnose_state: 'done', process_state: 'review' } },
            actions: { 11: [{ id: 1, action: 'revise_then_submit_issue', state: 'failed' }] },
            reviews: { 1: [{ id: 1, status: 'approved', processing_state: 'done' }] },
        }));
        expect(r.pending).toBe(1);
        expect(r.done).toBe(0);
    });

    test('审核行 processing_state=processing → 处理中', () => {
        const r = computeStageCounts(build({
            anomalies: anomaliesOf(1),
            items: { 1: item },
            reviews: { 1: [{ id: 1, status: 'approved', processing_state: 'processing' }] },
        }));
        expect(r.processing).toBe(1);
    });

    test('审核行已裁决但未入批 → 待处理（兜底，不能凭空消失）', () => {
        const r = computeStageCounts(build({
            anomalies: anomaliesOf(1),
            items: { 1: item },
            reviews: { 1: [{ id: 1, status: 'approved', processing_state: null, batch_id: null }] },
        }));
        expect(r.pending).toBe(1);
    });

    test('多条审核行取最后一条（与 listByResult 排序一致）', () => {
        // 排序为 pending 优先、id 升序；最后一条是 pending → 待处理
        const r = computeStageCounts(build({
            anomalies: anomaliesOf(1),
            items: { 1: item },
            reviews: { 1: [
                { id: 1, status: 'approved', processing_state: 'done' },
                { id: 2, status: 'pending', processing_state: null },
            ] },
        }));
        expect(r.pending).toBe(1);
        expect(r.done).toBe(0);
    });
});

describe('computeStageCounts · 边界', () => {
    test('缺少 item 的旧数据 → 算待处理，并计入 without_item', () => {
        const r = computeStageCounts(build({
            anomalies: anomaliesOf(2),
            items: { 1: { id: 11, process_state: 'none_needed' } },
        }));
        expect(r.done).toBe(1);
        expect(r.pending).toBe(1);
        expect(r.without_item).toBe(1);
    });

    test('closed 优先于审核行 pending：已闭环的异常不因残留审核行回到待处理', () => {
        // 这是最容易搞错的一处：异常动作链已到终态，但历史上留了条 pending 审核行
        const r = computeStageCounts(build({
            anomalies: anomaliesOf(1),
            items: { 1: { id: 11, diagnose_state: 'done', process_state: 'review' } },
            actions: { 11: A.closed },
            reviews: { 1: [{ id: 1, status: 'pending', processing_state: null }] },
        }));
        expect(r.done).toBe(1);
        expect(r.pending).toBe(0);
    });

    test('三数之和恒等于异常总数（混合数据）', () => {
        const r = computeStageCounts(build({
            anomalies: anomaliesOf(10),
            items: {
                1: { id: 11, process_state: 'none_needed' },                 // done
                2: { id: 12, process_state: 'none_needed' },                 // done
                3: { id: 13, diagnose_state: 'done', process_state: 'review' }, // done (closed)
                4: { id: 14, diagnose_state: 'done', process_state: 'review' }, // processing (running)
                5: { id: 15, diagnose_state: 'done', process_state: 'review' }, // pending (queued)
                6: { id: 16, diagnose_state: 'done', process_state: 'review' }, // pending (审核行 pending)
                7: { id: 17, diagnose_state: 'done', process_state: 'review' }, // pending (审核行 done 但 stage 未终结)
                // 8 无 item
                // 9 无 item
                // 10 无 item
            },
            actions: { 13: A.closed, 14: A.running, 15: A.queued },
            reviews: {
                6: [{ id: 1, status: 'pending', processing_state: null }],
                7: [{ id: 1, status: 'approved', processing_state: 'done' }],
            },
        }));
        expect(r.done + r.processing + r.pending).toBe(10);
        // stage 优先：第 7 条虽有 done 审核行，但 stage 仍是 review_pending_undiagnosed
        expect(r.done).toBe(3);
        expect(r.closed).toBe(1);
        expect(r.skipped).toBe(2);
        expect(r.processing).toBe(1);
        expect(r.pending).toBe(6);
        expect(r.without_item).toBe(3);
    });

    test('分类与经验判定（verdict）无关：同一结论也可处于不同审核阶段', () => {
        const r = computeStageCounts(build({
            anomalies: [
                { id: 1, verdict: 'suspected_bug' },
                { id: 2, verdict: 'suspected_bug' },
            ],
            items: { 1: { id: 11, process_state: 'none_needed' } },
        }));
        // 一条闭环、一条待处理，verdict 相同不影响
        expect(r.done).toBe(1);
        expect(r.pending).toBe(1);
    });

    test('空/畸形输入不抛错', () => {
        const zero = { pending: 0, untouched: 0, followup: 0, queued: 0, processing: 0, done: 0, closed: 0, skipped: 0, without_item: 0 };
        expect(computeStageCounts(null)).toEqual(zero);
        expect(computeStageCounts({})).toEqual(zero);
    });
});

describe('computeStageCounts · 倒着推：先认不用处理，剩下都是待处理', () => {
    // 用户定的口径：已闭环 + 无需处理 = 不用处理；其余一律待处理。
    // 这样不用逐类去认"哪些算待处理"，漏认一类也不会凭空少一条。
    const mk = ({ verdict, processState, actions, review }) => ({
        anomalies: [{ id: 1, verdict }],
        itemByAnomaly: processState === undefined ? new Map() : new Map([[1, { id: 11, process_state: processState }]]),
        actionsByItem: actions ? { 11: actions } : {},
        reviewRowsByAnomaly: review ? { 1: [review] } : {},
    });

    test('无需处理 + 已知BUG → 不用处理', () => {
        expect(computeStageCounts(mk({ verdict: 'known_bug', processState: 'none_needed' })).done).toBe(1);
    });

    test('无需处理 + 已知非BUG → 不用处理', () => {
        expect(computeStageCounts(mk({ verdict: 'known_non_bug', processState: 'none_needed' })).done).toBe(1);
    });

    test('无需处理 + 待人工处理、从没下发过 → 未处理（第一次待办）', () => {
        const r = computeStageCounts(mk({ verdict: 'manual_processing', processState: 'none_needed' }));
        expect(r.untouched).toBe(1);
        expect(r.followup).toBe(0);
        expect(r.done).toBe(0);
        expect(r.pending).toBe(1);
    });

    test('无需处理 + 待人工处理、下发过 → 待跟进（处理过又回来）', () => {
        const r = computeStageCounts(mk({
            verdict: 'manual_processing', processState: 'none_needed',
            actions: [{ id: 1, action: 'diagnose', state: 'done' }],
        }));
        expect(r.followup).toBe(1);
        expect(r.untouched).toBe(0);
        expect(r.done).toBe(0);
        expect(r.pending).toBe(1);
    });

    test('没有 item 的早期数据 → 一律待处理，并计入 without_item', () => {
        // 问题项机制上线（10-29）之前的数据没有处理记录，拿不到 stage。
        // 不猜它处理到哪一步，宁可当待处理。
        const r = computeStageCounts(mk({ verdict: 'known_non_bug' }));
        expect(r.pending).toBe(1);
        expect(r.without_item).toBe(1);
    });

    test('without_item 每条只计一次（曾因两处自增重复计数）', () => {
        const r = computeStageCounts({
            anomalies: [{ id: 1, verdict: 'pending' }, { id: 2, verdict: 'pending' }],
            itemByAnomaly: new Map(), actionsByItem: {}, reviewRowsByAnomaly: {},
        });
        expect(r.without_item).toBe(2);
        expect(r.pending).toBe(2);
    });

    test('待下发（queued）→ 待处理', () => {
        const r = computeStageCounts(mk({
            verdict: 'suspected_bug', processState: 'review',
            actions: [{ id: 1, action: 'diagnose', state: 'queued' }],
        }));
        expect(r.pending).toBe(1);
    });

    test('需重新指示（动作失败）→ 待处理', () => {
        const r = computeStageCounts(mk({
            verdict: 'suspected_bug', processState: 'review',
            actions: [{ id: 1, action: 'revise_then_submit_issue', state: 'failed' }],
        }));
        expect(r.pending).toBe(1);
    });

    test('待提交产物 → 待处理', () => {
        const r = computeStageCounts(mk({
            verdict: 'suspected_bug', processState: 'review',
            actions: [{ id: 1, action: 'submit_issue', state: 'done' }],
        }));
        expect(r.pending).toBe(1);
    });

    test('已在执行机上跑（审核行 processing）→ 处理中，即便 stage 未回写', () => {
        const r = computeStageCounts(mk({
            verdict: 'suspected_bug', processState: 'review',
            actions: [{ id: 1, action: 'submit_issue', state: 'done' }],
            review: { id: 1, status: 'approved', processing_state: 'processing' },
        }));
        expect(r.processing).toBe(1);
    });

    test('三类之和恒等于异常总数，done 再拆成已闭环/无需处理', () => {
        const r = computeStageCounts({
            anomalies: [
                { id: 1, verdict: 'known_bug' },        // 无 item → pending
                { id: 2, verdict: 'known_non_bug' },    // 无 item → pending
                { id: 3, verdict: 'known_non_bug' },    // no_review → skipped（无需处理）
                { id: 4, verdict: 'manual_processing' },// no_review、没下发过 → 未处理
                { id: 5, verdict: 'pending' },          // ai_processing → processing
                { id: 6, verdict: 'suspected_bug' },    // closed → closed（人处理过）
            ],
            itemByAnomaly: new Map([
                [3, { id: 13, process_state: 'none_needed' }],
                [4, { id: 14, process_state: 'none_needed' }],
                [5, { id: 15, diagnose_state: 'done', process_state: 'review' }],
                [6, { id: 16, stage: 'closed', process_state: 'done' }],
            ]),
            actionsByItem: {
                15: [{ id: 1, action: 'diagnose', state: 'running' }],
                16: [{ id: 2, action: 'submit_issue', state: 'issue_valid' }],
            },
            reviewRowsByAnomaly: {},
        });
        expect(r.done + r.processing + r.pending).toBe(6);
        expect(r.done).toBe(2);                    // closed + skipped
        expect(r.closed).toBe(1);                  // 只有走过流程的那条
        expect(r.skipped).toBe(1);                 // 一开始就无需处理的那条
        expect(r.processing).toBe(1);
        expect(r.pending).toBe(3);
        // 第 4 条（待人工处理）从没下发过 → 未处理；连同两条无 item 共 3 条
        expect(r.untouched).toBe(3);
        expect(r.followup).toBe(0);
        expect(r.without_item).toBe(2);
    });
});

describe('classifyStage · 分界线是"有没有下发过"', () => {
    test('第一次需要审核/处理 → 未处理', () => {
        expect(classifyStage('suspected_bug', 'review_pending_diagnosed', null, false))
            .toBe('untouched');
        expect(classifyStage('pending', 'review_pending_undiagnosed', null, false))
            .toBe('untouched');
        expect(classifyStage('manual_processing', 'no_review', null, false))
            .toBe('untouched');
    });

    test('下发过、又回到人工环节 → 待跟进', () => {
        expect(classifyStage('suspected_bug', 'review_pending_diagnosed', null, true))
            .toBe('followup');
        expect(classifyStage('suspected_bug', 'supplement', null, true)).toBe('followup');
        expect(classifyStage('manual_processing', 'no_review', null, true))
            .toBe('followup');
    });

    test('已裁决未入批 → 待下发（不再算待跟进）', () => {
        expect(classifyStage('suspected_bug', 'review_pending_diagnosed',
            { status: 'approved', processing_state: null, batch_id: null }, true)).toBe('queued');
        expect(classifyStage('suspected_bug', 'review_pending_diagnosed',
            { status: 'rejected', processing_state: null, batch_id: null }, true)).toBe('queued');
        // 没下发过也一样：人已经审过了，只是在等下批
        expect(classifyStage('suspected_bug', 'review_pending_diagnosed',
            { status: 'approved', processing_state: null, batch_id: null }, false)).toBe('queued');
    });

    test('终态/执行态不受是否下发影响', () => {
        expect(classifyStage('known_bug', 'no_review', null, false)).toBe('skipped');
        expect(classifyStage('known_bug', 'no_review', null, true)).toBe('skipped');
        expect(classifyStage('suspected_bug', 'closed', null, true)).toBe('closed');
        expect(classifyStage('suspected_bug', 'ai_processing', null, true)).toBe('processing');
        expect(classifyStage('suspected_bug', 'queued', null, true)).toBe('queued');
    });
});
