'use strict';

/**
 * 批量关闭的勾选范围必须和后端 closeMany 的放行范围一致：
 * 待人工处理（no_review + manual_processing）要能勾选，普通 no_review 不能。
 *
 * P4 迁移后直接加载 `frontend/src/modules/testclaw-detail/testclawDetailModel.ts`。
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
    ['tcTypes.ts', 'testclawDetailModel.ts'],
    '{ TC_BULK_CLOSE_STAGES, tcCanBulkClose }');

function canClose(row, review) {
    return model.tcCanBulkClose(row, review ? { [row.id]: review } : {});
}

test('待人工处理可以勾选批量关闭', () => {
    expect(canClose({
        id: 1, verdict: 'manual_processing', item: { stage: 'no_review' },
    })).toBe(true);
});

test('普通 no_review 不能勾选', () => {
    expect(canClose({
        id: 2, verdict: 'known_non_bug', item: { stage: 'no_review' },
    })).toBe(false);
});

test('有待处理阶段可以勾选，执行中/已闭环不可以', () => {
    expect(model.TC_BULK_CLOSE_STAGES).toContain('review_pending_diagnosed');
    expect(model.TC_BULK_CLOSE_STAGES).not.toContain('ai_processing');
    expect(model.TC_BULK_CLOSE_STAGES).not.toContain('closed');
    expect(canClose({ id: 3, item: { stage: 'review_pending_diagnosed' } })).toBe(true);
    expect(canClose({ id: 4, item: { stage: 'ai_processing' } })).toBe(false);
    expect(canClose({ id: 5, item: { stage: 'closed' } })).toBe(false);
});

test('审核行正在处理时即使待人工处理也不允许勾选', () => {
    expect(canClose({
        id: 6, verdict: 'manual_processing', item: { stage: 'no_review' },
    }, { processing_state: 'processing' })).toBe(false);
});
