'use strict';

/**
 * AI 运维历史的「审核状态」筛选：按未处理/待跟进/待下发/AI处理中过滤，
 * 只保留该状态计数 > 0 的结果。已闭环是终态、量最大且不需要人工操作，
 * 不作为过滤项；它仍会出现在表格的计数里。
 */
const fs = require('fs');
const path = require('path');

const {
    REVIEW_FILTER_STAGES,
    normalizeReviewFilterStages,
    filterResultIdsByStage,
} = require('../../Service/dfx_platform/testclaw');

const OPS_SRC = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/pages/ops.js'), 'utf8');

describe('审核状态过滤 · 参数', () => {
    test('只接受四个待处理状态，忽略 done/未知/空值', () => {
        expect(normalizeReviewFilterStages(['untouched', 'done', 'queued', '', 'x']))
            .toEqual(['untouched', 'queued']);
        expect(normalizeReviewFilterStages('followup')).toEqual(['followup']);
        expect(REVIEW_FILTER_STAGES).not.toContain('done');
    });
});

describe('审核状态过滤 · 结果', () => {
    const stageMap = new Map([
        [1, { untouched: 2, followup: 0, queued: 0, processing: 0, done: 5 }],
        [2, { untouched: 0, followup: 3, queued: 0, processing: 0, done: 0 }],
        [3, { untouched: 0, followup: 0, queued: 0, processing: 0, done: 9 }],
        [4, null],
    ]);
    const ids = [1, 2, 3, 4];

    test('只保留选中状态计数 > 0 的结果', () => {
        expect(filterResultIdsByStage(stageMap, ids, ['untouched'])).toEqual([1]);
        expect(filterResultIdsByStage(stageMap, ids, ['followup'])).toEqual([2]);
    });

    test('多选是 OR，且无匹配时返回空', () => {
        expect(filterResultIdsByStage(stageMap, ids, ['followup', 'processing'])).toEqual([2]);
        expect(filterResultIdsByStage(stageMap, ids, ['queued'])).toEqual([]);
    });

    test('已闭环不能单独触发过滤（未知状态被忽略）', () => {
        expect(filterResultIdsByStage(stageMap, ids, ['done'])).toEqual(ids);
    });

    test('兼容普通对象形式的 stage 计数', () => {
        const obj = { 1: { untouched: 1 }, 2: { untouched: 0 } };
        expect(filterResultIdsByStage(obj, [1, 2], ['untouched'])).toEqual([1]);
    });
});

describe('审核状态过滤 · 页面接入', () => {
    test('审核状态列可筛选，选项不含已闭环', () => {
        expect(OPS_SRC).toMatch(/key: 'review_status'[^\n]*filterable: true/);
        expect(OPS_SRC).toContain(
            "const REVIEW_FILTER_STAGES = ['untouched', 'followup', 'queued', 'processing'];");
        expect(OPS_SRC).toContain('REVIEW_FILTER_STAGES.slice()');
        expect(OPS_SRC).toContain("untouched: '未处理'");
    });
});
