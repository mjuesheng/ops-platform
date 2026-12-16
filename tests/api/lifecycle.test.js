'use strict';

/**
 * 异常闭环状态：`derive` 是纯函数，`close` 是唯一写 done 的地方。
 *
 * 盯住几条容易搞错的语义：
 *  - done 必须有证据（issue_url / experience_id / done_reason 无效/重复）；
 *    标了 done 没证据 → needs_decision，不能悄悄当成 idle 或 done；
 *  - 失败/超时/分歧一律落 needs_decision，"有结论"不等于"没出错"；
 *  - 优先级有顺序：batch 在跑 > 失败 > 产物 > 待办（顺序反了页面就会说谎）；
 *  - sync 遇到 done 不写库，闭环只能走 close（否则绕过证据校验）。
 */

const lifecycle = require('../../Service/dfx_platform/lifecycle');

/** 极简内存版连接池：只认 UPDATE testclaw_anomalies 的两条语句 */
function makePool(anomalies = [], actions = [], items = []) {
    const st = {
        anomalies: anomalies.map(a => Object.assign({}, a)),
        actions: actions.map(a => Object.assign({}, a)),
        items: items.map(i => Object.assign({}, i)),
        writes: [],
    };
    return {
        get anomalies() { return st.anomalies; },
        get actions() { return st.actions; },
        get items() { return st.items; },
        get writes() { return st.writes; },
        async query(sql, params = []) {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (/^UPDATE testclaw_anomalies SET lifecycle_state = \? WHERE id = \?/.test(s)) {
                const a = st.anomalies.find(x => x.id === params[1]);
                if (a) a.lifecycle_state = params[0];
                st.writes.push({ kind: 'lifecycle_state', state: params[0], id: params[1] });
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^UPDATE testclaw_anomalies SET lifecycle_state = \?, done_reason = \?, done_at = NOW\(\)/.test(s)) {
                // sets 顺序固定：lifecycle_state, done_reason [, issue_url] [, experience_id]
                const row = { kind: 'done', reason: params[1] };
                let i = 2;
                if (s.includes('issue_url = ?')) { row.issue_url = params[i++]; }
                if (s.includes('experience_id = ?')) { row.experience_id = params[i++]; }
                row.id = params[params.length - 1];
                const a = st.anomalies.find(x => x.id === row.id);
                if (a) {
                    a.lifecycle_state = 'done';
                    a.done_reason = row.reason;
                    a.issue_url = row.issue_url || null;
                    a.experience_id = row.experience_id || null;
                }
                st.writes.push(row);
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^SELECT id, lifecycle_state, done_reason, issue_url, experience_id FROM testclaw_anomalies WHERE id = \?/.test(s)) {
                // 返回拷贝：真实 mysql 驱动是一次性快照，不会跟着后续 UPDATE 变化。
                // 直接回传引用的话，reopen() 拿到的 a 会被自己的 UPDATE 改掉。
                return [st.anomalies.filter(x => x.id === params[0])
                    .map(x => Object.assign({}, x))];
            }
            // reopen 在 lifecycle_state 不是 done 时会看一眼 stage：
            // stage='closed' 的不一致历史数据也要允许重开
            if (/^SELECT stage FROM ops_anomaly_item WHERE anomaly_id = \? LIMIT 1/.test(s)) {
                const hit = (st.items || []).filter(i => i.anomaly_id === params[0]).slice(0, 1);
                return [hit.map(i => ({ stage: i.stage }))];
            }
            // reopen：闭环标记下线，记住上次为什么收口
            if (/^UPDATE testclaw_anomalies SET lifecycle_state = 'reviewing', done_reason = \?, done_at = NULL WHERE id = \?/.test(s)) {
                const a = st.anomalies.find(x => x.id === params[1]);
                // 先取旧值再改：真实的 reopen() 也是先 SELECT 再 UPDATE
                const from = a ? a.done_reason : null;
                if (a) { a.lifecycle_state = 'reviewing'; a.done_reason = params[0]; a.done_at = null; }
                st.writes.push({ kind: 'reopen', from, id: params[1] });
                return [{ affectedRows: a ? 1 : 0 }];
            }
            // reopen：作废本轮还活着的动作
            if (/^UPDATE ops_anomaly_action .* SET a\.state = 'cancelled'/.test(s)) {
                const n = st.actions.filter(x => x.anomaly_id === params[0] && x.state !== 'cancelled').length;
                st.actions.forEach(x => {
                    if (x.anomaly_id === params[0] && x.state !== 'cancelled') x.state = 'cancelled';
                });
                st.writes.push({ kind: 'cancel_actions', anomalyId: params[0], n });
                return [{ affectedRows: n }];
            }
            throw new Error(`未预期的 SQL: ${s.slice(0, 90)}`);
        },
    };
}

function anomaly(over = {}) {
    return Object.assign({ id: 1, lifecycle_state: 'idle', done_reason: null,
        issue_url: null, experience_id: null, disposition: null, verdict: null,
        is_current: 1 }, over);
}

describe('lifecycle · derive 纯函数', () => {
    test('判了 done 且有 issue_url → done，且 closed=true', () => {
        const d = lifecycle.derive({ anomaly: anomaly({ lifecycle_state: 'done',
            done_reason: 'issue_filed', issue_url: 'http://git/1' }) });
        expect(d.state).toBe('done');
        expect(d.closed).toBe(true);
        expect(d.reason).toContain('http://git/1');
    });

    test('判了 done 且有 experience_id → done', () => {
        const d = lifecycle.derive({ anomaly: anomaly({ lifecycle_state: 'done',
            done_reason: 'experience_published', experience_id: 'exp-9' }) });
        expect(d.state).toBe('done');
        expect(d.reason).toContain('exp-9');
    });

    test('done_reason=invalid 不需要外部证据', () => {
        const d = lifecycle.derive({ anomaly: anomaly({ lifecycle_state: 'done',
            done_reason: 'invalid' }) });
        expect(d.state).toBe('done');
        expect(d.closed).toBe(true);
    });

    test('done_reason=duplicate 也不需要证据', () => {
        const d = lifecycle.derive({ anomaly: anomaly({ lifecycle_state: 'done',
            done_reason: 'duplicate' }) });
        expect(d.state).toBe('done');
    });

    test('判了 done 但没任何证据 → needs_decision（数据不一致要说出来）', () => {
        const d = lifecycle.derive({ anomaly: anomaly({ lifecycle_state: 'done',
            done_reason: 'issue_filed' }) });
        expect(d.state).toBe('needs_decision');
        expect(d.closed).toBe(false);
        expect(d.reason).toContain('缺少证据');
    });

    // 这条单独立出来是因为第一版的 derive 会落空到 idle，
    // 把"状态表里写着 done、实际没有证据"藏起来——正是要暴露的东西。
    test('缺证据时绝不返回 idle（否则页面看着像还没开始）', () => {
        const d = lifecycle.derive({ anomaly: anomaly({ lifecycle_state: 'done',
            done_reason: 'issue_filed', disposition: 'product_issue' }) });
        expect(d.state).not.toBe('idle');
        expect(d.state).not.toBe('reviewing');
    });

    test('有批次在跑 → dispatched，带上进度', () => {
        const d = lifecycle.derive({
            anomaly: anomaly({ disposition: 'product_issue' }),
            batches: [{ id: 12, status: 'processing', total: 5, done_count: 3 }],
        });
        expect(d.state).toBe('dispatched');
        expect(d.reason).toContain('#12');
        expect(d.reason).toContain('3/5');
    });

    test('批在跑优先于失败行 —— 正在做的不催人', () => {
        const d = lifecycle.derive({
            anomaly: anomaly({ disposition: 'product_issue' }),
            batches: [{ id: 7, status: 'processing', total: 2, done_count: 0 }],
            reviews: [{ id: 1, status: 'rejected', processing_state: 'failed' }],
        });
        expect(d.state).toBe('dispatched');
    });

    test('审核行处理失败 → needs_decision', () => {
        const d = lifecycle.derive({
            anomaly: anomaly({ disposition: 'product_issue' }),
            reviews: [{ id: 1, status: 'approved', processing_state: 'failed' }],
        });
        expect(d.state).toBe('needs_decision');
        expect(d.reason).toContain('1 条处理失败');
    });

    test('纠正行处理失败同样 → needs_decision（两条路不能只算一条）', () => {
        const d = lifecycle.derive({
            anomaly: anomaly({ verdict: 'bug', disposition: null }),
            corrections: [{ id: 3, status: 'pending', processing_state: 'failed' }],
        });
        expect(d.state).toBe('needs_decision');
        expect(d.reason).toContain('处理失败');
    });

    test('回执发散（diverged）→ needs_decision', () => {
        const d = lifecycle.derive({
            anomaly: anomaly({ disposition: 'product_issue' }),
            reviews: [{ id: 2, status: 'approved', processing_state: 'done', diverged: 1 }],
        });
        expect(d.state).toBe('needs_decision');
        expect(d.reason).toContain('不一致');
    });

    test('批次部分失败 → needs_decision', () => {
        const d = lifecycle.derive({
            anomaly: anomaly({ disposition: 'product_issue' }),
            batches: [{ id: 5, status: 'partial_failed', total: 3, done_count: 2, failed_count: 1 }],
        });
        expect(d.state).toBe('needs_decision');
        expect(d.reason).toContain('#5');
    });

    test('有产物待人决定 → needs_decision，并说清是哪种草稿', () => {
        const d = lifecycle.derive({
            anomaly: anomaly({ disposition: 'non_product_issue' }),
            artifacts: [
                { id: 1, kind: 'issue', status: 'proposed' },
                { id: 2, kind: 'experience', status: 'proposed' },
            ],
        });
        expect(d.state).toBe('needs_decision');
        expect(d.reason).toContain('issue');
        expect(d.reason).toContain('经验');
    });

    test('已提交/已丢弃的产物不再算待办', () => {
        const d = lifecycle.derive({
            anomaly: anomaly({ disposition: 'product_issue' }),
            artifacts: [{ id: 1, kind: 'issue', status: 'submitted' }],
            reviews: [{ id: 1, status: 'approved', processing_state: 'done' }],
        });
        // 处理完了但没闭环证据 → 明确说结论是什么、还差哪一步，不是 reviewing。
        // 只说"没证据"人看不出该做什么（真实案例 #234）。
        expect(d.state).toBe('needs_decision');
        expect(d.reason).toContain('结论');
        expect(d.reason).toContain('提 issue');
    });

    test('有待裁决的审核行 → reviewing', () => {
        const d = lifecycle.derive({
            anomaly: anomaly({ disposition: 'product_issue' }),
            reviews: [{ id: 1, status: 'pending', processing_state: 'pending' }],
        });
        expect(d.state).toBe('reviewing');
        expect(d.reason).toContain('1 条待裁决');
    });

    test('纠正已下发未回执 → reviewing', () => {
        const d = lifecycle.derive({
            anomaly: anomaly({ verdict: 'suspected_bug' }),
            corrections: [{ id: 1, status: 'dispatched', processing_state: 'processing' }],
        });
        expect(d.state).toBe('reviewing');
        expect(d.reason).toContain('纠正未完成');
    });

    test('已处理但没闭环证据 → needs_decision，不是 reviewing（别让人一直等）', () => {
        const d = lifecycle.derive({
            anomaly: anomaly({ disposition: 'non_product_issue' }),
            reviews: [{ id: 1, status: 'approved', processing_state: 'done' }],
        });
        expect(d.state).toBe('needs_decision');
        // 结论要摆出来，并指明按这个结论该怎么收口
        expect(d.reason).toContain('不是产品问题');
        expect(d.reason).toContain('判为"不是问题"');
    });

    test('机器没给出趋向 → idle', () => {
        const d = lifecycle.derive({ anomaly: anomaly({ disposition: null }) });
        expect(d.state).toBe('idle');
        expect(d.reason).toContain('机器没给出趋向');
    });

    test('已有趋向但没人建审核行 → reviewing（等建行，不是等执行机）', () => {
        const d = lifecycle.derive({ anomaly: anomaly({ disposition: 'undetermined' }) });
        expect(d.state).toBe('reviewing');
        expect(d.reason).toContain('等待建审核行');
    });

    test('空输入不抛异常（页面可能拿到不完整行）', () => {
        expect(lifecycle.derive()).toEqual(expect.objectContaining({ state: 'idle' }));
        expect(lifecycle.derive({})).toEqual(expect.objectContaining({ state: 'idle' }));
    });

    test('STATE 数组即严重程度顺序，done 在最后', () => {
        expect(lifecycle.STATE).toEqual(['idle', 'reviewing', 'dispatched', 'needs_decision', 'done']);
    });
});

describe('lifecycle · isClosed', () => {
    test('done + issue_url → true', () => {
        expect(lifecycle.isClosed(anomaly({ lifecycle_state: 'done', issue_url: 'u' }))).toBe(true);
    });

    test('done + experience_id → true', () => {
        expect(lifecycle.isClosed(anomaly({ lifecycle_state: 'done', experience_id: 'e' }))).toBe(true);
    });

    test('done + done_reason=invalid → true（结论本身就是证据）', () => {
        expect(lifecycle.isClosed(anomaly({ lifecycle_state: 'done', done_reason: 'invalid' }))).toBe(true);
    });

    test('done 没证据 → false（暴露不一致，不默默放过）', () => {
        expect(lifecycle.isClosed(anomaly({ lifecycle_state: 'done', done_reason: 'issue_filed' }))).toBe(false);
    });

    test('有 issue_url 但状态没跟上 done → false', () => {
        expect(lifecycle.isClosed(anomaly({ lifecycle_state: 'reviewing', issue_url: 'u' }))).toBe(false);
    });

    test('null / undefined 不抛异常', () => {
        expect(lifecycle.isClosed(null)).toBe(false);
        expect(lifecycle.isClosed(undefined)).toBe(false);
    });
});

describe('lifecycle · close 是唯一写 done 的入口', () => {
    test('issue_filed 带 url → 写 done', async () => {
        const pool = makePool([anomaly()]);
        const r = await lifecycle.close(pool, 1, { reason: 'issue_filed', issueUrl: 'http://git/9' });
        expect(r.ok).toBe(true);
        expect(pool.anomalies[0].lifecycle_state).toBe('done');
        expect(pool.anomalies[0].issue_url).toBe('http://git/9');
        expect(pool.writes[0].reason).toBe('issue_filed');
    });

    test('experience_published 带 id → 写 done', async () => {
        const pool = makePool([anomaly()]);
        const r = await lifecycle.close(pool, 1, { reason: 'experience_published', experienceId: 'exp-1' });
        expect(r.ok).toBe(true);
        expect(pool.anomalies[0].experience_id).toBe('exp-1');
        expect(pool.writes[0].issue_url).toBeUndefined();
    });

    test('invalid 不需要产物', async () => {
        const pool = makePool([anomaly()]);
        const r = await lifecycle.close(pool, 1, { reason: 'invalid' });
        expect(r.ok).toBe(true);
        expect(pool.anomalies[0].done_reason).toBe('invalid');
    });

    test('duplicate 不需要产物', async () => {
        const pool = makePool([anomaly()]);
        expect((await lifecycle.close(pool, 1, { reason: 'duplicate' })).ok).toBe(true);
    });

    test('原因不在白名单 → BAD_DONE_REASON，一行都不写', async () => {
        const pool = makePool([anomaly()]);
        const r = await lifecycle.close(pool, 1, { reason: 'looks_fine' });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('BAD_DONE_REASON');
        expect(pool.writes.length).toBe(0);
    });

    test('缺 reason → BAD_DONE_REASON', async () => {
        const pool = makePool([anomaly()]);
        const r = await lifecycle.close(pool, 1, {});
        expect(r.code).toBe('BAD_DONE_REASON');
        expect(pool.writes.length).toBe(0);
    });

    test('issue_filed 但不给 url → NO_EVIDENCE（假完成要拦下）', async () => {
        const pool = makePool([anomaly()]);
        const r = await lifecycle.close(pool, 1, { reason: 'issue_filed' });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NO_EVIDENCE');
        expect(r.message).toContain('假完成');
        expect(pool.writes.length).toBe(0);
    });

    test('experience_published 但不给 id → NO_EVIDENCE', async () => {
        const pool = makePool([anomaly()]);
        const r = await lifecycle.close(pool, 1, { reason: 'experience_published' });
        expect(r.code).toBe('NO_EVIDENCE');
    });

    test('DONE_REASON 四值与设计一致', () => {
        expect(lifecycle.DONE_REASON).toEqual(
            ['issue_filed', 'experience_published', 'invalid', 'duplicate']);
    });
});

describe('lifecycle · sync 落 lifecycle_state', () => {
    test('状态变了才写', async () => {
        const pool = makePool([anomaly({ lifecycle_state: 'idle' })]);
        const r = await lifecycle.sync(pool, 1, { anomaly: anomaly({ lifecycle_state: 'idle',
            disposition: 'product_issue' }), reviews: [{ id: 1, status: 'pending' }] });
        expect(r.state).toBe('reviewing');
        expect(r.changed).toBe(true);
        expect(pool.writes.length).toBe(1);
        expect(pool.anomalies[0].lifecycle_state).toBe('reviewing');
    });

    test('状态没变就不写（每次回执都写是纯噪音）', async () => {
        const pool = makePool([anomaly({ lifecycle_state: 'reviewing' })]);
        const r = await lifecycle.sync(pool, 1, { anomaly: anomaly({ lifecycle_state: 'reviewing',
            disposition: 'product_issue' }), reviews: [{ id: 1, status: 'pending' }] });
        expect(r.changed).toBe(false);
        expect(pool.writes.length).toBe(0);
    });

    test('派生出 done 时 sync 不写库 —— 闭环必须走 close 带证据', async () => {
        const pool = makePool([anomaly({ lifecycle_state: 'dispatched' })]);
        const r = await lifecycle.sync(pool, 1, { anomaly: anomaly({ lifecycle_state: 'done',
            issue_url: 'http://git/1' }) });
        expect(r.state).toBe('done');
        expect(r.changed).toBe(false);
        expect(pool.writes.length).toBe(0);
    });

    test('返回原因，供页面直接显示', async () => {
        const pool = makePool([anomaly()]);
        const r = await lifecycle.sync(pool, 1, {
            anomaly: anomaly({ disposition: 'product_issue' }),
            reviews: [{ id: 1, status: 'pending' }],
        });
        expect(r.reason).toContain('待裁决');
    });
});

describe('lifecycle · reopen 把已闭环的退回来', () => {
    const closed = (over = {}) => anomaly(Object.assign({
        lifecycle_state: 'done', done_reason: 'invalid', done_at: new Date('2026-10-01'),
    }, over));

    test('闭环标记下线，done_reason 留成 reopened（保住当初为什么收口）', async () => {
        const pool = makePool([closed()]);
        const r = await lifecycle.reopen(pool, 1);
        expect(r.ok).toBe(true);
        expect(r.from).toBe('invalid');
        expect(pool.anomalies[0].lifecycle_state).toBe('reviewing');
        expect(pool.anomalies[0].done_reason).toBe('reopened');
        expect(pool.anomalies[0].done_at).toBeNull();
    });

    test('已提交的 issue_url / experience_id 保留 —— 那是既成事实', async () => {
        const pool = makePool([closed({ done_reason: 'issue_filed', issue_url: 'http://git/9' })]);
        await lifecycle.reopen(pool, 1);
        expect(pool.anomalies[0].issue_url).toBe('http://git/9');
    });

    test('本轮动作全部作废 —— 否则 deriveStage 仍看到"全终态"，页面立刻又打回已闭环', async () => {
        const pool = makePool([closed()], [
            { id: 10, anomaly_id: 1, action: 'submit_issue', state: 'issue_valid' },
            { id: 11, anomaly_id: 1, action: 'submit_exp', state: 'exp_submitted' },
            { id: 12, anomaly_id: 2, action: 'submit_issue', state: 'issue_valid' },
        ]);
        const r = await lifecycle.reopen(pool, 1);
        expect(r.ok).toBe(true);
        expect(pool.actions.filter(a => a.anomaly_id === 1).every(a => a.state === 'cancelled')).toBe(true);
        // 别的异常的动作一点都不许动
        expect(pool.actions.find(a => a.id === 12).state).toBe('issue_valid');
    });

    test('重复打开不报错，但也是幂等的（已 cancelled 的不再写）', async () => {
        const pool = makePool([closed()], [
            { id: 10, anomaly_id: 1, action: 'submit_issue', state: 'cancelled' },
        ]);
        await lifecycle.reopen(pool, 1);
        const cancelWrite = pool.writes.find(w => w.kind === 'cancel_actions');
        expect(cancelWrite.n).toBe(0);
    });

    test('没闭环的拒绝重开（lifecycle 不是 done，stage 也不是 closed）', async () => {
        const pool = makePool([anomaly({ lifecycle_state: 'reviewing' })],
            [], [{ id: 3, anomaly_id: 1, stage: 'review_pending_diagnosed' }]);
        const r = await lifecycle.reopen(pool, 1);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NOT_CLOSED');
        expect(pool.writes.length).toBe(0);
    });

    test('标了 done 但没证据、stage 也没闭环 → 不许重开（先修数据）', async () => {
        const pool = makePool([anomaly({ lifecycle_state: 'done', done_reason: 'issue_filed' })],
            [], [{ id: 3, anomaly_id: 1, stage: 'review_pending_diagnosed' }]);
        const r = await lifecycle.reopen(pool, 1);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NOT_CLOSED');
    });

    test('stage 已 closed 但 lifecycle 没写 done → 允许重开（两个状态机不一致的历史数据）', async () => {
        // 真实案例：close_ignore 直接落 ignored，planItemActions 没调 lifecycle.close，
        // 于是 stage=closed 而 lifecycle_state 还是 reviewing。页面按 stage 渲染
        // 「已闭环 + 重新打开」，后端只认 lifecycle 的话就会把人挡在外面。
        const pool = makePool([anomaly({ lifecycle_state: 'reviewing', done_reason: null })],
            [{ id: 10, anomaly_id: 1, action: 'close_ignore', state: 'ignored' }],
            [{ id: 3, anomaly_id: 1, stage: 'closed' }]);
        const r = await lifecycle.reopen(pool, 1);
        expect(r.ok).toBe(true);
        expect(pool.anomalies[0].lifecycle_state).toBe('reviewing');
        expect(pool.anomalies[0].done_reason).toBe('reopened');
        expect(pool.actions[0].state).toBe('cancelled');
    });

    test('不存在的异常给出 NOT_FOUND', async () => {
        const pool = makePool([]);
        const r = await lifecycle.reopen(pool, 999);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NOT_FOUND');
    });

    test('重开之后 derive 不再判成 done', async () => {
        const pool = makePool([closed({ done_reason: 'issue_filed', issue_url: 'http://git/9' })]);
        await lifecycle.reopen(pool, 1);
        const d = lifecycle.derive({ anomaly: pool.anomalies[0],
            reviews: [{ id: 2, status: 'pending' }] });
        expect(d.state).not.toBe('done');
        expect(d.closed).toBe(false);
    });
});

describe('lifecycle · 文案', () => {
    test('doneReasonText 四种原因各有说法', () => {
        expect(lifecycle.doneReasonText({ done_reason: 'issue_filed', issue_url: 'u' }))
            .toContain('已提交 issue');
        expect(lifecycle.doneReasonText({ done_reason: 'experience_published', experience_id: 'e' }))
            .toContain('已沉淀为经验');
        expect(lifecycle.doneReasonText({ done_reason: 'invalid' })).toContain('无效');
        expect(lifecycle.doneReasonText({ done_reason: 'duplicate' })).toContain('重复');
        expect(lifecycle.doneReasonText({})).toBe('已闭环');
    });

    test('artifactKindLabel 把 experience_draft 也算经验', () => {
        expect(lifecycle.artifactKindLabel('issue')).toBe('issue');
        expect(lifecycle.artifactKindLabel('experience')).toBe('经验');
        expect(lifecycle.artifactKindLabel('experience_draft')).toBe('经验');
        expect(lifecycle.artifactKindLabel('unknown_kind')).toBe('unknown_kind');
        expect(lifecycle.artifactKindLabel(null)).toBe('产物');
    });
});
