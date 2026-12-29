'use strict';

/**
 * AI 运维历史的「审核状态」筛选：按未处理/待跟进/待下发/AI处理中过滤，
 * 只保留该状态计数 > 0 的结果。已闭环是终态、量最大且不需要人工操作，
 * 不作为过滤项；它仍会出现在表格的计数里。
 *
 * P3 迁移：后端过滤规则仍在 Service/dfx_platform/testclaw.js；
 * 前端列定义/选项/文案迁入 frontend/src/modules/ops/opsAiModel.ts 与
 * opsAiTabModel.ts（OpsAiTab.vue 通过 buildFilterSelectOptions 接线）。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const {
    REVIEW_FILTER_STAGES,
    normalizeReviewFilterStages,
    filterResultIdsByStage,
} = require('../../Service/dfx_platform/testclaw');

const ROOT = path.join(__dirname, '../..');
const MODULE_DIR = path.join(ROOT, 'frontend/src/modules/ops');
const MODEL_SRC = fs.readFileSync(path.join(MODULE_DIR, 'opsAiModel.ts'), 'utf8');
const TAB_MODEL_SRC = fs.readFileSync(path.join(MODULE_DIR, 'opsAiTabModel.ts'), 'utf8');
const TAB_SRC = fs.readFileSync(path.join(MODULE_DIR, 'OpsAiTab.vue'), 'utf8');

function loadModels() {
    let js = require('module').stripTypeScriptTypes(MODEL_SRC, { mode: 'transform' });
    js = js.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    let tabJs = require('module').stripTypeScriptTypes(TAB_MODEL_SRC, { mode: 'transform' });
    tabJs = tabJs.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    const sandbox = { console };
    vm.runInNewContext(
        `${js}\n${tabJs}\n;__r = {
            REVIEW_FILTER_STAGES, REVIEW_STAGE_LABELS, TH_COLUMNS,
            columnFilterOptions, filterOptionLabel, buildFilterSelectOptions,
        };`,
        sandbox,
    );
    return sandbox.__r;
}

const model = loadModels();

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
        expect(MODEL_SRC).toMatch(/key:\s*'review_status'[^\n]*filterable:\s*true/);
        expect(MODEL_SRC).toContain(
            "export const REVIEW_FILTER_STAGES: readonly string[] = ['untouched', 'followup', 'queued', 'processing'];");
        expect(MODEL_SRC).toContain('return REVIEW_FILTER_STAGES.slice();');
        expect(MODEL_SRC).toContain("untouched: '未处理'");
        expect(model.REVIEW_FILTER_STAGES).toEqual(['untouched', 'followup', 'queued', 'processing']);
        expect(model.REVIEW_FILTER_STAGES).not.toContain('done');
        const col = model.TH_COLUMNS.find((c) => c.key === 'review_status');
        expect(col).toBeTruthy();
        expect(col.filterable).toBe(true);
        expect(col.filterType).toBe('select');
    });

    test('筛选下拉候选就是四个待处理阶段，文案为中文，不含已闭环', () => {
        expect(model.columnFilterOptions('review_status', null)).toEqual(['untouched', 'followup', 'queued', 'processing']);
        expect(model.buildFilterSelectOptions('review_status', null)).toEqual([
            { label: '未处理', value: 'untouched' },
            { label: '待跟进', value: 'followup' },
            { label: '待下发', value: 'queued' },
            { label: 'AI处理中', value: 'processing' },
        ]);
        expect(model.filterOptionLabel('review_status', 'untouched')).toBe('未处理');
        // 后端选项里即便带 done 也会被前端白名单截断
        expect(model.columnFilterOptions('review_status', { review_status: ['untouched', 'done'] }))
            .toEqual(['untouched', 'followup', 'queued', 'processing']);
    });

    test('OpsAiTab 用 buildFilterSelectOptions 生成筛选下拉，前端源码不出现已闭环作为过滤项', () => {
        expect(TAB_SRC).toContain('buildFilterSelectOptions(def.key, filterOptions.value)');
        expect(TAB_SRC).toContain("def.filterType === 'select' || def.filterType === 'searchselect'");
        expect(MODEL_SRC).not.toContain("'done'");
    });
});
