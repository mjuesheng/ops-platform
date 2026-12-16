'use strict';

/**
 * 已闭环的异常重新打开。
 *
 * 这条链要同时动四处，缺一处就卡住或立刻被打回，所以测试逐项盯住：
 *   1. lifecycle.reopen —— 清闭环标记 + 作废本轮动作（不动作就立刻又算出 closed）
 *   2. 旧审核行 processing_state done → not_required（否则建不出新待审行）
 *   3. 旧审核行一律 superseded（否则同一异常出现两条 pending）
 *   4. ensureReviewRow 建新 pending + syncLifecycle 落 reviewing
 *
 * 另外守住：已提交的 issue_url / experience_id 不能被清掉（既成事实），
 * 无需处理组不硬塞审核行，没闭环的拒绝重开。
 */

const review = require('../../Service/dfx_platform/anomaly_review');

function makePool(seed = {}) {
    const anomalies = (seed.anomalies || []).map(a => Object.assign({}, a));
    const reviews = (seed.reviews || []).map(r => Object.assign({}, r));
    const actions = (seed.actions || []).map(a => Object.assign({}, a));
    const items = (seed.items || []).map(i => Object.assign({}, i));
    let nextId = seed.nextId || 100;
    const log = [];
    return {
        anomalies, reviews, actions, items, log,
        async query(sql, params = []) {
            const s = sql.replace(/\s+/g, ' ').trim();

            if (/^SELECT id, result_id, verdict, disposition, disposition_confidence/.test(s)) {
                const hit = anomalies.filter(a => a.id === params[0]);
                return [hit.map(a => Object.assign({}, a))];
            }
            if (/^SELECT id, lifecycle_state, done_reason, issue_url, experience_id FROM testclaw_anomalies/.test(s)) {
                const hit = anomalies.filter(a => a.id === params[0]);
                return [hit.map(a => Object.assign({}, a))];
            }
            if (/^SELECT stage FROM ops_anomaly_item WHERE anomaly_id = \? LIMIT 1/.test(s)) {
                const hit = items.filter(i => i.anomaly_id === params[0]).slice(0, 1);
                return [hit.map(i => ({ stage: i.stage }))];
            }
            if (/^UPDATE testclaw_anomalies SET lifecycle_state = 'reviewing', done_reason = \?/.test(s)) {
                const a = anomalies.find(x => x.id === params[1]);
                if (a) { a.lifecycle_state = 'reviewing'; a.done_reason = params[0]; a.done_at = null; }
                log.push({ kind: 'reopen', id: params[1] });
                return [{ affectedRows: a ? 1 : 0 }];
            }
            if (/^UPDATE ops_anomaly_action .* SET a\.state = 'cancelled'/.test(s)) {
                let n = 0;
                actions.forEach(a => {
                    if (a.anomaly_id === params[0] && a.state !== 'cancelled') { a.state = 'cancelled'; n++; }
                });
                log.push({ kind: 'cancel_actions', n });
                return [{ affectedRows: n }];
            }
            if (/^UPDATE ops_anomaly_review SET processing_state = 'not_required'/.test(s)) {
                let n = 0;
                reviews.forEach(r => {
                    if (r.result_id === params[0] && r.anomaly_id === params[1]
                        && r.processing_state === 'done') { r.processing_state = 'not_required'; n++; }
                });
                log.push({ kind: 'release_processed', n });
                return [{ affectedRows: n }];
            }
            if (/^UPDATE ops_anomaly_review SET status = 'superseded' .* status IN \('pending', 'approved', 'rejected'\)/.test(s)) {
                let n = 0;
                reviews.forEach(r => {
                    if (r.result_id === params[0] && r.anomaly_id === params[1]
                        && ['pending', 'approved', 'rejected'].includes(r.status)) {
                        r.status = 'superseded'; n++;
                    }
                });
                log.push({ kind: 'supersede', n });
                return [{ affectedRows: n }];
            }
            // ensureReviewRow 三连
            if (/^SELECT id FROM ops_anomaly_review WHERE result_id = \? AND anomaly_id = \? AND status = 'pending'/.test(s)) {
                return [reviews.filter(r => r.result_id === params[0]
                    && r.anomaly_id === params[1] && r.status === 'pending').slice(0, 1)];
            }
            if (/^SELECT id FROM ops_anomaly_review WHERE result_id = \? AND anomaly_id = \? AND processing_state = 'done'/.test(s)) {
                return [reviews.filter(r => r.result_id === params[0]
                    && r.anomaly_id === params[1] && r.processing_state === 'done').slice(0, 1)];
            }
            if (/^INSERT INTO ops_anomaly_review/.test(s)) {
                const row = { id: nextId++, result_id: params[0], anomaly_id: params[1],
                    disposition: params[2], status: 'pending', processing_state: null };
                reviews.push(row);
                log.push({ kind: 'insert_review', id: row.id });
                return [{ insertId: row.id, affectedRows: 1 }];
            }
            // refreshStage
            if (/^SELECT id FROM ops_anomaly_item WHERE anomaly_id = \?/.test(s)) {
                return [items.filter(i => i.anomaly_id === params[0]).map(i => ({ id: i.id }))];
            }
            if (/^SELECT id, diagnose_state, process_state FROM ops_anomaly_item WHERE id = \?/.test(s)) {
                return [items.filter(i => i.id === params[0])
                    .map(i => ({ id: i.id, diagnose_state: i.diagnose_state, process_state: i.process_state }))];
            }
            if (/^SELECT id, action, state, dispatchable FROM ops_anomaly_action WHERE item_id = \? ORDER BY created_at, id/.test(s)) {
                return [actions.filter(a => a.item_id === params[0])];
            }
            if (/^UPDATE ops_anomaly_item SET stage = \? WHERE id = \?/.test(s)) {
                const it = items.find(i => i.id === params[1]);
                if (it) it.stage = params[0];
                return [{ affectedRows: it ? 1 : 0 }];
            }
            // syncLifecycle 内部查询（真实 SQL 见 review_batch.js:773-800）。
            // 这些必须精确匹配：syncLifecycle 自己 catch 住所有异常静默返回 null，
            // 少写一条 mock 测试照样"通过"，实际库里什么都没同步——正是那段
            // 代码注释警告的静默降级。
            if (/^SELECT id, result_id, lifecycle_state, done_reason, issue_url, experience_id, disposition, verdict, is_current FROM testclaw_anomalies WHERE id = \?/.test(s)) {
                const hit = anomalies.filter(a => a.id === params[0]).map(a => Object.assign({}, a));
                log.push({ kind: 'sync_read_anomaly', n: hit.length });
                return [hit];
            }
            if (/^SELECT id, status, processing_state, diverged, batch_id FROM ops_anomaly_review WHERE anomaly_id = \?/.test(s)) {
                log.push({ kind: 'sync_read_reviews' });
                return [reviews.filter(r => r.anomaly_id === params[0])];
            }
            if (/^SELECT id, status, processing_state, diverged, batch_id FROM ops_anomaly_correction WHERE anomaly_id = \?/.test(s)) {
                log.push({ kind: 'sync_read_corrections' });
                return [[]];
            }
            if (/^SELECT id, status, total, done_count, failed_count FROM ops_review_batch WHERE id IN \(\?\)/.test(s)) {
                return [[]];
            }
            if (/^UPDATE testclaw_anomalies SET lifecycle_state = \? WHERE id = \?/.test(s)) {
                const a = anomalies.find(x => x.id === params[1]);
                if (a) a.lifecycle_state = params[0];
                log.push({ kind: 'sync_state', state: params[0] });
                return [{ affectedRows: a ? 1 : 0 }];
            }
            throw new Error(`未预期的 SQL: ${s.slice(0, 100)}`);
        },
    };
}

function closedAnomaly(over = {}) {
    return Object.assign({
        id: 7, result_id: 'r-1', verdict: 'pending', disposition: 'non_product_issue',
        disposition_confidence: '0.8', disposition_evidence: '[]', diagnosis_note: null,
        issue_url: null, experience_id: null,
        lifecycle_state: 'done', done_reason: 'invalid', done_at: new Date(),
    }, over);
}

describe('reopenAnomaly · 已闭环退回待审核', () => {
    test('四处都动了：清闭环 / 作废旧动作 / 放开旧行 / 建新待审', async () => {
        const pool = makePool({
            anomalies: [closedAnomaly()],
            reviews: [{ id: 1, result_id: 'r-1', anomaly_id: 7, status: 'approved', processing_state: 'done' }],
            actions: [{ id: 10, item_id: 3, anomaly_id: 7, action: 'close_ignore', state: 'ignored' }],
            items: [{ id: 3, anomaly_id: 7, diagnose_state: 'inconclusive', process_state: 'pending' }],
        });
        const r = await review.reopenAnomaly(pool, 7, 'user-1');
        expect(r.ok).toBe(true);
        expect(r.reopenedFrom).toBe('invalid');
        expect(r.review).toBeTruthy();

        expect(pool.anomalies[0].lifecycle_state).toBe('reviewing');
        expect(pool.actions[0].state).toBe('cancelled');
        expect(pool.reviews.find(x => x.id === 1).status).toBe('superseded');
        expect(pool.reviews.find(x => x.id === 1).processing_state).toBe('not_required');
        expect(pool.reviews.filter(x => x.status === 'pending').length).toBe(1);

        // syncLifecycle 必须真的跑通。它内部 catch 异常后静默返回 null，
        // 所以只看"接口没报错"证明不了对外状态同步过——得看到它读到了数据。
        expect(pool.log.some(x => x.kind === 'sync_read_anomaly' && x.n === 1)).toBe(true);
        expect(pool.log.some(x => x.kind === 'sync_read_corrections')).toBe(true);
    });

    test('动作全部作废后，阶段不再是 closed', async () => {
        const pool = makePool({
            anomalies: [closedAnomaly()],
            reviews: [{ id: 1, result_id: 'r-1', anomaly_id: 7, status: 'approved', processing_state: 'done' }],
            actions: [{ id: 10, item_id: 3, anomaly_id: 7, action: 'submit_issue', state: 'issue_valid' }],
            items: [{ id: 3, anomaly_id: 7, diagnose_state: 'conclusive', process_state: 'pending' }],
        });
        const r = await review.reopenAnomaly(pool, 7);
        expect(r.stage).not.toBe('closed');
        // 旧动作全作废 → 零 live 动作 → 回到待审核
        expect(r.stage).toBe('review_pending_diagnosed');
    });

    test('已提交的 issue_url 保留 —— 重新打开不等于否认提过 issue', async () => {
        const pool = makePool({
            anomalies: [closedAnomaly({ done_reason: 'issue_filed', issue_url: 'http://git/42' })],
            reviews: [], actions: [], items: [],
        });
        await review.reopenAnomaly(pool, 7);
        expect(pool.anomalies[0].issue_url).toBe('http://git/42');
    });

    test('无需处理组不硬塞审核行（它们本来就不该进待审队列）', async () => {
        const pool = makePool({
            anomalies: [closedAnomaly({ verdict: 'known_bug' })],
            reviews: [], actions: [], items: [{ id: 3, anomaly_id: 7, diagnose_state: 'conclusive', process_state: 'none_needed' }],
        });
        const r = await review.reopenAnomaly(pool, 7);
        expect(r.ok).toBe(true);
        expect(r.review).toBeNull();
        expect(pool.reviews.length).toBe(0);
        // 落回 no_review，人从那儿重新诊断
        expect(r.stage).toBe('no_review');
    });

    test('没闭环的拒绝重开（lifecycle 与 stage 都不是闭环）', async () => {
        const pool = makePool({
            anomalies: [Object.assign(closedAnomaly(), { lifecycle_state: 'reviewing', done_reason: null })],
            items: [{ id: 3, anomaly_id: 7, stage: 'review_pending_diagnosed' }],
        });
        const r = await review.reopenAnomaly(pool, 7);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NOT_CLOSED');
        expect(r.httpStatus).toBe(409);
        expect(pool.log.length).toBe(0);
    });

    test('不存在的异常 404', async () => {
        const pool = makePool({});
        const r = await review.reopenAnomaly(pool, 999);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NOT_FOUND');
        expect(r.httpStatus).toBe(404);
    });

    test('旧行全是 done，避免已处理拦截 —— 换成 not_required 后才建得出新行', async () => {
        const pool = makePool({
            anomalies: [closedAnomaly({ verdict: 'suspected_bug', disposition: 'product_issue' })],
            reviews: [{ id: 1, result_id: 'r-1', anomaly_id: 7, status: 'approved', processing_state: 'done' }],
            items: [{ id: 3, anomaly_id: 7, diagnose_state: 'conclusive', process_state: 'pending' }],
        });
        const r = await review.reopenAnomaly(pool, 7);
        expect(r.review).toBeTruthy();
        // 证明顺序对：先放开 done，ensureReviewRow 才没被 already_processed 拦下
        const kinds = pool.log.map(x => x.kind);
        expect(kinds.indexOf('release_processed')).toBeLessThan(kinds.indexOf('insert_review'));
    });
});
