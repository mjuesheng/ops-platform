/**
 * 异常动作契约 + 阶段推导单测。
 *
 * deriveStage 是整个状态机的唯一阶段来源，全部分支都要有用例——
 * 一旦它推错，页面上所有阶段显示都会错，而且不会有任何报错。
 */

const ia = require('../../Service/dfx_platform/item_action');

const { ACTION, STATE, STAGE } = ia;

describe('item_action · 入口分组', () => {
    test.each([
        ['pending', 'review'],
        ['suspected_bug', 'review'],
        ['manual_processing', 'correct'],
        ['known_bug', 'correct'],
        ['known_non_bug', 'correct'],
    ])('verdict=%s → %s', (v, want) => {
        expect(ia.entryGroupOf(v)).toBe(want);
    });

    test('未知 verdict 归待审核（宁可多看一眼，不漏审）', () => {
        expect(ia.entryGroupOf(null)).toBe('review');
        expect(ia.entryGroupOf('whatever')).toBe('review');
    });
});

describe('item_action · 选动作校验', () => {
    test('空选 → NO_ACTION', () => {
        expect(ia.planActions([]).code).toBe('NO_ACTION');
        expect(ia.planActions(null).code).toBe('NO_ACTION');
    });

    test('未知动作 → BAD_ACTION', () => {
        const r = ia.planActions(['nuke_it']);
        expect(r.code).toBe('BAD_ACTION');
        expect(r.message).toContain('nuke_it');
    });

    test('重复动作去重', () => {
        expect(ia.planActions(['diagnose', 'diagnose']).ordered).toEqual(['diagnose']);
    });
});

describe('item_action · 顺序约束', () => {
    // revise_issue / revise_exp 已删除（用户要求每区只留两个按钮）：
    // 「修改后提交」是单个动作，本身没有先后问题。
    test('改草稿动作已不在词表里', () => {
        expect(ia.ACTIONS).not.toContain('revise_issue');
        expect(ia.ACTIONS).not.toContain('revise_exp');
        expect(ia.planActions(['submit_issue']).ordered).toEqual(['submit_issue']);
    });

    // 改定性 + 诊断现在是互斥的（AMBIGUOUS_TARGET），这条顺序约束已经
    // 走不到「两个同时存在」的路径；ORDER_BEFORE 仍保留给老数据。
    test('改定性与诊断同时选会被互斥挡下', () => {
        expect(ia.planActions(['diagnose', 'change_disposition'], null,
            { target_disposition: 'product_issue' }).code)
            .toBe('AMBIGUOUS_TARGET');
    });

    test('无约束时保持人选顺序（稳定）', () => {
        expect(ia.planActions(['gen_exp_draft', 'gen_issue_draft', 'diagnose']).ordered)
            .toEqual(['gen_exp_draft', 'gen_issue_draft', 'diagnose']);
    });

    test('无约束的动作之间保持人选顺序', () => {
        const r = ia.planActions(['submit_issue', 'diagnose', 'gen_exp_draft']);
        expect(r.ordered).toEqual(['submit_issue', 'diagnose', 'gen_exp_draft']);
    });
});

describe('item_action · 互斥', () => {
    test('直接关闭不能和别的动作同选', () => {
        const r = ia.planActions(['close_ignore', 'submit_issue']);
        expect(r.code).toBe('CLOSE_EXCLUSIVE');
        expect(r.message).toContain('submit_issue');
    });

    test('只选直接关闭 → 放行', () => {
        expect(ia.planActions(['close_ignore']).ok).toBe(true);
    });

    test('直接关闭不过执行机', () => {
        expect(ia.isDispatchable(ACTION.CLOSE_IGNORE)).toBe(false);
        expect(ia.isDispatchable(ACTION.SUBMIT_ISSUE)).toBe(true);
    });
});

describe('item_action · 回执校验', () => {
    test('submit_issue 缺 issue_url → INCOMPLETE_PAYLOAD', () => {
        const r = ia.validateResult(ACTION.SUBMIT_ISSUE, STATE.ISSUE_VALID, { project: 'a/b', issue_iid: 1 });
        expect(r.code).toBe('INCOMPLETE_PAYLOAD');
        expect(r.message).toContain('issue_url');
    });

    test('submit_issue 带全三个字段 → 通过', () => {
        expect(ia.validateResult(ACTION.SUBMIT_ISSUE, STATE.ISSUE_VALID, {
            issue_url: 'https://gitlab.example.com/a/b/-/issues/1', project: 'a/b', issue_iid: 1,
        }).ok).toBe(true);
    });

    test('diagnose 待定但没给 blocked_reason → 拒', () => {
        const r = ia.validateResult(ACTION.DIAGNOSE, STATE.DIAGNOSED, {
            disposition: 'undetermined', evidence: ['x'],
        });
        expect(r.code).toBe('UNDETERMINED_WITHOUT_REASON');
    });

    test('diagnose 待定给了 blocked_reason → 通过', () => {
        expect(ia.validateResult(ACTION.DIAGNOSE, STATE.DIAGNOSED, {
            disposition: 'undetermined', evidence: ['x'],
            blocked_reason: '缺 dmesg；现场已回收无法补采',
        }).ok).toBe(true);
    });

    test('diagnose 定性为产品问题时 evidence 不能空', () => {
        expect(ia.validateResult(ACTION.DIAGNOSE, STATE.DIAGNOSED, {
            disposition: 'product_issue', evidence: [],
        }).code).toBe('INCOMPLETE_PAYLOAD');
    });

    test('非法 disposition → BAD_DISPOSITION', () => {
        expect(ia.validateResult(ACTION.DIAGNOSE, STATE.DIAGNOSED, {
            disposition: 'maybe_bug', evidence: ['x'],
        }).code).toBe('BAD_DISPOSITION');
    });

    test('动作落到非法状态 → BAD_TARGET_STATE', () => {
        // 草稿动作不可能直接产出"已提交"
        expect(ia.validateResult(ACTION.GEN_ISSUE_DRAFT, STATE.EXP_SUBMITTED, {})
            .code).toBe('BAD_TARGET_STATE');
    });

    test('修改后提交落草稿态只要求草稿正文，不要求提交凭据', () => {
        expect(ia.validateResult(ACTION.REVISE_THEN_SUBMIT_EXP, STATE.EXP_DRAFT_READY,
            { title: '标题', body_md: '正文' }).ok).toBe(true);
        expect(ia.validateResult(ACTION.REVISE_THEN_SUBMIT_ISSUE, STATE.ISSUE_DRAFT_READY,
            { title: '标题', body_md: '正文' }).ok).toBe(true);
        // 草稿态没正文照样拒
        expect(ia.validateResult(ACTION.REVISE_THEN_SUBMIT_EXP, STATE.EXP_DRAFT_READY, {})
            .code).toBe('INCOMPLETE_PAYLOAD');
        // 已提交态仍必须带提交凭据
        expect(ia.validateResult(ACTION.REVISE_THEN_SUBMIT_EXP, STATE.EXP_SUBMITTED, {})
            .code).toBe('INCOMPLETE_PAYLOAD');
    });

    test('经验草稿：新增/修改区分，修改必须有目标和修改点', () => {
        const base = { title: '标题', body_md: '正文' };
        expect(ia.validateResult(ACTION.GEN_EXP_DRAFT, STATE.EXP_DRAFT_READY, base).ok)
            .toBe(true);
        expect(ia.validateResult(ACTION.GEN_EXP_DRAFT, STATE.EXP_DRAFT_READY,
            { ...base, operation: 'create' }).ok).toBe(true);

        const upd = {
            ...base, operation: 'update', target_experience_id: 'deadbeef',
            change_points: ['补充判断依据'],
        };
        expect(ia.validateResult(ACTION.GEN_EXP_DRAFT, STATE.EXP_DRAFT_READY, upd).ok)
            .toBe(true);
        expect(ia.validateResult(ACTION.GEN_EXP_DRAFT, STATE.EXP_DRAFT_READY,
            { ...upd, change_points: [] }).code).toBe('INCOMPLETE_PAYLOAD');
        expect(ia.validateResult(ACTION.GEN_EXP_DRAFT, STATE.EXP_DRAFT_READY,
            { ...upd, change_points: ['  '] }).code).toBe('INCOMPLETE_PAYLOAD');
        expect(ia.validateResult(ACTION.GEN_EXP_DRAFT, STATE.EXP_DRAFT_READY,
            { ...upd, target_experience_id: null }).code).toBe('INCOMPLETE_PAYLOAD');
        expect(ia.validateResult(ACTION.GEN_EXP_DRAFT, STATE.EXP_DRAFT_READY,
            { ...upd, operation: 'delete' }).code).toBe('BAD_OPERATION');
        expect(ia.validateResult(ACTION.GEN_EXP_DRAFT, STATE.EXP_DRAFT_READY,
            { ...upd, experience_id: 'cafebabe' }).code).toBe('TARGET_MISMATCH');

        // revise 的草稿态 payload 也走同一套校验
        expect(ia.validateResult(ACTION.REVISE_THEN_SUBMIT_EXP, STATE.EXP_DRAFT_READY,
            { ...upd, change_points: [] }).code).toBe('INCOMPLETE_PAYLOAD');

        // 诊断回执里嵌套的 experience_draft
        expect(ia.validateResult(ACTION.DIAGNOSE, STATE.DIAGNOSED, {
            disposition: 'non_product_issue', evidence: ['x'],
            experience_draft: { ...upd, change_points: [] },
        }).code).toBe('INCOMPLETE_PAYLOAD');
    });

    test('failed / diverged 不要求业务字段（本来就没产出）', () => {
        expect(ia.validateResult(ACTION.SUBMIT_ISSUE, STATE.FAILED, {}).ok).toBe(true);
        expect(ia.validateResult(ACTION.DIAGNOSE, STATE.DIVERGED, {}).ok).toBe(true);
    });

    test('close_ignore 只接受 ignored', () => {
        expect(ia.validateResult(ACTION.CLOSE_IGNORE, STATE.IGNORED, {}).ok).toBe(true);
        expect(ia.validateResult(ACTION.CLOSE_IGNORE, STATE.ISSUE_VALID, {}).code)
            .toBe('BAD_TARGET_STATE');
    });
});

describe('item_action · deriveStage（唯一阶段来源）', () => {
    const d = (actions, diagnoseState = 'settled') => ia.deriveStage({ actions, diagnoseState });

    test('零动作 + 没诊断过 → 待审核·未诊断', () => {
        expect(d([], 'none')).toBe(STAGE.REVIEW_PENDING_UNDIAGNOSED);
    });

    test('零动作 + 诊断过（含待定）→ 待审核·诊断后', () => {
        expect(d([], 'settled')).toBe(STAGE.REVIEW_PENDING_DIAGNOSED);
        expect(d([], 'undetermined')).toBe(STAGE.REVIEW_PENDING_DIAGNOSED);
    });

    test('选了动作但没下发 → 已选动作·待下发', () => {
        expect(d([{ action: ACTION.DIAGNOSE, state: STATE.QUEUED }])).toBe(STAGE.QUEUED);
    });

    test('有动作在下发中 → AI 处理中', () => {
        expect(d([{ action: ACTION.DIAGNOSE, state: STATE.RUNNING }])).toBe(STAGE.AI_PROCESSING);
    });

    test('组内部分完成 → 仍算 AI 处理中（按最靠前进度）', () => {
        const r = d([
            { action: ACTION.GEN_ISSUE_DRAFT, state: STATE.ISSUE_DRAFT_READY },
            { action: ACTION.SUBMIT_ISSUE, state: STATE.RUNNING },
        ]);
        expect(r).toBe(STAGE.AI_PROCESSING);
    });

    test('草稿产出 → 通过待闭环（等人决定提交还是再改）', () => {
        expect(d([{ action: ACTION.GEN_ISSUE_DRAFT, state: STATE.ISSUE_DRAFT_READY }]))
            .toBe(STAGE.APPROVE_PENDING);
        expect(d([{ action: ACTION.GEN_EXP_DRAFT, state: STATE.EXP_DRAFT_READY }]))
            .toBe(STAGE.APPROVE_PENDING);
    });

    test('只有诊断结果 → 回到待审核·诊断后', () => {
        expect(d([{ action: ACTION.DIAGNOSE, state: STATE.DIAGNOSED }]))
            .toBe(STAGE.REVIEW_PENDING_DIAGNOSED);
        expect(d([{ action: ACTION.CHANGE_DISPOSITION, state: STATE.DISPOSITION_CHANGED }]))
            .toBe(STAGE.REVIEW_PENDING_DIAGNOSED);
    });

    test('有失败/发散 → 驳回修正', () => {
        expect(d([{ action: ACTION.SUBMIT_ISSUE, state: STATE.FAILED }])).toBe(STAGE.REJECT_FIXING);
        expect(d([{ action: ACTION.DIAGNOSE, state: STATE.DIVERGED }])).toBe(STAGE.REJECT_FIXING);
    });

    test('失败后给了新指示（有 queued）→ 回到待下发，不再要求给指示', () => {
        // 回归：上一轮的 failed/diverged 还留在动作链里，如果失败判断在前，
        // 页面会一直显示「需要你给下一步指示」，按钮点不动、预览也不更新，
        // 而新指示其实已经排队等着下发了。
        expect(d([
            { action: ACTION.DIAGNOSE, state: STATE.DIVERGED },
            { action: ACTION.DIAGNOSE, state: STATE.QUEUED },
        ])).toBe(STAGE.QUEUED);
        expect(d([
            { action: ACTION.REVISE_THEN_SUBMIT_ISSUE, state: STATE.FAILED },
            { action: ACTION.DIAGNOSE, state: STATE.QUEUED },
        ])).toBe(STAGE.QUEUED);
    });

    /**
     * 闭环的定义：**所有**动作都在最终态。
     * 只要有没到的就不是闭环——"issue 提了但经验还是草稿"必须还挂着。
     */
    test('全部动作到最终态 → 已闭环', () => {
        expect(d([
            { action: ACTION.SUBMIT_ISSUE, state: STATE.ISSUE_VALID },
            { action: ACTION.SUBMIT_EXP, state: STATE.EXP_SUBMITTED },
        ])).toBe(STAGE.CLOSED);
    });

    test('只有一个到最终态 → 还没闭环', () => {
        expect(d([
            { action: ACTION.SUBMIT_ISSUE, state: STATE.ISSUE_VALID },
            { action: ACTION.GEN_EXP_DRAFT, state: STATE.EXP_DRAFT_READY },
        ])).toBe(STAGE.APPROVE_PENDING);
    });

    test('四种最终态都算闭环', () => {
        ia.FINAL_STATES.forEach(s => {
            expect(d([{ action: 'x', state: s }])).toBe(STAGE.CLOSED);
        });
        expect(ia.FINAL_STATES.length).toBe(4);
    });

    test('被取消的动作不参与推导；全取消则回到选动作前', () => {
        expect(d([
            { action: ACTION.SUBMIT_ISSUE, state: STATE.CANCELLED },
            { action: ACTION.SUBMIT_EXP, state: STATE.EXP_SUBMITTED },
        ])).toBe(STAGE.CLOSED);
        expect(d([{ action: ACTION.SUBMIT_ISSUE, state: STATE.CANCELLED }], 'none'))
            .toBe(STAGE.REVIEW_PENDING_UNDIAGNOSED);
    });

    test('兜底分支不会被误判成 closed（安全性）', () => {
        // 给了个并不在任何枚举里的状态，应当落到 supplement 而不是 closed
        expect(d([{ action: ACTION.DIAGNOSE, state: '__unknown__' }])).toBe(STAGE.SUPPLEMENT);
    });
});

describe('item_action · 常量自检', () => {
    test('十一个动作、每个都有目标状态定义', () => {
        // diagnose 与 diagnose_with_target 合并后由十变九；
        // 「按我说的提交」增加 issue / 经验两条后变十一
        expect(ia.ACTIONS.length).toBe(11);
        ia.ACTIONS.forEach(a => expect(ia.ACTION_TARGET_STATES[a]).toBeDefined());
    });

    test('每个动作都有 payload 必填清单（可以是空数组）', () => {
        ia.ACTIONS.forEach(a => expect(Array.isArray(ia.PAYLOAD_REQUIRED[a])).toBe(true));
    });

    test('顺序约束的两端都是合法动作', () => {
        Object.entries(ia.ORDER_BEFORE).forEach(([before, after]) => {
            expect(ia.ACTIONS).toContain(before);
            expect(ia.ACTIONS).toContain(after);
        });
    });

    test('每个阶段都有人话', () => {
        ia.STAGES.forEach(s => expect(typeof ia.STAGE_TEXT[s]).toBe('string'));
    });

    test('「按我说的提交」两条动作：必填 note、回执要能挂链接', () => {
        ['submit_user_issue', 'submit_user_exp'].forEach(k => {
            expect(ia.ACTION_META[k].need).toBe('note');
            expect(ia.PAYLOAD_REQUIRED[k].length).toBeGreaterThan(0);
            expect(ia.ACTION_GROUP[k]).toBe('other');
        });
        expect(ia.PAYLOAD_REQUIRED.submit_user_issue).toContain('issue_url');
        expect(ia.PAYLOAD_REQUIRED.submit_user_exp).toContain('experience_id');
    });

    test('人工提交动作的描述要求跳过重新诊断和旧草稿', () => {
        const issue = ia.describeActions(['submit_user_issue']);
        const exp = ia.describeActions(['submit_user_exp']);
        expect(issue).toContain('不要重新诊断');
        expect(issue).toContain('不要复用旧草稿');
        expect(issue).toContain('issue_url');
        expect(exp).toContain('临时经验');
        expect(exp).toContain('experience_id');
    });

    test('人工提交两条动作可以同时下发', () => {
        const r = ia.planActions(['submit_user_issue', 'submit_user_exp'], 'reject_fixing');
        expect(r.ok).toBe(true);
        expect(r.ordered).toEqual(['submit_user_issue', 'submit_user_exp']);
    });
});

describe('allowedActions —— 每阶段人可选的动作', () => {
    test('未诊断待审核：只能补诊断（拿不到结论时提 issue/经验都是瞎猜）', () => {
        expect(ia.allowedActions('review_pending_undiagnosed').sort())
            .toEqual(['diagnose']);
    });

    test('补充处理：可以出草稿（诊断过了，有结论可依据）', () => {
        expect(ia.allowedActions('supplement').sort())
            .toEqual(['diagnose', 'gen_exp_draft', 'gen_issue_draft']);
    });

    test('无需处理：可重新诊断，也可按人给的内容直接提交（不再生成草稿）', () => {
        expect(ia.allowedActions('no_review').sort())
            .toEqual(['diagnose', 'submit_user_exp', 'submit_user_issue']);
    });

    test('诊断后待审核：提交类 + 人工指定提交 + 诊断类 + 关闭，不给草稿', () => {
        const a = ia.allowedActions('review_pending_diagnosed');
        expect(a.sort()).toEqual([
            'close_ignore', 'diagnose',
            'revise_then_submit_exp', 'revise_then_submit_issue',
            'submit_exp', 'submit_issue',
            'submit_user_exp', 'submit_user_issue',
        ]);
        expect(a).not.toContain('gen_issue_draft');
        expect(a).not.toContain('gen_exp_draft');
    });

    test('诊断后待审核必须能重新诊断（结论不成立时的唯一出口）', () => {
        // 第 18 节删 revise_* 时把诊断一起删了，待审核页面上
        // "我不同意这个结论"没有入口——用户报过这个问题，这里钉死。
        ['review_pending_diagnosed', 'approve_pending'].forEach(s => {
            const a = ia.allowedActions(s);
            expect(a).toContain('diagnose');
        });
    });

    test('每个处理区最多两个按钮（用户定的，不要再加第三个）', () => {
        ['review_pending_diagnosed', 'approve_pending', 'supplement'].forEach(s => {
            const acts = ia.allowedActions(s);
            const byGroup = {};
            acts.forEach(k => {
                const g = ia.ACTION_GROUP[k];
                (byGroup[g] = byGroup[g] || []).push(k);
            });
            ['issue', 'experience', 'diagnose'].forEach(g => {
                expect((byGroup[g] || []).length).toBeLessThanOrEqual(2);
            });
        });
    });

    test('驳回修正：可重新诊断，也可按人给的结论直接提交', () => {
        expect(ia.allowedActions('reject_fixing').sort())
            .toEqual(['diagnose', 'submit_user_exp', 'submit_user_issue']);
    });

    test('在队/在处理/已闭环：不给任何动作', () => {
        ['queued', 'ai_processing', 'closed'].forEach(s => {
            expect(ia.allowedActions(s)).toEqual([]);
        });
    });

    test('草稿待提交：四个提交动作都在，且两两按区分组', () => {
        const a = ia.allowedActions('approve_pending');
        expect(a).toContain('revise_then_submit_issue');
        expect(a).toContain('revise_then_submit_exp');
        expect(a).toContain('submit_issue');
        expect(a).toContain('submit_exp');
    });

    test('未知阶段返回空数组，不抛异常', () => {
        expect(ia.allowedActions('nope')).toEqual([]);
        expect(ia.allowedActions(undefined)).toEqual([]);
    });

    test('每个动作都有人话名', () => {
        ia.ACTIONS.forEach(k => {
            expect(typeof ia.ACTION_META[k].label).toBe('string');
            expect(ia.ACTION_META[k].label.length).toBeGreaterThan(0);
        });
    });
});

describe('planActions 阶段闸门', () => {
    test('驳回收到的动作超出集合 → ACTION_NOT_ALLOWED，并列出可选', () => {
        const r = ia.planActions(['submit_issue'], 'reject_fixing');
        expect(r.ok).toBe(false);
        expect(r.code).toBe('ACTION_NOT_ALLOWED');
        expect(r.message).toContain('diagnose');
    });

    test('同组内的动作放行', () => {
        const r = ia.planActions(['submit_issue', 'submit_exp'], 'approve_pending');
        expect(r.ok).toBe(true);
        expect(r.ordered).toEqual(['submit_issue', 'submit_exp']);
    });

    test('不传 stage 时跳过闸门（兼容老调用方）', () => {
        expect(ia.planActions(['submit_issue']).ok).toBe(true);
    });

    test('在队阶段任何动作都拒', () => {
        const r = ia.planActions(['diagnose'], 'ai_processing');
        expect(r.ok).toBe(false);
        expect(r.code).toBe('ACTION_NOT_ALLOWED');
    });
});

describe('两个维度：process_state × diagnose_state', () => {
    test('processStateOf：待确认/疑是问题 → 待处理', () => {
        for (const v of ['pending', 'suspected_bug']) {
            expect(ia.processStateOf(v)).toBe(ia.PROCESS_STATE.PENDING);
        }
    });

    test('processStateOf：已知问题/已知非问题/待人工处理 → 无需处理', () => {
        // 「待人工处理」是 AI 给了结论（结论就是"人来办"），通知即可，
        // 不占待处理清单；人只在觉得结论不合理时重新诊断。
        for (const v of ['known_bug', 'known_non_bug', 'manual_processing']) {
            expect(ia.processStateOf(v)).toBe(ia.PROCESS_STATE.NONE_NEEDED);
        }
    });

    test('manual_processing 落 no_review，不进待审核', () => {
        const stage = ia.deriveStage({
            actions: [],
            processState: ia.processStateOf('manual_processing'),
            diagnoseState: 'settled',
        });
        expect(stage).toBe(ia.STAGE.NO_REVIEW);
    });

    test('processStateOf：未知/空值归待处理（宁可多看一眼，不漏审）', () => {
        expect(ia.processStateOf(null)).toBe(ia.PROCESS_STATE.PENDING);
        expect(ia.processStateOf('whatever')).toBe(ia.PROCESS_STATE.PENDING);
    });

    test('两个维度互不影响：entry_group 与 process_state 同源但各自成立', () => {
        expect(ia.entryGroupOf('known_bug')).toBe(ia.ENTRY_GROUP.CORRECT);
        expect(ia.processStateOf('known_bug')).toBe(ia.PROCESS_STATE.NONE_NEEDED);
        expect(ia.entryGroupOf('suspected_bug')).toBe(ia.ENTRY_GROUP.REVIEW);
        expect(ia.processStateOf('suspected_bug')).toBe(ia.PROCESS_STATE.PENDING);
    });

    test('无需处理 + 零动作 → no_review（不进待审核，也不给草稿）', () => {
        for (const d of ['none', 'settled', 'undetermined']) {
            expect(ia.deriveStage({
                actions: [], diagnoseState: d, processState: ia.PROCESS_STATE.NONE_NEEDED,
            })).toBe(STAGE.NO_REVIEW);
        }
    });

    test('待处理 + 零动作 → 仍按诊断程度分待审核（回归：不能被改动带偏）', () => {
        expect(ia.deriveStage({
            actions: [], diagnoseState: 'none', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.REVIEW_PENDING_UNDIAGNOSED);
        expect(ia.deriveStage({
            actions: [], diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.REVIEW_PENDING_DIAGNOSED);
    });

    test('链上已提交成功 → closed，即使并行的诊断还挂着草稿就绪', () => {
        // 真实事故（anomaly 271）：submit_issue 与 diagnose 并行下发，
        // 提交成功后动作行 issue_valid，但 diagnose 留下的 issue_draft_ready
        // 让页面一直显示"待裁决"并继续给提交按钮。
        expect(ia.deriveStage({
            actions: [
                { action: ACTION.DIAGNOSE, state: STATE.ISSUE_DRAFT_READY },
                { action: ACTION.SUBMIT_ISSUE, state: STATE.ISSUE_VALID },
            ],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.CLOSED);
    });

    test('历史失败 + 本轮产出了草稿 → approve_pending（AI 已经回来了）', () => {
        // 真实事故（结果 32 的异常 290 / 293）：上一轮 diagnose:diverged 或
        // revise_then_submit_issue:failed 留在链上，人给了重新指示后本轮诊断
        // 交回 issue_draft_ready。失败判断若排在草稿之前，界面会一直显示
        // "需重新指示"，明明草稿已经摆在眼前。
        expect(ia.deriveStage({
            actions: [
                { action: ACTION.DIAGNOSE, state: STATE.DIVERGED },
                { action: ACTION.DIAGNOSE, state: STATE.ISSUE_DRAFT_READY },
            ],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.APPROVE_PENDING);
        expect(ia.deriveStage({
            actions: [
                { action: ACTION.REVISE_THEN_SUBMIT_ISSUE, state: STATE.FAILED },
                { action: ACTION.DIAGNOSE, state: STATE.ISSUE_DRAFT_READY },
            ],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.APPROVE_PENDING);
    });

    test('失败/发散且没有任何新产出 → reject_fixing（原用例保留）', () => {
        expect(ia.deriveStage({
            actions: [{ action: ACTION.DIAGNOSE, state: STATE.DIVERGED }],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.REJECT_FIXING);
        expect(ia.deriveStage({
            actions: [{ action: ACTION.DIAGNOSE, state: STATE.FAILED }],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.REJECT_FIXING);
    });

    test('草稿就绪但没提交 → 仍 approve_pending（别把待提交的也判完）', () => {
        expect(ia.deriveStage({
            actions: [{ action: ACTION.DIAGNOSE, state: STATE.ISSUE_DRAFT_READY }],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.APPROVE_PENDING);
    });

    test('闭环按动作先后判：最后一条是提交成功 → closed（真实链 290/293）', () => {
        // 结果 32 的真实动作链。集合视角下 `diverged` / `failed` 既非最终态
        // 也非草稿态，every(...) 永远为假，异常侧都已经 done/issue_filed 了，
        // 问题项还挂着「待处理·诊断有结论」。
        expect(ia.deriveStage({
            actions: [
                { action: ACTION.DIAGNOSE, state: STATE.DIVERGED },
                { action: ACTION.DIAGNOSE, state: STATE.ISSUE_DRAFT_READY },
                { action: ACTION.SUBMIT_ISSUE, state: STATE.ISSUE_VALID },
            ],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.CLOSED);
        expect(ia.deriveStage({
            actions: [
                { action: ACTION.REVISE_THEN_SUBMIT_ISSUE, state: STATE.FAILED },
                { action: ACTION.DIAGNOSE, state: STATE.ISSUE_DRAFT_READY },
                { action: ACTION.REVISE_THEN_SUBMIT_ISSUE, state: STATE.ISSUE_VALID },
            ],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.CLOSED);
    });

    test('草稿之后才是失败 → reject_fixing（不能拿旧草稿掩盖这次失败）', () => {
        // 人点「修改后提交」，AI 改到一半报错。草稿是失败那轮之前的产物，
        // 早已过期；页面若给「直接提交」，人会以为改成功了。
        expect(ia.deriveStage({
            actions: [
                { action: ACTION.DIAGNOSE, state: STATE.ISSUE_DRAFT_READY },
                { action: ACTION.REVISE_THEN_SUBMIT_ISSUE, state: STATE.FAILED },
            ],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.REJECT_FIXING);
        expect(ia.deriveStage({
            actions: [
                { action: ACTION.DIAGNOSE, state: STATE.ISSUE_DRAFT_READY },
                { action: ACTION.DIAGNOSE, state: STATE.DIVERGED },
            ],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.REJECT_FIXING);
    });

    test('人工要求的草稿（gen_exp_draft）不被前一条终态掩盖', () => {
        // 「issue 提了、经验草稿还等人改」必须还挂着。gen_*_draft 是人明确
        // 要求再起草一份，不是诊断顺带给的建议，不能当可忽略的中间态。
        expect(ia.deriveStage({
            actions: [
                { action: ACTION.SUBMIT_ISSUE, state: STATE.ISSUE_VALID },
                { action: ACTION.GEN_EXP_DRAFT, state: STATE.EXP_DRAFT_READY },
            ],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.APPROVE_PENDING);
    });

    test('无需处理 + 重查完 → 仍是 no_review（重查是纠正手段，不是新一轮审核）', () => {
        // 这类条目本来就不需要审核。重查完搬进待审核队列，等于每天冒出一批
        // 没人该裁的「待裁决」。真正变了结论的，诊断会带出草稿 → 走 approve_pending。
        expect(ia.deriveStage({
            actions: [{ action: ACTION.DIAGNOSE, state: STATE.DIAGNOSED }],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.NONE_NEEDED,
        })).toBe(STAGE.NO_REVIEW);
        expect(ia.deriveStage({
            actions: [{ action: ACTION.CHANGE_DISPOSITION, state: STATE.DISPOSITION_CHANGED }],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.NONE_NEEDED,
        })).toBe(STAGE.NO_REVIEW);
    });

    test('待处理 + 诊断完成 → 仍是诊断后待审核（对照组）', () => {
        expect(ia.deriveStage({
            actions: [{ action: ACTION.DIAGNOSE, state: STATE.DIAGNOSED }],
            diagnoseState: 'settled', processState: ia.PROCESS_STATE.PENDING,
        })).toBe(STAGE.REVIEW_PENDING_DIAGNOSED);
    });

    test('无需处理 + 动作全取消 → 回 no_review（不是待审核）', () => {
        expect(ia.deriveStage({
            actions: [{ action: ACTION.GEN_ISSUE_DRAFT, state: STATE.CANCELLED }],
            diagnoseState: 'none', processState: ia.PROCESS_STATE.NONE_NEEDED,
        })).toBe(STAGE.NO_REVIEW);
    });

    test('不传 processState 时按待处理算（老调用方兼容）', () => {
        expect(ia.deriveStage({ actions: [], diagnoseState: 'none' }))
            .toBe(STAGE.REVIEW_PENDING_UNDIAGNOSED);
    });

    test('标签表覆盖全部取值', () => {
        expect(Object.keys(ia.PROCESS_STATE_TEXT).sort())
            .toEqual([...ia.PROCESS_STATES].sort());
        expect(Object.keys(ia.DIAGNOSE_STATE_TEXT).sort())
            .toEqual([...ia.DIAGNOSE_STATES].sort());
        expect(ia.PROCESS_STATE_TEXT[ia.PROCESS_STATE.PENDING]).toBe('待处理');
        expect(ia.PROCESS_STATE_TEXT[ia.PROCESS_STATE.NONE_NEEDED]).toBe('无需处理');
        expect(ia.DIAGNOSE_STATE_TEXT[ia.DIAGNOSE_STATE.NONE]).toBe('未诊断');
        expect(ia.DIAGNOSE_STATE_TEXT[ia.DIAGNOSE_STATE.CONCLUSIVE]).toBe('诊断有结论');
        expect(ia.DIAGNOSE_STATE_TEXT[ia.DIAGNOSE_STATE.INCONCLUSIVE]).toBe('诊断无结论');
    });
});

describe('扁平化后的动作集与互斥规则', () => {
    test('「修改后提交」是独立动作，终态直接是提交态', () => {
        expect(ia.ACTION_TARGET_STATES[ia.ACTION.REVISE_THEN_SUBMIT_ISSUE])
            .toContain(ia.STATE.ISSUE_VALID);
        expect(ia.ACTION_TARGET_STATES[ia.ACTION.REVISE_THEN_SUBMIT_EXP])
            .toContain(ia.STATE.EXP_SUBMITTED);
    });

    test('「修改后提交」不能和「直接提交」同时选', () => {
        const a = ia.planActions(['revise_then_submit_issue', 'submit_issue'],
            null, {});
        expect(a.ok).toBe(false);
        expect(a.code).toBe('OVERLAPPING_PLAN');
        const b = ia.planActions(['revise_then_submit_exp', 'submit_exp'], null, {});
        expect(b.code).toBe('OVERLAPPING_PLAN');
    });

    test('「修改后提交」单独选是合法的', () => {
        expect(ia.planActions(['revise_then_submit_issue'], null, {}).ok).toBe(true);
        expect(ia.planActions(['revise_then_submit_exp'], null, {}).ok).toBe(true);
    });

    test('改定性和重新诊断不能同时选（一个下结论一个去查）', () => {
        const r = ia.planActions(['change_disposition', 'diagnose'],
            null, { target_disposition: 'product_issue' });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('AMBIGUOUS_TARGET');
    });

    test('诊断的方向是选填：不给也能走，给了必须合法', () => {
        // 合并后 diagnose 同时承担「自由排查」和「按方向查」，
        // 所以不再有 NO_TARGET_DISPOSITION 这个分支
        expect(ia.planActions(['diagnose'], null, {}).ok).toBe(true);
        expect(ia.planActions(['diagnose'], null,
            { target_disposition: 'non_product_issue' }).ok).toBe(true);
        expect(ia.planActions(['diagnose'], null,
            { target_disposition: 'bogus' }).code).toBe('BAD_TARGET_DISPOSITION');
        // 改定性仍然必填方向
        expect(ia.planActions(['change_disposition'], null, {}).code)
            .toBe('NO_TARGET_DISPOSITION');
    });

    test('给了方向但动作链里没有能消费它的动作仍要拒', () => {
        expect(ia.planActions(['close_ignore'], null,
            { target_disposition: 'product_issue' }).code).toBe('ORPHAN_TARGET_DISPOSITION');
    });

    test('每个动作都有分组，分组只有四类', () => {
        const valid = ['issue', 'experience', 'diagnose', 'other'];
        for (const a of ia.ACTIONS) {
            expect(valid).toContain(ia.ACTION_GROUP[a]);
        }
        expect(Object.keys(ia.ACTION_GROUP).sort()).toEqual([...ia.ACTIONS].sort());
        expect(Object.keys(ia.ACTION_GROUP_META).sort()).toEqual([...valid].sort());
    });

    test('每个动作都有回执必填字段定义（含新增的两个）', () => {
        for (const a of ia.ACTIONS) {
            expect(Array.isArray(ia.PAYLOAD_REQUIRED[a])).toBe(true);
        }
        // 修改后提交要求的是提交凭据，不是草稿正文
        expect(ia.PAYLOAD_REQUIRED[ia.ACTION.REVISE_THEN_SUBMIT_ISSUE])
            .toEqual(ia.PAYLOAD_REQUIRED[ia.ACTION.SUBMIT_ISSUE]);
        expect(ia.PAYLOAD_REQUIRED[ia.ACTION.REVISE_THEN_SUBMIT_EXP])
            .toEqual(ia.PAYLOAD_REQUIRED[ia.ACTION.SUBMIT_EXP]);
    });

    test('no_review 有人话，且不在执行类阶段里', () => {
        expect(typeof ia.STAGE_TEXT[ia.STAGE.NO_REVIEW]).toBe('string');
        expect(Object.values(ia.STAGE)).toContain('no_review');
    });
});
