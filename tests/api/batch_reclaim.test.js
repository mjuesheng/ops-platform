'use strict';

/**
 * 卡死状态的出口：批次超时回收、取消、释放重试。
 *
 * 这三个能力此前一个都没有，后果是"卡住了没人知道"：
 *  - 执行机从不回执 → `env_status` 永远 `ai_processing`（`recomputeBatch`
 *    只在批完成时清它），页面既没结束也没报错；
 *  - 行挂着 `batch_id` 就进不了新批（建批 SQL 要求 `batch_id IS NULL`），
 *    批一旦终结，那些失败的行就再也发不出去；
 *  - `cancelled` 状态前端有文案、没有写入方——批次一下发就停不下来。
 *
 * 核心纪律：**只改状态 + 写原因，绝不自动重发。**
 * 重发会再造一份 issue/经验草稿，那是不可逆动作，必须人来点。
 */

const batch = require('../../Service/dfx_platform/review_batch');

function makePool(seed = {}) {
    const st = {
        batches: seed.batches || [],
        reviews: seed.reviews || [],
        corrections: seed.corrections || [],
        results: seed.results || [],
        actions: seed.actions || [],
        lifecycleWrites: [],
        queries: [],
        now: seed.now || new Date(),
    };

    const isStale = (dispatchedAt, minutes) => {
        if (!dispatchedAt) return false;
        return (st.now - new Date(dispatchedAt)) > minutes * 60000;
    };

    const pool = {
        get batches() { return st.batches; },
        get reviews() { return st.reviews; },
        get corrections() { return st.corrections; },
        get results() { return st.results; },
        get actions() { return st.actions; },
        get lifecycleWrites() { return st.lifecycleWrites; },
        get queries() { return st.queries; },
        async query(sql, params = []) {
            const s = sql.replace(/\s+/g, ' ').trim();
            st.queries.push(s.slice(0, 70));

            // ---- reclaimStale ----
            if (/^SELECT id, result_id, dispatched_at, model, batch_no, created_by, codex_thread_id, idle_since, nudged_at FROM ops_review_batch WHERE status = 'processing'/.test(s)) {
                const minutes = Number(params[0]);
                return [st.batches
                    .filter(b => b.status === 'processing' && isStale(b.dispatched_at, minutes))
                    .map(b => ({
                        id: b.id, result_id: b.result_id,
                        dispatched_at: b.dispatched_at, model: b.model || null,
                        batch_no: b.batch_no || b.id, created_by: b.created_by || null,
                        codex_thread_id: b.codex_thread_id || null,
                        idle_since: b.idle_since || null, nudged_at: b.nudged_at || null,
                    }))];
            }
            // 心跳：busy 时清空计时 / 首次发现空闲 / 催办后记时间
            if (/^UPDATE ops_review_batch SET idle_since = NULL, nudged_at = NULL WHERE id = \?$/.test(s)) {
                const b = st.batches.find(x => x.id === params[0]);
                if (b) { b.idle_since = null; b.nudged_at = null; }
                return [{ affectedRows: b ? 1 : 0 }];
            }
            if (/^UPDATE ops_review_batch SET idle_since = NOW\(\), nudged_at = NULL WHERE id = \?$/.test(s)) {
                const b = st.batches.find(x => x.id === params[0]);
                if (b) { b.idle_since = new Date(st.now); b.nudged_at = null; }
                return [{ affectedRows: b ? 1 : 0 }];
            }
            if (/^UPDATE ops_review_batch SET nudged_at = NOW\(\) WHERE id = \?$/.test(s)) {
                const b = st.batches.find(x => x.id === params[0]);
                if (b) { b.nudged_at = new Date(st.now); }
                return [{ affectedRows: b ? 1 : 0 }];
            }
            if (/^SELECT \(SELECT COUNT\(\*\) FROM ops_anomaly_review WHERE batch_id = \?/.test(s)) {
                // v2 批的未回执看动作行，参数依次是 batch×3 + 两个动作状态
                const actStates = params.slice(3);
                const n = st.reviews.filter(r => r.batch_id === params[0]
                    && ['pending', 'processing'].includes(r.processing_state)).length
                    + st.corrections.filter(c => c.batch_id === params[1]
                        && ['pending', 'processing'].includes(c.processing_state)).length
                    + (st.actions || []).filter(a => a.batch_id === params[2]
                        && actStates.includes(a.state)).length;
                return [[{ n }]];
            }
            if (/^SELECT DISTINCT item_id FROM ops_anomaly_action WHERE batch_id = \?$/.test(s)) {
                const ids = [...new Set((st.actions || [])
                    .filter(a => a.batch_id === params[0]).map(a => a.item_id))];
                return [ids.map(item_id => ({ item_id }))];
            }
            // refreshStage：先读 item 的判定维度，再按序号读动作
            if (/^SELECT id, diagnose_state, process_state FROM ops_anomaly_item WHERE id = \?$/.test(s)) {
                const it = (st.items || []).find(i => i.id === params[0]);
                return [it ? [it] : []];
            }
            if (/^SELECT id, action, state, dispatchable FROM ops_anomaly_action WHERE item_id = \? ORDER BY created_at, id$/.test(s)) {
                return [(st.actions || []).filter(a => a.item_id === params[0])];
            }
            if (/^UPDATE ops_anomaly_item SET stage = \? WHERE id = \?$/.test(s)) {
                const it = (st.items || []).find(i => i.id === params[1]);
                if (it) it.stage = params[0];
                return [{ affectedRows: it ? 1 : 0 }];
            }
            if (/^UPDATE ops_anomaly_review SET processing_state = 'failed', process_error = COALESCE/.test(s)) {
                let n = 0;
                for (const r of st.reviews) {
                    if (r.batch_id === params[1] && ['pending', 'processing'].includes(r.processing_state)) {
                        r.processing_state = 'failed';
                        r.process_error = r.process_error || params[0];
                        n++;
                    }
                }
                return [{ affectedRows: n }];
            }
            if (/^UPDATE ops_anomaly_correction SET processing_state = 'failed', process_error = COALESCE/.test(s)) {
                let n = 0;
                for (const c of st.corrections) {
                    if (c.batch_id === params[1] && ['pending', 'processing'].includes(c.processing_state)) {
                        c.processing_state = 'failed';
                        c.process_error = c.process_error || params[0];
                        n++;
                    }
                }
                return [{ affectedRows: n }];
            }

            // 超时回收：未回执的动作先落 failed（batch_id 暂留，供重算归集）
            if (/^UPDATE ops_anomaly_action SET state = \? WHERE batch_id = \? AND state IN \(\?, \?\)$/.test(s)) {
                const acts = (st.actions || []).filter(x => x.batch_id === params[1]
                    && [params[2], params[3]].includes(x.state));
                acts.forEach(x => { x.state = params[0]; });
                return [{ affectedRows: acts.length }];
            }
            // 重算之后再解绑
            if (/^UPDATE ops_anomaly_action SET batch_id = NULL WHERE batch_id = \? AND state = \?$/.test(s)) {
                const acts = (st.actions || []).filter(x => x.batch_id === params[0] && x.state === params[1]);
                acts.forEach(x => { x.batch_id = null; });
                return [{ affectedRows: acts.length }];
            }

            // ---- recomputeV2Batch（v2 批的进度分母在动作行）----
            if (/^SELECT state, COUNT\(\*\) n FROM ops_anomaly_action WHERE batch_id = \? GROUP BY state$/.test(s)) {
                const g = {};
                for (const a of (st.actions || []).filter(x => x.batch_id === params[0])) {
                    g[a.state] = (g[a.state] || 0) + 1;
                }
                return [Object.entries(g).map(([state, n]) => ({ state, n }))];
            }
            if (/^SELECT id FROM ops_review_batch WHERE result_id = \? AND status = 'processing' AND id <> \? LIMIT 1$/.test(s)) {
                return [st.batches.filter(b => b.result_id === params[0]
                    && b.status === 'processing' && b.id !== params[1]).map(b => ({ id: b.id }))];
            }

            // ---- recomputeBatch ----
            if (/^SELECT processing_state, diverged, COUNT\(\*\) n FROM ops_anomaly_review WHERE batch_id = \? GROUP BY/.test(s)) {
                const g = {};
                for (const r of st.reviews.filter(x => x.batch_id === params[0])) {
                    const k = `${r.processing_state}|${r.diverged ? 1 : 0}`;
                    g[k] = (g[k] || 0) + 1;
                }
                return [Object.entries(g).map(([k, n]) => {
                    const [ps, dv] = k.split('|');
                    return { processing_state: ps, diverged: Number(dv), n };
                })];
            }
            if (/^SELECT processing_state, diverged, COUNT\(\*\) n FROM ops_anomaly_correction WHERE batch_id = \? GROUP BY/.test(s)) {
                const g = {};
                for (const c of st.corrections.filter(x => x.batch_id === params[0])) {
                    const k = `${c.processing_state}|${c.diverged ? 1 : 0}`;
                    g[k] = (g[k] || 0) + 1;
                }
                return [Object.entries(g).map(([k, n]) => {
                    const [ps, dv] = k.split('|');
                    return { processing_state: ps, diverged: Number(dv), n };
                })];
            }
            if (/^UPDATE ops_review_batch SET status = \?, done_count = \?, failed_count = \?, total = \?/.test(s)) {
                const b = st.batches.find(x => x.id === params[params.length - 1]);
                if (b) {
                    b.status = params[0];
                    b.done_count = params[1];
                    b.failed_count = params[2];
                    b.total = params[3];
                }
                return [{ affectedRows: b ? 1 : 0 }];
            }
            if (/^SELECT result_id FROM ops_review_batch WHERE id = \?/.test(s)) {
                return [st.batches.filter(b => b.id === params[0]).map(b => ({ result_id: b.result_id }))];
            }
            if (/^UPDATE testclaw_results_new SET env_status = 'completed' WHERE result_id = \?/.test(s)) {
                const r = st.results.find(x => x.result_id === params[0]);
                if (r) r.env_status = 'completed';
                return [{ affectedRows: r ? 1 : 0 }];
            }
            if (/^SELECT anomaly_id FROM ops_anomaly_review WHERE batch_id = \? UNION SELECT anomaly_id FROM ops_anomaly_correction WHERE batch_id = \?/.test(s)) {
                const ids = new Set([
                    ...st.reviews.filter(r => r.batch_id === params[0]).map(r => r.anomaly_id),
                    ...st.corrections.filter(c => c.batch_id === params[1]).map(c => c.anomaly_id),
                ]);
                return [[...ids].map(id => ({ anomaly_id: id }))];
            }

            // ---- lifecycle.sync 读 ----
            if (/^SELECT id, result_id, lifecycle_state, done_reason, issue_url, experience_id, disposition, verdict, is_current FROM testclaw_anomalies WHERE id = \?/.test(s)) {
                return [st.anomalies ? st.anomalies.filter(a => a.id === params[0]) : []];
            }
            if (/^UPDATE testclaw_anomalies SET lifecycle_state = \? WHERE id = \?/.test(s)) {
                st.lifecycleWrites.push({ state: params[0], id: params[1] });
                return [{ affectedRows: 1 }];
            }

            // ---- cancelBatch ----
            if (/^SELECT id, status, result_id FROM ops_review_batch WHERE id = \?/.test(s)) {
                return [st.batches.filter(b => b.id === params[0])
                    .map(b => ({ id: b.id, status: b.status, result_id: b.result_id }))];
            }
            if (/^UPDATE ops_anomaly_review SET batch_id = NULL, processing_state = 'pending', processed_at = NULL/.test(s)) {
                let n = 0;
                for (const r of st.reviews) {
                    if (r.batch_id === params[0] && ['pending', 'processing', 'failed'].includes(r.processing_state)) {
                        r.batch_id = null; r.processing_state = 'pending'; n++;
                    }
                }
                return [{ affectedRows: n }];
            }
            if (/^UPDATE ops_anomaly_correction SET batch_id = NULL, processing_state = 'pending'/.test(s)) {
                let n = 0;
                for (const c of st.corrections) {
                    if (c.batch_id === params[0] && ['pending', 'processing', 'failed'].includes(c.processing_state)) {
                        c.batch_id = null; c.processing_state = 'pending'; n++;
                    }
                }
                return [{ affectedRows: n }];
            }
            if (/^UPDATE ops_review_batch SET status = 'cancelled'/.test(s)) {
                const b = st.batches.find(x => x.id === params[1]);
                if (b) { b.status = 'cancelled'; b.delivery_error = params[0]; }
                return [{ affectedRows: b ? 1 : 0 }];
            }
            // 老批建时顺带绑了同异常的动作行，取消时要一并解绑（见 cancelBatch）
            if (/^UPDATE ops_anomaly_action SET batch_id = NULL WHERE batch_id = \? AND state = \?/.test(s)) {
                return [{ affectedRows: 0 }];
            }

            // ---- releaseForRetry ----
            if (/^SELECT id, status FROM ops_review_batch WHERE id = \?/.test(s)) {
                return [st.batches.filter(b => b.id === params[0]).map(b => ({ id: b.id, status: b.status }))];
            }

            throw new Error(`未预期的 SQL: ${s.slice(0, 100)}`);
        },
    };
    return pool;
}

const MINUTES_AGO = (mins) => new Date(Date.now() - mins * 60000).toISOString();

describe('reclaimStale · 批次超时回收', () => {
    function seed(over) {
        return makePool(Object.assign({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing', dispatched_at: MINUTES_AGO(45) }],
            reviews: [{ id: 1, anomaly_id: 201, batch_id: 10, processing_state: 'pending' }],
            results: [{ result_id: 'res-1', env_status: 'ai_processing' }],
        }, over || {}));
    }

    test('超时且还有未回执 → 批 partial_failed、行 failed、结果回 completed', async () => {
        const pool = seed();
        const r = await batch.reclaimStale(pool, { minutes: 30 });
        expect(r.reclaimed.length).toBe(1);
        expect(r.reclaimed[0].batchId).toBe(10);
        expect(pool.batches[0].status).toBe('partial_failed');
        expect(pool.reviews[0].processing_state).toBe('failed');
        expect(pool.reviews[0].process_error).toContain('超时');
        // 这一条最要命：批已经糊了，结果还挂 ai_processing 的话页面自相矛盾
        expect(pool.results[0].env_status).toBe('completed');
    });

    test('没超时 → 不动', async () => {
        const pool = seed({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing', dispatched_at: MINUTES_AGO(5) }],
        });
        const r = await batch.reclaimStale(pool, { minutes: 30 });
        expect(r.reclaimed.length).toBe(0);
        expect(pool.batches[0].status).toBe('processing');
        expect(pool.reviews[0].processing_state).toBe('pending');
    });

    test('超时但条目全都回执了 → 不动（那是 recompute 没跑，不是执行机失联）', async () => {
        const pool = seed({
            reviews: [{ id: 1, anomaly_id: 201, batch_id: 10, processing_state: 'done' }],
        });
        const r = await batch.reclaimStale(pool, { minutes: 30 });
        expect(r.reclaimed.length).toBe(0);
        expect(pool.batches[0].status).toBe('processing');
    });

    test('不在 processing 的批（completed/cancelled）不碰', async () => {
        const pool = seed({
            batches: [{ id: 10, result_id: 'res-1', status: 'completed', dispatched_at: MINUTES_AGO(300) }],
        });
        expect((await batch.reclaimStale(pool, { minutes: 30 })).reclaimed.length).toBe(0);
    });

    test('minutes=0 或非法 → 直接返回，不查库', async () => {
        const pool = seed();
        expect((await batch.reclaimStale(pool, { minutes: 0 })).reclaimed.length).toBe(0);
        expect((await batch.reclaimStale(pool, { minutes: -1 })).reclaimed.length).toBe(0);
        expect(pool.queries.length).toBe(0);
    });

    test('纠正行的未回执也一起回收', async () => {
        const pool = seed({
            reviews: [],
            corrections: [{ id: 5, anomaly_id: 202, batch_id: 10, processing_state: 'processing' }],
        });
        const r = await batch.reclaimStale(pool, { minutes: 30 });
        expect(r.reclaimed.length).toBe(1);
        expect(pool.corrections[0].processing_state).toBe('failed');
        expect(pool.batches[0].status).toBe('partial_failed');
    });

    test('select 出错不抛，记进 errors', async () => {
        const pool = makePool({});
        pool.query = async () => { throw new Error('db down'); };
        const r = await batch.reclaimStale(pool, { minutes: 30 });
        expect(r.errors.length).toBe(1);
        expect(r.reclaimed.length).toBe(0);
    });

    // v2 批不写审核行，进度全在动作行上。原先的未回执计数只数
    // ops_anomaly_review / ops_anomaly_correction，对 v2 恒为 0，
    // 于是这些批一到点就被当成"已收齐"跳过——动作永远 running、
    // env_status 永远 ai_processing，页面一直显示执行机在跑。
    test('v2 批：动作还 running 时也要按超时回收', async () => {
        const pool = makePool({
            batches: [{ id: 28, model: 'v2', result_id: 'res-1', status: 'processing', dispatched_at: MINUTES_AGO(45) }],
            reviews: [],
            actions: [
                { id: 87, item_id: 213, batch_id: 28, state: 'running', action: 'diagnose',
                  dispatchable: 1, created_at: '2026-11-05T12:32:00Z' },
            ],
            items: [{ id: 213, diagnose_state: 'none', process_state: 'pending', stage: 'ai_processing' }],
            results: [{ result_id: 'res-1', env_status: 'ai_processing' }],
        });
        const r = await batch.reclaimStale(pool, { minutes: 30 });
        expect(r.reclaimed.length).toBe(1);
        expect(r.reclaimed[0].batchId).toBe(28);
        // 动作落 failed（不是 queued：退回队列会被算成"还没跑"，批就成了 completed），
        // 同时解绑，下一批能重新带走
        expect(pool.actions[0].state).toBe('failed');
        expect(pool.actions[0].batch_id).toBeNull();
        // 结果不能还挂在 ai_processing
        expect(pool.results[0].env_status).toBe('completed');
        expect(pool.batches[0].status).toBe('partial_failed');
    });

    test('v2 批：动作全都落终态 → 不动', async () => {
        const pool = makePool({
            batches: [{ id: 28, model: 'v2', result_id: 'res-1', status: 'processing', dispatched_at: MINUTES_AGO(45) }],
            reviews: [],
            actions: [
                { id: 87, item_id: 213, batch_id: 28, state: 'done', action: 'diagnose',
                  dispatchable: 1, created_at: '2026-11-05T12:32:00Z' },
            ],
            results: [{ result_id: 'res-1', env_status: 'ai_processing' }],
        });
        const r = await batch.reclaimStale(pool, { minutes: 30 });
        expect(r.reclaimed.length).toBe(0);
        expect(pool.batches[0].status).toBe('processing');
    });
});

describe('reclaimStale · 会话心跳', () => {
    function seed(over) {
        return makePool(Object.assign({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing',
                dispatched_at: MINUTES_AGO(45), codex_thread_id: 'th-1', created_by: '1001' }],
            reviews: [{ id: 1, anomaly_id: 201, batch_id: 10, processing_state: 'pending' }],
            results: [{ result_id: 'res-1', env_status: 'ai_processing' }],
        }, over || {}));
    }
    const busy = { ok: true, busy: true, state: 'active', threadId: 'th-1' };
    const idle = { ok: true, busy: false, state: 'idle', threadId: 'th-1' };

    test('会话 busy → 一直等，不回收也不催', async () => {
        const pool = seed();
        const nudge = jest.fn();
        const r = await batch.reclaimStale(pool, {
            minutes: 30, probeSession: async () => busy, nudgeSession: nudge,
        });
        expect(r.reclaimed.length).toBe(0);
        expect(pool.batches[0].status).toBe('processing');
        expect(pool.reviews[0].processing_state).toBe('pending');
        expect(nudge).not.toHaveBeenCalled();
    });

    test('busy 时清掉旧空闲计时，重新从空闲开始算', async () => {
        const pool = seed({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing',
                dispatched_at: MINUTES_AGO(45), codex_thread_id: 'th-1',
                idle_since: MINUTES_AGO(20), nudged_at: MINUTES_AGO(15) }],
        });
        await batch.reclaimStale(pool, { minutes: 30, probeSession: async () => busy });
        expect(pool.batches[0].idle_since).toBeNull();
        expect(pool.batches[0].nudged_at).toBeNull();
    });

    test('首次发现空闲 → 记 idle_since，不催也不回收', async () => {
        const pool = seed();
        const nudge = jest.fn();
        await batch.reclaimStale(pool, {
            minutes: 30, probeSession: async () => idle, nudgeSession: nudge,
        });
        expect(pool.batches[0].status).toBe('processing');
        expect(pool.batches[0].idle_since).toBeTruthy();
        expect(nudge).not.toHaveBeenCalled();
    });

    test('空闲 3 分钟（<5）→ 先等，不催', async () => {
        const pool = seed({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing',
                dispatched_at: MINUTES_AGO(45), codex_thread_id: 'th-1',
                idle_since: MINUTES_AGO(3) }],
        });
        const nudge = jest.fn();
        await batch.reclaimStale(pool, {
            minutes: 30, probeSession: async () => idle, nudgeSession: nudge,
        });
        expect(nudge).not.toHaveBeenCalled();
        expect(pool.batches[0].status).toBe('processing');
    });

    test('空闲满 5 分钟仍无回执 → 催一次并记 nudged_at，不回收', async () => {
        const pool = seed({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing',
                dispatched_at: MINUTES_AGO(45), codex_thread_id: 'th-1',
                idle_since: MINUTES_AGO(6) }],
        });
        const nudge = jest.fn().mockResolvedValue({ ok: true });
        const r = await batch.reclaimStale(pool, {
            minutes: 30, probeSession: async () => idle, nudgeSession: nudge,
        });
        expect(r.reclaimed.length).toBe(0);
        expect(nudge).toHaveBeenCalledTimes(1);
        expect(nudge.mock.calls[0][1].id).toBe(10);
        expect(pool.batches[0].nudged_at).toBeTruthy();
        expect(pool.batches[0].status).toBe('processing');
    });

    test('空闲满 10 分钟（已催过）→ 才按超时回收', async () => {
        const pool = seed({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing',
                dispatched_at: MINUTES_AGO(60), codex_thread_id: 'th-1',
                idle_since: MINUTES_AGO(15), nudged_at: MINUTES_AGO(12) }],
        });
        const nudge = jest.fn();
        const r = await batch.reclaimStale(pool, {
            minutes: 30, probeSession: async () => idle, nudgeSession: nudge,
        });
        expect(r.reclaimed.length).toBe(1);
        expect(pool.batches[0].status).toBe('partial_failed');
        expect(pool.reviews[0].processing_state).toBe('failed');
        expect(pool.reviews[0].process_error).toContain('会话空闲');
        expect(nudge).not.toHaveBeenCalled();
    });

    test('探不到状态但还没到 30 分钟兜底线 → 先等，不误杀', async () => {
        const pool = seed({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing',
                dispatched_at: MINUTES_AGO(10), codex_thread_id: 'th-1' }],
        });
        const r = await batch.reclaimStale(pool, {
            minutes: 30, probeSession: async () => ({ ok: false, reason: 'NO_TOKEN' }),
        });
        expect(r.reclaimed.length).toBe(0);
        expect(pool.batches[0].status).toBe('processing');
    });

    test('探不到会话状态 → 退回原 30 分钟兜底回收', async () => {
        const pool = seed();
        const r = await batch.reclaimStale(pool, {
            minutes: 30, probeSession: async () => ({ ok: false, reason: 'NO_TOKEN' }),
        });
        expect(r.reclaimed.length).toBe(1);
        expect(pool.batches[0].status).toBe('partial_failed');
    });
});

describe('cancelBatch · 取消批次', () => {
    test('processing 可取消：未回执条目退回待处理，结果回 completed', async () => {
        const pool = makePool({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing', dispatched_at: MINUTES_AGO(5) }],
            reviews: [
                { id: 1, anomaly_id: 201, batch_id: 10, processing_state: 'pending' },
                { id: 2, anomaly_id: 202, batch_id: 10, processing_state: 'done',
                  result_summary: '已经跑完的', next_action: '["recheck"]' },
            ],
            results: [{ result_id: 'res-1', env_status: 'ai_processing' }],
        });
        const r = await batch.cancelBatch(pool, 10, {});
        expect(r.ok).toBe(true);
        expect(pool.batches[0].status).toBe('cancelled');
        expect(pool.reviews[0].batch_id).toBeNull();
        expect(pool.reviews[0].processing_state).toBe('pending');
        // 已经跑完的那条原样保留：取消不该抹掉已有结论
        expect(pool.reviews[1].processing_state).toBe('done');
        expect(pool.reviews[1].result_summary).toBe('已经跑完的');
        expect(pool.reviews[1].batch_id).toBe(10);
        expect(pool.results[0].env_status).toBe('completed');
    });

    test('已终结的批不能再取消', async () => {
        const pool = makePool({
            batches: [{ id: 10, result_id: 'res-1', status: 'completed' }],
            reviews: [],
        });
        const r = await batch.cancelBatch(pool, 10, {});
        expect(r.code).toBe('ALREADY_TERMINAL');
        expect(pool.batches[0].status).toBe('completed');
    });

    test('不存在的批 → 404', async () => {
        const pool = makePool({});
        expect((await batch.cancelBatch(pool, 999, {})).httpStatus).toBe(404);
    });

    test('取消原因写进 delivery_error（批次表没有独立备注列）', async () => {
        const pool = makePool({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing' }],
            reviews: [],
        });
        await batch.cancelBatch(pool, 10, { reason: '执行机长时间无响应' });
        expect(pool.batches[0].delivery_error).toContain('长时间无响应');
    });
});

describe('releaseForRetry · 释放重试', () => {
    test('终态批的行解绑、退回 pending，裁决结论保留', async () => {
        const pool = makePool({
            batches: [{ id: 10, result_id: 'res-1', status: 'partial_failed' }],
            reviews: [{ id: 1, anomaly_id: 201, batch_id: 10, processing_state: 'failed',
                status: 'rejected', next_action: '["recollect_log"]' }],
            corrections: [{ id: 5, anomaly_id: 202, batch_id: 10, processing_state: 'failed' }],
        });
        const r = await batch.releaseForRetry(pool, 10);
        expect(r.ok).toBe(true);
        expect(r.reviews).toBe(1);
        expect(r.corrections).toBe(1);
        expect(pool.reviews[0].batch_id).toBeNull();
        expect(pool.reviews[0].processing_state).toBe('pending');
        // 人是想"再跑一次"，不是"重新审一遍"
        expect(pool.reviews[0].status).toBe('rejected');
        expect(pool.reviews[0].next_action).toBe('["recollect_log"]');
    });

    test('还在跑的批不能释放（会出现行在新批、旧批还在等回执）', async () => {
        const pool = makePool({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing' }],
            reviews: [{ id: 1, anomaly_id: 201, batch_id: 10, processing_state: 'pending' }],
        });
        const r = await batch.releaseForRetry(pool, 10);
        expect(r.code).toBe('BATCH_RUNNING');
        expect(pool.reviews[0].batch_id).toBe(10);
    });

    test('不存在的批 → 404', async () => {
        const pool = makePool({});
        expect((await batch.releaseForRetry(pool, 999)).httpStatus).toBe(404);
    });
});

describe('recomputeBatch · not_required 不计入分母', () => {
    test('批内全是 not_required 也算收尾（不会永远等）', async () => {
        const pool = makePool({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing', total: 2, done_count: 0 }],
            reviews: [],
            corrections: [
                { id: 1, anomaly_id: 201, batch_id: 10, processing_state: 'not_required' },
                { id: 2, anomaly_id: 202, batch_id: 10, processing_state: 'not_required' },
            ],
            results: [{ result_id: 'res-1', env_status: 'ai_processing' }],
        });
        const s = await batch.recomputeBatch(pool, 10);
        expect(s.total).toBe(0);
        expect(s.pendingLeft).toBe(0);
        expect(pool.batches[0].status).toBe('completed');
    });

    test('not_required 混在正常条目里不占分母', async () => {
        const pool = makePool({
            batches: [{ id: 10, result_id: 'res-1', status: 'processing' }],
            reviews: [
                { id: 1, anomaly_id: 201, batch_id: 10, processing_state: 'done' },
                { id: 2, anomaly_id: 202, batch_id: 10, processing_state: 'not_required' },
            ],
            corrections: [],
            results: [{ result_id: 'res-1', env_status: 'ai_processing' }],
        });
        const s = await batch.recomputeBatch(pool, 10);
        expect(s.total).toBe(1);
        expect(s.done).toBe(1);
        expect(s.pendingLeft).toBe(0);
        expect(pool.batches[0].status).toBe('completed');
    });
});

/**
 * 超时回收也要收拾动作行：批作废了，还挂着它的动作行既不在「待下发」
 * 也不会再被任何回执 settle，人就彻底看不见它了（真实案例
 * batch 21 超时后 action 67 永远 queued 且 batch_id 悬空）。
 */
describe('reclaimStale · 动作行随批回退', () => {
    // 落 failed 而不是退回 queued：queued 在 v2 里等于"还在队里等着执行"，
    // recomputeV2Batch 会据此判"没跑完"→ 批永远收不了尾；反过来若判成
    // "没在跑"，一次没收齐的批又会被说成 completed。failed 才是事实：
    // 这一轮跑了、没交回结果。解绑 batch_id 让它还能被人重新选进下一批。
    test('批内 queued/running 的动作行落 failed 并解绑', async () => {
        const pool = makePool({
            batches: [{ id: 10, model: 'v2', result_id: 'res-1', status: 'processing', dispatched_at: MINUTES_AGO(45) }],
            reviews: [],
            results: [{ result_id: 'res-1', env_status: 'ai_processing' }],
            actions: [
                { id: 901, item_id: 201, batch_id: 10, state: 'running' },
                { id: 902, item_id: 201, batch_id: 10, state: 'queued' },
                { id: 903, item_id: 201, batch_id: 10, state: 'issue_valid' }, // 已落终态
            ],
            items: [{ id: 201, diagnose_state: 'none', process_state: 'pending' }],
        });
        await batch.reclaimStale(pool, { minutes: 30 });
        expect(pool.actions.find(a => a.id === 901)).toMatchObject({ batch_id: null, state: 'failed' });
        expect(pool.actions.find(a => a.id === 902)).toMatchObject({ batch_id: null, state: 'failed' });
        // 终态的不动，否则会把人已经提交过的产物退回队列
        expect(pool.actions.find(a => a.id === 903)).toMatchObject({ batch_id: 10, state: 'issue_valid' });
    });
});
