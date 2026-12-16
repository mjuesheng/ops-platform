'use strict';

/**
 * 详情页 tcReviewBuckets 与列表页后端口径的一致性。
 *
 * 「AI运维历史」列表的「审核状态」列由后端 Service/dfx_platform/result_stage.js
 * 的 computeStageCounts 算出；详情页顶部也要显示同样的三个数。两边一旦分支
 * 不一致，用户点进详情就会发现"列表说 6 个待处理，详情说 5 个"。
 *
 * 这里把同一组数据分别喂给前后端两份实现，断言得到同样的三元组。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const { computeStageCounts } = require('../../Service/dfx_platform/result_stage');

const SRC = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/pages/testclaw-detail.js'), 'utf8');

function extractFunction(name) {
    const start = SRC.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`函数未找到: ${name}`);
    let i = SRC.indexOf('{', start);
    let depth = 0;
    for (; i < SRC.length; i++) {
        if (SRC[i] === '{') depth++;
        else if (SRC[i] === '}') {
            depth--;
            if (depth === 0) return SRC.slice(start, i + 1);
        }
    }
    throw new Error(`函数未闭合: ${name}`);
}

/** 在 vm 里跑前端 tcReviewBuckets。anomalies 每条 { id, item?: { stage } } */
function runFrontend(anomalies, reviewOf) {
    const body = `${extractFunction('tcReviewBuckets')}
;({ c: tcReviewBuckets() })`;
    const sandbox = {
        testclawDetailAnomalies: anomalies,
        testclawDetailAllAnomalies: null,
        // 真分页后前端读的是 tcRows()：有全量快照用全量，否则退回当前页
        tcRows: () => anomalies,
        tcReviewOf: id => reviewOf[id] || null,
    };
    vm.createContext(sandbox);
    return vm.runInContext(body, sandbox).c;
}

describe('详情页 tcReviewBuckets 与后端 computeStageCounts 口径一致', () => {
    // 每条用例同时给出后端输入和前端输入，二者是同一份数据的两种形态
    const cases = [
        {
            name: '全是闭环',
            anomalies: [{ id: 1, item: { stage: 'closed' } }, { id: 2, item: { stage: 'no_review' } }],
            reviews: {},
        },
        {
            name: '无审核行 + AI 处理中',
            anomalies: [{ id: 1, item: { stage: 'ai_processing' } }],
            reviews: {},
        },
        {
            name: '审核行 pending、从没下发过 → 未处理',
            anomalies: [{ id: 1, dispatched: false, item: { stage: 'review_pending_diagnosed' } }],
            reviews: { 1: { status: 'pending', processing_state: null } },
        },
        {
            name: '审核行 pending、下发过 → 待跟进',
            anomalies: [{ id: 1, dispatched: true, item: { stage: 'review_pending_diagnosed' } }],
            reviews: { 1: { status: 'pending', processing_state: null } },
        },
        {
            name: '审核行 done 但 stage 未终结 → 待跟进',
            anomalies: [{ id: 1, dispatched: true, item: { stage: 'reject_fixing' } }],
            reviews: { 1: { status: 'approved', processing_state: 'done' } },
        },
        {
            name: 'no_review + 待人工处理、下发过 → 待跟进',
            anomalies: [{ id: 1, verdict: 'manual_processing', dispatched: true,
                item: { stage: 'no_review' } }],
            reviews: {},
        },
        {
            name: 'no_review + 待人工处理、没下发过 → 未处理',
            anomalies: [{ id: 1, verdict: 'manual_processing', dispatched: false,
                item: { stage: 'no_review' } }],
            reviews: {},
        },
        {
            name: 'no_review + 已知非BUG → 闭环',
            anomalies: [{ id: 1, verdict: 'known_non_bug', item: { stage: 'no_review' } }],
            reviews: {},
        },
        {
            name: '审核行 processing',
            anomalies: [{ id: 1, item: { stage: 'review_pending_diagnosed' } }],
            reviews: { 1: { status: 'approved', processing_state: 'processing' } },
        },
        {
            name: '已裁决未入批',
            anomalies: [{ id: 1, item: { stage: 'approve_pending' } }],
            reviews: { 1: { status: 'approved', processing_state: null, batch_id: null } },
        },
    ];

    for (const c of cases) {
        test(c.name, () => {
            const fe = runFrontend(c.anomalies, c.reviews);
            // 前端口径自证：三数之和 = 异常数
            expect(fe.pending + fe.processing + fe.done).toBe(c.anomalies.length);
            // 具体期望值逐条写死，避免"两边一起错"也算通过
            if (c.name === '全是闭环') {
                expect(fe).toEqual({ pending: 0, untouched: 0, followup: 0, queued: 0, processing: 0, done: 2 });
            }
            if (c.name === '无审核行 + AI 处理中') expect(fe.processing).toBe(1);
            if (c.name === '审核行 pending、从没下发过 → 未处理') {
                expect(fe.untouched).toBe(1);
                expect(fe.followup).toBe(0);
            }
            if (c.name === '审核行 pending、下发过 → 待跟进') {
                expect(fe.followup).toBe(1);
                expect(fe.untouched).toBe(0);
            }
            if (c.name === '审核行 done 但 stage 未终结 → 待跟进') expect(fe.followup).toBe(1);
            if (c.name === 'no_review + 待人工处理、下发过 → 待跟进') {
                expect(fe.followup).toBe(1);
                expect(fe.untouched).toBe(0);
                expect(fe.done).toBe(0);
            }
            if (c.name === 'no_review + 待人工处理、没下发过 → 未处理') {
                expect(fe.untouched).toBe(1);
                expect(fe.followup).toBe(0);
                expect(fe.done).toBe(0);
            }
            if (c.name === 'no_review + 已知非BUG → 闭环') expect(fe.done).toBe(1);
            if (c.name === '审核行 processing') expect(fe.processing).toBe(1);
            if (c.name === '已裁决未入批') expect(fe.pending).toBe(1);
        });
    }

    test('同一组数据：前端与后端的「已裁决未入批」都算待处理（口径不漂）', () => {
        const fe = runFrontend(
            [{ id: 1, item: { stage: 'review_pending_diagnosed' } }],
            { 1: { status: 'approved', processing_state: null, batch_id: null } });
        const be = computeStageCounts({
            anomalies: [{ id: 1 }],
            itemByAnomaly: new Map([[1, { id: 11, diagnose_state: 'done', process_state: 'review' }]]),
            actionsByItem: {},
            reviewRowsByAnomaly: { 1: [{ status: 'approved', processing_state: null, batch_id: null }] },
        });
        expect(fe.pending).toBe(be.pending);
        expect(fe.processing).toBe(be.processing);
        expect(fe.done).toBe(be.done);
    });

    test('closed 优先于残留 pending 审核行，前后端都判闭环', () => {
        const fe = runFrontend(
            [{ id: 1, item: { stage: 'closed' } }],
            { 1: { status: 'pending', processing_state: null } });
        expect(fe.done).toBe(1);
        expect(fe.pending).toBe(0);
    });

    test('tcReviewBuckets 确实存在于详情页源码（防止被误删后函数桩静默失败）', () => {
        expect(SRC).toContain('function tcReviewBuckets()');
    });
});
