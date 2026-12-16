'use strict';

/**
 * 回执信封：归一化 + 校验。纯函数，不起连接池。
 *
 * 这里守的是这次的分类学修正：
 *   - `kind`（产出了什么）与 `outcome`（干成没有）正交，"issue 生成失败"
 *     是 kind=issue/outcome=error，不是历史上的 kind=failed；
 *   - 老格式照收但不建可提交产物（没有 title/repo）；
 *   - 说"不一致"必须说哪里不一致，否则就是造半条信号。
 */

const env = require('../../Service/dfx_platform/receipt_envelope');

const KEY = { source_item_key: 'uuid:abc' };

function newReceipt(envOver, payload) {
    return env.normalize({
        envelope: Object.assign({ version: 2, item: KEY, kind: 'issue', outcome: 'ok' }, envOver),
        payload: payload || { title: 't', body_md: 'b' },
    });
}

describe('receipt_envelope · 新格式 kind × outcome', () => {
    test('issue/ok 通过，产物类型是 issue', () => {
        const r = newReceipt();
        expect(r.ok).toBe(true);
        expect(r.legacy).toBe(false);
        expect(r.receipt.kind).toBe('issue');
        expect(env.artifactKindOf(r.receipt)).toBe('issue');
    });

    test('issue/error 是"issue 生成失败"，仍算 issue 类但**不建产物**', () => {
        const r = newReceipt({ kind: 'issue', outcome: 'error' },
            { error: '模板渲染异常', stage: 'render' });
        expect(r.ok).toBe(true);
        expect(r.receipt.kind).toBe('issue');
        expect(r.receipt.outcome).toBe('error');
        expect(env.artifactKindOf(r.receipt)).toBeNull();
    });

    test('experience_draft/ok → 产物类型是 experience', () => {
        const r = newReceipt({ kind: 'experience_draft' }, { title: 't', body_md: 'b' });
        expect(env.artifactKindOf(r.receipt)).toBe('experience');
    });

    test('partial 也建产物（做了一部分，草稿仍然有用）', () => {
        const r = newReceipt({ kind: 'issue', outcome: 'partial' }, { title: 't', body_md: 'b' });
        expect(env.artifactKindOf(r.receipt)).toBe('issue');
    });

    test('diagnosis/ok 不建产物（它不是草稿，是结论）', () => {
        const r = newReceipt({ kind: 'diagnosis' }, { disposition: 'product_issue' });
        expect(r.ok).toBe(true);
        expect(env.artifactKindOf(r.receipt)).toBeNull();
    });

    test('no_output 不建产物', () => {
        const r = newReceipt({ kind: 'no_output' }, { summary: '查完了，不是问题' });
        expect(env.artifactKindOf(r.receipt)).toBeNull();
    });

    test('error 类回执不建产物', () => {
        const r = newReceipt({ kind: 'error', outcome: 'error' }, { error: '工具不可用' });
        expect(env.artifactKindOf(r.receipt)).toBeNull();
    });
});

describe('receipt_envelope · 校验拒绝', () => {
    test('未知 kind → BAD_KIND', () => {
        const r = newReceipt({ kind: 'failed' });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('BAD_KIND');
        expect(r.message).toContain('issue');
    });

    test('未知 outcome → BAD_OUTCOME', () => {
        const r = newReceipt({ outcome: 'done' });
        expect(r.code).toBe('BAD_OUTCOME');
    });

    test('定位三字段全空 → MISSING_KEY', () => {
        const r = env.normalize({ envelope: { kind: 'issue', outcome: 'ok', item: {} },
            payload: { title: 't', body_md: 'b' } });
        expect(r.code).toBe('MISSING_KEY');
    });

    test('issue 缺 title → ISSUE_MISSING_FIELDS（没有 title 就提交不了）', () => {
        const r = newReceipt({ kind: 'issue' }, { body_md: 'b' });
        expect(r.code).toBe('ISSUE_MISSING_FIELDS');
    });

    test('issue 缺 body_md → 同样拒绝', () => {
        expect(newReceipt({ kind: 'issue' }, { title: 't' }).code).toBe('ISSUE_MISSING_FIELDS');
    });

    test('diagnosis 的 disposition 必须三值之一', () => {
        expect(newReceipt({ kind: 'diagnosis' }, { disposition: 'bug' }).code).toBe('BAD_DISPOSITION');
        expect(newReceipt({ kind: 'diagnosis' }, { disposition: 'product_issue' }).ok).toBe(true);
    });

    test('diagnosis.verdict 用经验库词表 bug/not_bug → BAD_VERDICT', () => {
        const r = newReceipt({ kind: 'diagnosis' }, { disposition: 'product_issue', verdict: 'not_bug' });
        expect(r.code).toBe('BAD_VERDICT');
        expect(r.message).toContain('suspected_bug');
    });

    test('kind=error 但 outcome=ok 自相矛盾 → 拒绝', () => {
        const r = newReceipt({ kind: 'error', outcome: 'ok' }, { error: 'x' });
        expect(r.code).toBe('BAD_OUTCOME_FOR_ERROR');
    });

    test('outcome=error 不给 error 文本 → ERROR_MISSING_REASON', () => {
        const r = newReceipt({ kind: 'issue', outcome: 'error' }, {});
        expect(r.code).toBe('ERROR_MISSING_REASON');
    });

    test('diverged=true 不给理由 → 拒绝（半条信号没法裁决）', () => {
        const r = newReceipt({ kind: 'diagnosis', diverged: true },
            { disposition: 'product_issue' });
        expect(r.code).toBe('DIVERGED_WITHOUT_REASON');
        expect(r.message).toContain('diverged_reason');
    });

    test('diverged=true 带理由 → 通过并保留理由', () => {
        const r = newReceipt({ kind: 'diagnosis', diverged: true, diverged_reason: '现场日志显示是产品内存泄漏' },
            { disposition: 'product_issue' });
        expect(r.ok).toBe(true);
        expect(r.receipt.diverged).toBe(true);
        expect(r.receipt.divergedReason).toContain('内存泄漏');
    });

    test('outcome=skipped 不给理由 → 拒绝', () => {
        const r = newReceipt({ kind: 'no_output', outcome: 'skipped' }, {});
        expect(r.code).toBe('SKIPPED_WITHOUT_REASON');
    });

    test('outcome=skipped 带理由 → 通过', () => {
        const r = newReceipt({ kind: 'no_output', outcome: 'skipped' }, { summary: '上一批已处理' });
        expect(r.ok).toBe(true);
    });

    test('no_output 必须带 summary', () => {
        expect(newReceipt({ kind: 'no_output' }, {}).code).toBe('NO_OUTPUT_MISSING_SUMMARY');
    });
});

describe('receipt_envelope · 长度与不安全内容', () => {
    test('title 截到 200', () => {
        const r = newReceipt({ kind: 'issue' }, { title: 'x'.repeat(500), body_md: 'b' });
        expect(r.receipt.payload.title.length).toBe(200);
    });

    test('body_md 截到 40KB（防止一条回执把页面撑爆）', () => {
        const r = newReceipt({ kind: 'issue' }, { title: 't', body_md: 'y'.repeat(50000) });
        expect(r.receipt.payload.body_md.length).toBe(40 * 1024);
    });

    test('repo 只保留 baseUrl/project，回执里塞的 token 一律丢掉', () => {
        const r = newReceipt({ kind: 'issue' }, {
            title: 't', body_md: 'b',
            repo: { baseUrl: 'https://git.example.com', project: 'g/p', token: '<REDACTED>', password: '<REDACTED>' },
        });
        expect(r.receipt.payload.repo).toEqual({
            baseUrl: 'https://git.example.com', project: 'g/p' });
        expect(JSON.stringify(r.receipt.payload)).not.toContain('SECRET');
    });

    test('error.stage 非法值降级成 unknown', () => {
        const r = newReceipt({ kind: 'error', outcome: 'error' },
            { error: 'x', stage: 'something_else' });
        expect(r.receipt.payload.stage).toBe('unknown');
    });

    test('error.stage 合法值保留', () => {
        expect(newReceipt({ kind: 'error', outcome: 'error' },
            { error: 'x', stage: 'collect' }).receipt.payload.stage).toBe('collect');
    });

    test('acted 超过 32 条只留前 32', () => {
        const r = newReceipt({ acted: Array.from({ length: 50 }, (_, i) => 'a' + i) });
        expect(r.receipt.acted.length).toBe(32);
    });
});

describe('receipt_envelope · 老格式映射（过渡期）', () => {
    test('老 issue → body_md=summary，但不建可提交产物', () => {
        const r = env.normalize({ kind: 'issue', source_item_key: 'uuid:a', summary: 'ISSUE-9 http://git/9' });
        expect(r.ok).toBe(true);
        expect(r.receipt.legacy).toBe(true);
        expect(r.receipt.payload.body_md).toContain('ISSUE-9');
        expect(env.artifactKindOf(r.receipt)).toBeNull();
    });

    test('老 experience_draft → 同样不建产物', () => {
        const r = env.normalize({ kind: 'experience_draft', source_item_key: 'u', summary: '正文' });
        expect(r.receipt.legacy).toBe(true);
        expect(env.artifactKindOf(r.receipt)).toBeNull();
    });

    test('老 rediagnosed → diagnosis，保留 disposition', () => {
        const r = env.normalize({ kind: 'rediagnosed', source_item_key: 'u',
            new_disposition: 'non_product_issue', summary: '查完不成立' });
        expect(r.receipt.kind).toBe('diagnosis');
        expect(r.receipt.payload.disposition).toBe('non_product_issue');
        expect(env.artifactKindOf(r.receipt)).toBeNull();
    });

    test('老 rediagnosed 缺 new_disposition → 拒绝（写回会清掉已有趋向）', () => {
        const r = env.normalize({ kind: 'rediagnosed', source_item_key: 'u', summary: 'x' });
        expect(r.code).toBe('BAD_DISPOSITION');
    });

    test('老 failed → kind=error / outcome=error', () => {
        const r = env.normalize({ kind: 'failed', source_item_key: 'u', error: 'gather timeout' });
        expect(r.receipt.kind).toBe('error');
        expect(r.receipt.outcome).toBe('error');
        expect(r.receipt.payload.error).toContain('timeout');
    });

    test('老格式也不接受未知 kind', () => {
        expect(env.normalize({ kind: 'whatever', source_item_key: 'u' }).code).toBe('BAD_KIND');
    });

    test('老格式需要定位字段', () => {
        expect(env.normalize({ kind: 'issue', summary: 'x' }).code).toBe('MISSING_KEY');
    });
});

describe('receipt_envelope · 常量的口径', () => {
    test('KINDS 五个，failed 不在其中（它是 outcome）', () => {
        expect(env.KINDS).toEqual(['issue', 'experience_draft', 'diagnosis', 'no_output', 'error']);
        expect(env.KINDS).not.toContain('failed');
        expect(env.KINDS).not.toContain('rediagnosed');
    });

    test('OUTCOMES 四个', () => {
        expect(env.OUTCOMES).toEqual(['ok', 'error', 'skipped', 'partial']);
    });

    test('ERROR_STAGES 是枚举，不允许自由文本', () => {
        expect(env.ERROR_STAGES).toEqual(['collect', 'render', 'submit', 'unknown']);
    });
});

describe('artifactKindsOf · 一个回执可以产多份草稿', () => {
    // 诊断回执带草稿：product_issue 下经验可选，所以可能 0 / 1 / 2 份。
    // 以前 artifactKindOf 是一对一映射，诊断回执永远产不下草稿。
    const diag = payload => ({
        kind: 'diagnosis', outcome: 'ok', payload,
    });

    test('诊断只带 issue 草稿 → 只产 issue', () => {
        expect(env.artifactKindsOf(diag({ issue_draft: { title: 'x' } })))
            .toEqual(['issue']);
    });

    test('诊断只带经验草稿 → 只产 experience', () => {
        expect(env.artifactKindsOf(diag({ experience_draft: { title: 'x' } })))
            .toEqual(['experience']);
    });

    test('诊断两份都带 → 两份都产', () => {
        expect(env.artifactKindsOf(diag({
            issue_draft: { title: 'i' }, experience_draft: { title: 'e' },
        }))).toEqual(['issue', 'experience']);
    });

    test('诊断不带草稿 → 不产（未定性的情况）', () => {
        expect(env.artifactKindsOf(diag({ disposition: 'undetermined' }))).toEqual([]);
    });

    test('issue / experience_draft 回执行为不变', () => {
        expect(env.artifactKindsOf({ kind: 'issue', outcome: 'ok', payload: {} }))
            .toEqual(['issue']);
        expect(env.artifactKindsOf({ kind: 'experience_draft', outcome: 'partial', payload: {} }))
            .toEqual(['experience']);
    });

    test('失败/老格式回执不产产物', () => {
        expect(env.artifactKindsOf({ kind: 'issue', outcome: 'failed', payload: {} }))
            .toEqual([]);
        expect(env.artifactKindsOf({ kind: 'issue', outcome: 'ok', legacy: true, payload: {} }))
            .toEqual([]);
        expect(env.artifactKindsOf(null)).toEqual([]);
    });
});

describe('已提交的动作不产待提交草稿', () => {
    // 真实事故（anomaly 271）：执行机按「直接提交 issue」建了 GitLab issue 并回报，
    // 平台又把这份回执建成 proposed 草稿 → 页面显示已提交却挂着提交按钮，
    // 异常一直停在 needs_decision。
    test('submit_issue 带 issue_url → 不产草稿', () => {
        expect(env.artifactKindsOf(
            { kind: 'issue', outcome: 'ok', payload: { issue_url: 'http://x/1' } },
            'submit_issue')).toEqual([]);
    });

    test('submit_issue 没带 issue_url（=没提交成功）→ 按草稿建', () => {
        expect(env.artifactKindsOf(
            { kind: 'issue', outcome: 'ok', payload: { title: 't' } },
            'submit_issue')).toEqual(['issue']);
    });

    test('revise_then_submit_issue 只回草稿（review_before_submit=1）→ 建草稿', () => {
        expect(env.artifactKindsOf(
            { kind: 'issue', outcome: 'ok', payload: { title: 't', body_md: 'b' } },
            'revise_then_submit_issue')).toEqual(['issue']);
    });

    test('submit_exp 带 experience_id → 不产草稿', () => {
        expect(env.artifactKindsOf(
            { kind: 'experience_draft', outcome: 'ok', payload: { experience_id: 12 } },
            'submit_exp')).toEqual([]);
    });

    test('diagnosis / gen_*_draft 行为不变', () => {
        expect(env.artifactKindsOf(
            { kind: 'diagnosis', outcome: 'ok', payload: { issue_draft: { title: 't' } } },
            'diagnose')).toEqual(['issue']);
        expect(env.artifactKindsOf(
            { kind: 'issue', outcome: 'ok', payload: { title: 't', body_md: 'b' } },
            'gen_issue_draft')).toEqual(['issue']);
    });

    test('提交动作多塞了草稿字段，但完全没报提交凭据 → 仍按草稿建', () => {
        // 没有 issue_url 说明没真提交，此时丢掉草稿就等于把人手上唯一的
        // 内容也丢了；建出来让人看见比静默丢弃安全。
        expect(env.artifactKindsOf({
            kind: 'diagnosis', outcome: 'ok',
            payload: { disposition: 'product_issue', issue_draft: { title: 't' } },
        }, 'submit_issue')).toEqual(['issue']);
    });

    test('outcomeIsCommitted 只认提交动作 + 真凭据', () => {
        expect(env.outcomeIsCommitted('submit_issue', { issue_url: 'u' })).toBe(true);
        expect(env.outcomeIsCommitted('submit_issue', {})).toBe(false);
        expect(env.outcomeIsCommitted('diagnose', { issue_url: 'u' })).toBe(false);
        expect(env.outcomeIsCommitted('gen_issue_draft', { issue_url: 'u' })).toBe(false);
        expect(env.outcomeIsCommitted('submit_exp', { experience_id: '' })).toBe(false);
    });

    test('起草动作却带提交凭据 → 报冲突；提交动作多带草稿不算', () => {
        expect(env.commitDraftConflict('gen_issue_draft', { issue_url: 'u' })).toBeTruthy();
        expect(env.commitDraftConflict('gen_exp_draft', { experience_id: 3 })).toBeTruthy();
        expect(env.commitDraftConflict('gen_issue_draft', { title: 't' })).toBeNull();
        expect(env.commitDraftConflict('submit_issue', { issue_url: 'u' })).toBeNull();
        // 诊断回执里的 issue_draft 是契约要求，不是提交凭据
        expect(env.commitDraftConflict('diagnose', { issue_draft: { title: 't' } })).toBeNull();
    });
});
