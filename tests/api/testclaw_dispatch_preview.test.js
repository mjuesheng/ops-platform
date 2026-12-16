'use strict';

/**
 * 详情页「下发整批处理（N）」的计数口径。
 *
 * 回归点：`tcDispatchPreviewItems` 曾无条件把每条未闭环异常都收进列表，
 * 导致刚打开详情、一条都没审核时，按钮就显示「下发整批处理（N）」。
 * 只有真正还有活可下发的条目才该计入：
 *   - 已选好且未入批的动作（queued）
 *   - 待下发且未入批的纠正（pending）
 *   - 已裁决（approved/rejected）且未入批、未处理完的审核行
 *
 * 纯前端函数，用 vm 抽取后把依赖注入成可控桩。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC_PATH = path.join(__dirname, '../../Web_UI/pages/testclaw-detail.js');
const SRC = fs.readFileSync(SRC_PATH, 'utf8');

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

/**
 * 用给定的 anomalies 与桩依赖跑 tcDispatchPreviewItems，返回条目数。
 * @param {Array} anomalies  每条 { id, item?: { stage } }
 * @param {Object} dep       { queued, corr, review } 均为 id -> value
 */
function runPreview(anomalies, dep) {
    const body = `${extractFunction('tcDispatchPreviewItems')}
        ({ preview: tcDispatchPreviewItems })`;
    const sandbox = {
        console,
        testclawDetailAnomalies: anomalies,
        testclawDetailAllAnomalies: null,
        tcRows: () => anomalies,
        tcQueuedV2Actions: () => (dep.queuedIds || []).map(id => ({
            a: anomalies.find(x => x.id === id), acts: [{ action: 'x' }],
        })),
        tcPendingCorrections: () => (dep.corrIds || []).map(id =>
            anomalies.find(x => x.id === id)),
        tcCorrectionOf: id => (dep.corr || {})[id] || null,
        tcReviewOf: id => (dep.review || {})[id] || null,
    };
    vm.createContext(sandbox);
    return vm.runInContext(body, sandbox).preview();
}

describe('详情页 · 下发整批处理计数', () => {
    const A = [
        { id: 1, item: { stage: 'review_pending' } },
        { id: 2, item: { stage: 'review_pending' } },
        { id: 3, item: { stage: 'review_pending' } },
    ];

    test('一条都没审核：没有任何待下发来源 → 计数为 0（不再出现"一上来就三条"）', () => {
        expect(runPreview(A, { queuedIds: [], corrIds: [], review: {} }).length).toBe(0);
    });

    test('只有部分条目有已裁决审核行 → 只计这些', () => {
        const review = { 2: { status: 'approved', batch_id: null, processing_state: 'pending' } };
        const rows = runPreview(A, { queuedIds: [], corrIds: [], review });
        expect(rows.length).toBe(1);
        expect(rows[0].a.id).toBe(2);
    });

    test('审核行已入批 / 已处理完 → 不计入', () => {
        const review = {
            1: { status: 'approved', batch_id: 9 },
            2: { status: 'rejected', batch_id: null, processing_state: 'done' },
        };
        expect(runPreview(A, { queuedIds: [], corrIds: [], review }).length).toBe(0);
    });

    test('已选动作 / 待纠正的条目计入', () => {
        // corr 桩必须与 corrIds 对应：函数用 tcCorrectionOf(id) 取纠正行。
        const corr = { 2: { status: 'pending', batch_id: null } };
        const rows = runPreview(A, { queuedIds: [1], corrIds: [2], review: {}, corr });
        expect(rows.map(r => r.a.id).sort()).toEqual([1, 2]);
    });

    test('closed / no_review 阶段即使有动作也不计入', () => {
        const A2 = [
            { id: 1, item: { stage: 'closed' } },
            { id: 2, item: { stage: 'no_review' } },
        ];
        expect(runPreview(A2, { queuedIds: [1, 2], corrIds: [], review: {} }).length).toBe(0);
    });

    test('同一来源不重复：动作 + 审核行同在只出一行', () => {
        const review = { 1: { status: 'approved', batch_id: null, processing_state: 'pending' } };
        const rows = runPreview(A, { queuedIds: [1], corrIds: [], review });
        expect(rows.length).toBe(1);
        expect(rows[0].acts.length).toBe(1);
    });
});
