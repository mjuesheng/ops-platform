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
 * P4 迁移后实现在 testclawBatchModel.ts，直接加载模型并喂入真实数据结构：
 * 「已选动作」体现在 anomaly.item.actions 里的 queued 动作。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { stripTypeScriptTypes } = require('module');

const MODEL_DIR = path.join(__dirname, '../../frontend/src/modules/testclaw-detail');

function loadModel(files, expr) {
    const strip = (file) => stripTypeScriptTypes(
        fs.readFileSync(path.join(MODEL_DIR, file), 'utf8'), { mode: 'transform' })
        .replace(/^import[\s\S]*?;\s*$/gm, '')
        .replace(/^export\s+/gm, '');
    const js = files.map(strip).join('\n');
    const sandbox = { console };
    vm.createContext(sandbox);
    return vm.runInContext(`${js}\n;(${expr});`, sandbox);
}

const model = loadModel(
    ['tcTypes.ts', 'testclawDetailModel.ts', 'testclawBatchModel.ts'],
    '{ tcDispatchPreviewItems, tcDispatchTotal }');

/**
 * 用给定的 anomalies 与依赖构造输入跑 tcDispatchPreviewItems，返回条目数组。
 * @param {Array} anomalies  每条 { id, item?: { stage } }
 * @param {Object} dep       { queuedIds, corr, corrIds, review } 均为 id -> value
 */
function runPreview(anomalies, dep) {
    const queued = new Set((dep.queuedIds || []).map(String));
    const rows = anomalies.map(a => (queued.has(String(a.id))
        ? {
            ...a,
            item: {
                ...(a.item || {}),
                actions: [{ action: 'x', state: 'queued', batch_id: null }],
            },
        }
        : a));
    const corrections = {};
    for (const id of dep.corrIds || []) {
        corrections[String(id)] = (dep.corr || {})[id] || { status: 'pending', batch_id: null };
    }
    return model.tcDispatchPreviewItems(rows, dep.review || {}, corrections);
}

describe('详情页 · 下发整批处理计数', () => {
    const A = [
        { id: 1, item: { stage: 'review_pending' } },
        { id: 2, item: { stage: 'review_pending' } },
        { id: 3, item: { stage: 'review_pending' } },
    ];

    test('一条都没审核：没有任何待下发来源 → 计数为 0（不再出现"一上来就三条"）', () => {
        expect(runPreview(A, { queuedIds: [], corrIds: [], review: {} }).length).toBe(0);
        expect(model.tcDispatchTotal(A, {}, {})).toBe(0);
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
        // 纠正行必须 status=pending 且未入批；queued 动作来自 item.actions。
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
