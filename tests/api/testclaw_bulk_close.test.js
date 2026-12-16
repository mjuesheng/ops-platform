'use strict';

/**
 * 批量关闭的勾选范围必须和后端 closeMany 的放行范围一致：
 * 待人工处理（no_review + manual_processing）要能勾选，普通 no_review 不能。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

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

const stages = SRC.match(/const TC_BULK_CLOSE_STAGES = \[([\s\S]*?)\];/);
if (!stages) throw new Error('TC_BULK_CLOSE_STAGES 未找到');

function canClose(row, review) {
    const body = `const TC_BULK_CLOSE_STAGES = [${stages[1]}];
${extractFunction('tcCanBulkClose')}
;({ ok: tcCanBulkClose(__row) })`;
    return vm.runInNewContext(body, {
        __row: row,
        tcReviewOf: () => review || null,
    }).ok;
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
    expect(canClose({ id: 3, item: { stage: 'review_pending_diagnosed' } })).toBe(true);
    expect(canClose({ id: 4, item: { stage: 'ai_processing' } })).toBe(false);
    expect(canClose({ id: 5, item: { stage: 'closed' } })).toBe(false);
});

test('审核行正在处理时即使待人工处理也不允许勾选', () => {
    expect(canClose({
        id: 6, verdict: 'manual_processing', item: { stage: 'no_review' },
    }, { processing_state: 'processing' })).toBe(false);
});
