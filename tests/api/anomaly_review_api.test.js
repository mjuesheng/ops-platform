'use strict';

/**
 * 审核路由的 resultId 归一。
 *
 * 页面详情是 `#testclaw-detail?id=<自增id>`，它调别的接口也都用自增 id；
 * 而审核数据按 result_id 字符串关联。路由必须两种都吃，否则前端要记两套 id，
 * 极容易像之前那样传了 id 拿到空列表还不报错。
 */

jest.mock('../../Service/api_server/modules/auth', () => ({
    getCurrentUser: () => ({ employeeId: '59032' }),
}));

const api = require('../../Service/dfx_platform/anomaly_review_api');

/** 复刻 anomaly_review_api 的行为，只替换 pool。 */
function makePool(seed = {}) {
    const ids = seed.ids || {};
    const reviews = seed.reviews || [];
    return {
        ids,
        reviews,
        async query(sql, params = []) {
            const s = sql.replace(/\s+/g, ' ').trim();
            if (/^SELECT result_id FROM testclaw_results_new WHERE id = \?/.test(s)) {
                const hit = Object.entries(ids).find(([, pid]) => String(pid) === String(params[0]));
                return [hit ? [{ result_id: hit[0] }] : []];
            }
            // 会话解析：一条查询带出 cluster_ip / run_owner_ref（环境共用要按 cluster_ip 找）
            if (/^SELECT result_id, cluster_ip, run_owner_ref, codex_thread_id FROM testclaw_results_new WHERE result_id = \?/.test(s)) {
                if (params[0] === 'res-a') {
                    return [[{ result_id: 'res-a', cluster_ip: '10.0.0.1', run_owner_ref: '59032', codex_thread_id: 'thread-x' }]];
                }
                // 真实库里不存在的 result_id 是零行，不是"行存在但会话为空"
                if (params[0] === 'res-b') {
                    return [[{ result_id: 'res-b', cluster_ip: '10.0.0.2', run_owner_ref: '59032', codex_thread_id: null }]];
                }
                return [[]];
            }
            // 同环境找可复用会话（本用例里没有）
            if (/^SELECT codex_thread_id FROM testclaw_results_new WHERE cluster_ip = \?/.test(s)) {
                return [[]];
            }
            if (/FROM ops_anomaly_review r/.test(s)) {
                return [reviews.filter(r => r.result_id === params[0])];
            }
            // 列表顺带查「已裁决未入批的动作」（下发预览要用），这里没有就是零行
            if (/FROM ops_anomaly_action a/.test(s)) {
                return [[]];
            }
            throw new Error(`未预期的 SQL: ${s.slice(0, 60)}`);
        },
    };
}

const router = api.router;
function findRoute(method, path) {
    const layer = router.stack.find(l => l.route && l.route.path === path && l.route.methods[method.toLowerCase()]);
    return layer && layer.route.stack[0].handle;
}
function callHandler(handler, params) {
    return new Promise((resolve, reject) => {
        const req = { params };
        const res = {
            statusCode: 200,
            status(code) { this.statusCode = code; return this; },
            json(body) { resolve({ status: this.statusCode, body }); },
        };
        handler(req, res, reject);
    });
}

describe('anomaly_review_api · resultId 归一', () => {
    test('自增 id 能解析出 result_id（列表按 result_id 查）', async () => {
        api.init(makePool({
            ids: { 'res-a': 22 },
            reviews: [{ id: 1, result_id: 'res-a', anomaly_id: 232, status: 'pending' }],
        }));
        const h = findRoute('GET', '/api/testclaw/results/:resultId/reviews');
        const r = await callHandler(h, { resultId: '22' });
        expect(r.status).toBe(200);
        expect(r.body.reviews).toHaveLength(1);
        expect(r.body.reviews[0].anomaly_id).toBe(232);
    });

    test('直接传 result_id 字符串同样可用', async () => {
        api.init(makePool({
            ids: { 'res-a': 22 },
            reviews: [{ id: 1, result_id: 'res-a', anomaly_id: 232, status: 'pending' }],
        }));
        const h = findRoute('GET', '/api/testclaw/results/:resultId/reviews');
        const r = await callHandler(h, { resultId: 'res-a' });
        expect(r.body.reviews).toHaveLength(1);
    });

    test('id 归一后会话也能取到（有原会话 → 复用）', async () => {
        api.init(makePool({ ids: { 'res-a': 22 } }));
        const h = findRoute('GET', '/api/testclaw/results/:resultId/review-session');
        const r = await callHandler(h, { resultId: '22' });
        expect(r.body.success).toBe(true);
        expect(r.body.reused).toBe(true);
        expect(r.body.threadId).toBe('thread-x');
    });

    test('不存在的自增 id 原样传下去 → 会话 404，不假装成功', async () => {
        api.init(makePool({ ids: { 'res-a': 22 } }));
        const h = findRoute('GET', '/api/testclaw/results/:resultId/review-session');
        const r = await callHandler(h, { resultId: '999' });
        expect(r.status).toBe(404);
        expect(r.body.code).toBe('NOT_FOUND');
    });
});

/**
 * 读列表时自动补齐待审记录（GET /reviews → backfillPendingReviews）
 *
 * 用户的原话：给待审核的搞个"生成待审核记录"按钮是脱裤子放屁。对，
 * "有结论就一定有待审记录"是这个系统的常识，缺记录是数据缺口，自己补。
 * 这里钉住：补的时候只补**有趋向**的，已有记录的绝不重复插。
 */
function makeBackfillPool(seed = {}) {
    const anomalies = seed.anomalies || [];
    const reviews = seed.reviews || [];
    let nextId = 900;
    return {
        anomalies, reviews,
        async query(sql, params = []) {
            const s = sql.replace(/\s+/g, ' ').trim();
            // 补齐用的「有趋向且没有任何审核行」查询
            if (/^SELECT a\.id, a\.result_id, a\.verdict, a\.disposition/.test(s)) {
                const rset = new Set(reviews.filter(r => r.result_id === params[0]).map(r => r.anomaly_id));
                const hit = anomalies.filter(a => a.result_id === params[0]
                    && a.disposition && !rset.has(a.id));
                return [hit];
            }
            if (/^SELECT result_id FROM testclaw_results_new WHERE id = \?/.test(s)) {
                return [[{ result_id: 'res-a' }]];
            }
            if (/^SELECT 1 AS hit FROM ops_anomaly_artifact/.test(s)) {
                const hasProposed = (seed.artifacts || []).some(x => x.result_id === params[0]
                    && x.anomaly_id === params[1] && x.status === 'proposed');
                const hasPending = reviews.some(r => r.result_id === params[0]
                    && r.anomaly_id === params[1] && r.status === 'pending');
                return [hasProposed || hasPending ? [{ hit: 1 }] : []];
            }
            if (/^SELECT id FROM ops_anomaly_review WHERE result_id = \? AND anomaly_id = \? AND status = 'pending'/.test(s)) {
                const hit = reviews.filter(r => r.result_id === params[0]
                    && r.anomaly_id === params[1] && r.status === 'pending');
                return [hit.slice(0, 1)];
            }
            if (/^SELECT id FROM ops_anomaly_review WHERE result_id = \? AND anomaly_id = \? AND processing_state = 'done'/.test(s)) {
                const hit = reviews.filter(r => r.result_id === params[0]
                    && r.anomaly_id === params[1] && r.processing_state === 'done');
                return [hit.slice(0, 1)];
            }
            if (/^INSERT INTO ops_anomaly_review/.test(s)) {
                const row = { id: nextId++, result_id: params[0], anomaly_id: params[1], status: 'pending' };
                reviews.push(row);
                return [{ insertId: row.id, affectedRows: 1 }];
            }
            if (/FROM ops_anomaly_review r/.test(s)) {
                return [reviews.filter(r => r.result_id === params[0])];
            }
            // 列表顺带查「已裁决未入批的动作」（下发预览要用），这里没有就是零行
            if (/FROM ops_anomaly_action a/.test(s)) {
                return [[]];
            }
            throw new Error(`未预期的 SQL: ${s.slice(0, 80)}`);
        },
    };
}

describe('anomaly_review_api · 读列表自动补齐待审记录', () => {
    const route = () => findRoute('GET', '/api/testclaw/results/:resultId/reviews');

    test('有趋向但没审核行 → 读一次就有了，不用人点按钮', async () => {
        const pool = makeBackfillPool({
            anomalies: [
                { id: 231, result_id: 'res-a', verdict: 'suspected_bug', disposition: 'product_issue' },
                { id: 232, result_id: 'res-a', verdict: 'pending', disposition: 'non_product_issue' },
            ],
        });
        api.init(pool);
        const r = await callHandler(route(), { resultId: 'res-a' });
        expect(r.status).toBe(200);
        expect(r.body.reviews.map(x => x.anomaly_id).sort()).toEqual([231, 232]);
    });

    test('「无需处理」且没有任何待审项 → 才不补', async () => {
        const pool = makeBackfillPool({
            anomalies: [
                { id: 231, result_id: 'res-a', verdict: 'known_bug', disposition: 'product_issue' },
                { id: 232, result_id: 'res-a', verdict: 'known_non_bug', disposition: 'non_product_issue' },
                { id: 234, result_id: 'res-a', verdict: 'manual_processing', disposition: 'non_product_issue' },
                { id: 233, result_id: 'res-a', verdict: 'suspected_bug', disposition: 'product_issue' },
            ],
        });
        api.init(pool);
        const r = await callHandler(route(), { resultId: 'res-a' });
        expect(r.status).toBe(200);
        expect(r.body.reviews.map(x => x.anomaly_id)).toEqual([233]);
    });

    test('「无需处理」但有 pending 审核行 → 认作待审核项，不再当作无需处理', async () => {
        const pool = makeBackfillPool({
            anomalies: [
                { id: 232, result_id: 'res-a', verdict: 'known_non_bug', disposition: 'non_product_issue' },
            ],
            reviews: [{ id: 1, result_id: 'res-a', anomaly_id: 232, status: 'pending' }],
        });
        api.init(pool);
        const r = await callHandler(route(), { resultId: 'res-a' });
        expect(r.status).toBe(200);
        // 已有审核行，查询阶段就被 NOT EXISTS 排除；这里只确认查询不会把它当无需处理而误判
        expect(r.body.reviews.map(x => x.anomaly_id)).toEqual([232]);
    });

    test('没有趋向的不补——审也没得审', async () => {
        const pool = makeBackfillPool({
            anomalies: [{ id: 233, result_id: 'res-a', disposition: null }],
        });
        api.init(pool);
        const r = await callHandler(route(), { resultId: 'res-a' });
        expect(r.body.reviews).toHaveLength(0);
    });

    test('已有待审记录的不重复插（幂等）', async () => {
        const pool = makeBackfillPool({
            anomalies: [{ id: 231, result_id: 'res-a', disposition: 'product_issue' }],
            reviews: [{ id: 5, result_id: 'res-a', anomaly_id: 231, status: 'pending' }],
        });
        api.init(pool);
        await callHandler(route(), { resultId: 'res-a' });
        const r = await callHandler(route(), { resultId: 'res-a' });
        expect(r.body.reviews).toHaveLength(1);
        expect(pool.reviews).toHaveLength(1);
    });

    test('补齐失败不影响列表本身返回', async () => {
        const pool = makeBackfillPool({
            anomalies: [{ id: 231, result_id: 'res-a', disposition: 'product_issue' }],
        });
        const orig = pool.query.bind(pool);
        pool.query = async (sql, p) => {
            if (/^SELECT a.id, a.result_id, a.disposition/.test(sql.replace(/\s+/g, ' ').trim())) {
                throw new Error('boom');
            }
            return orig(sql, p);
        };
        api.init(pool);
        const r = await callHandler(route(), { resultId: 'res-a' });
        expect(r.status).toBe(200);
        expect(r.body.success).toBe(true);
    });
});

/**
 * GET /api/testclaw/actions —— 动作目录必须以 item_action 为准。
 *
 * 这里出过真实事故：接口返回的是 review_action 旧词表
 * （recollect_log/recheck/change_verdict/close_as_invalid/submit_experience），
 * 页面照着画按钮，画出来的动作状态机根本不认，执行机收到也不处理。
 */
describe('anomaly_review_api · 动作目录', () => {
    const route = () => findRoute('GET', '/api/testclaw/actions');
    const ia = require('../../Service/dfx_platform/item_action');

    test('动作列表就是状态机那九个，不含旧词表', async () => {
        api.init({ query: async () => [[]] });
        const r = await callHandler(route(), {});
        expect(r.status).toBe(200);
        const keys = r.body.actions.map(a => a.key).sort();
        expect(keys).toEqual(ia.ACTIONS.slice().sort());
        ['recollect_log', 'recheck', 'change_verdict', 'close_as_invalid', 'submit_experience']
            .forEach(old => expect(keys).not.toContain(old));
    });

    test('stageActions 覆盖全部阶段，驳回可重诊也可按人说的提交', async () => {
        api.init({ query: async () => [[]] });
        const r = await callHandler(route(), {});
        ia.STAGES.forEach(s => expect(Array.isArray(r.body.stageActions[s])).toBe(true));
        // 扁平化后驳回不再要求人先「改定性」再「诊断」，一次诊断就够，
        // 方向是 diagnose 的可选参数；人已知结论时也可以直接提交。
        expect(r.body.stageActions.reject_fixing.sort())
            .toEqual(['diagnose', 'submit_user_exp', 'submit_user_issue']);
        // 未诊断只能补诊断，不给任何产出动作
        expect(r.body.stageActions.review_pending_undiagnosed.sort())
            .toEqual(['diagnose']);
    });

    test('每个动作都带 label，需要的带 need', async () => {
        api.init({ query: async () => [[]] });
        const r = await callHandler(route(), {});
        r.body.actions.forEach(a => expect(a.label.length).toBeGreaterThan(0));
        const revise = r.body.actions.find(a => a.key === 'revise_then_submit_issue');
        expect(revise.need).toBe('note');
        const diag = r.body.actions.find(a => a.key === 'diagnose');
        expect(diag.need).toBeNull();
        // 方向是选填，不能挂到 need 上——挂上去「重新诊断」就要求必填才能点确定
        expect(diag.optionalTarget).toBe(true);
    });
});

describe('normalizeActionInput · 两种动作输入形态都要认', () => {
    // 页面发的是完整对象，旧脚本/老调用方发的是裸数组。
    // 只按裸数组解析会把整个对象当成动作名，报「未知动作 [object Object]」。
    test('完整对象形态', () => {
        const r = api.normalizeActionInput({
            action: {
                action: ['diagnose'], note: '标题太笼统',
                target_disposition: null, review_before_submit: true,
            },
        });
        expect(r.action).toEqual(['diagnose']);
        expect(r.note).toBe('标题太笼统');
        expect(r.review_before_submit).toBe(true);
    });

    test('裸数组形态', () => {
        const r = api.normalizeActionInput({ action: ['diagnose'], note: '理由' });
        expect(r.action).toEqual(['diagnose']);
        expect(r.note).toBe('理由');
        expect(r.review_before_submit).toBe(false);
    });

    test('对象形态里的动作不能是 undefined', () => {
        expect(api.normalizeActionInput({ action: { note: 'x' } })).toBeNull();
    });

    test('没有 action 字段 → null', () => {
        expect(api.normalizeActionInput({})).toBeNull();
        expect(api.normalizeActionInput(null)).toBeNull();
    });

    test('对象形态优先于顶层的同名字段', () => {
        const r = api.normalizeActionInput({
            action: { action: ['diagnose'], note: '内层' },
            note: '外层', review_before_submit: true,
        });
        expect(r.note).toBe('内层');
    });
});

describe('anomaly_review_api · 裁决带动作要进队列', () => {
    // 审核行只记「决定了什么」，动作本身必须落 ops_anomaly_action。
    // 不写的话页面会说"已决定"却没有任何动作行：撤回条没有 queued 可撤、
    // 下发预览没内容可列，人想改也改不了（再点决定被 409 ALREADY_DECIDED 挡住）。
    function makeDecidePool(seed = {}) {
        const inserts = [];
        const review = Object.assign({
            id: 7, result_id: 'res-a', anomaly_id: 231,
            status: 'pending', disposition: 'product_issue',
        }, seed.review || {});
        return {
            inserts,
            review,
            async query(sql, params = []) {
                const s = sql.replace(/\s+/g, ' ').trim();
                if (/^SELECT i\.\* FROM ops_anomaly_review r/.test(s)) {
                    return [[{ id: 9, result_id: 'res-a', anomaly_id: 231,
                        process_state: 'pending', diagnose_state: 'settled' }]];
                }
                if (/^SELECT id, group_id, state FROM ops_anomaly_action/.test(s)) {
                    return [seed.busy || []];
                }
                if (/^SELECT id, status FROM ops_anomaly_review WHERE id = \?/.test(s)) {
                    return [[{ id: review.id, status: review.status }]];
                }
                if (/^UPDATE ops_anomaly_review SET status = \?/.test(s)) {
                    review.status = params[0];
                    review.next_action = params[4];
                    return [{ affectedRows: 1 }];
                }
                // 动作落库前要查异常 uuid（回执与提示词靠它认领）
                if (/^SELECT an\.source_uuid, an\.id AS anomaly_id, i\.result_id/.test(s)) {
                    return [[{ source_uuid: 'uuid-test-1', anomaly_id: 5, result_id: 'res-1' }]];
                }
                if (/^INSERT INTO ops_anomaly_action/.test(s)) {
                    inserts.push(params);
                    return [{ insertId: 100 + inserts.length }];
                }
                if (/^SELECT DISTINCT item_id FROM ops_anomaly_action WHERE batch_id/.test(s)) {
                    return [[]];
                }
                // planItemActions → refreshStage 的两步读 + 回写
                if (/^SELECT id, diagnose_state, process_state FROM ops_anomaly_item WHERE id = \?/.test(s)) {
                    return [[{ id: 9, diagnose_state: 'settled', process_state: 'pending' }]];
                }
                if (/^SELECT id, action, state, dispatchable FROM ops_anomaly_action WHERE item_id = \? ORDER BY created_at, id/.test(s)) {
                    return [[{ action: 'submit_issue', state: 'queued', dispatchable: 1 }]];
                }
                if (/^UPDATE ops_anomaly_item SET stage = \?/.test(s)) {
                    return [{ affectedRows: 1 }];
                }
                // deliverDecision 的读取 + 投递记录
                if (/^SELECT id, result_id, anomaly_id, disposition, confidence, status,/.test(s)) {
                    return [[Object.assign({}, review, { next_action_note: null,
                        target_disposition: null, target_verdict: null, review_before_submit: 0 })]];
                }
                if (/^UPDATE ops_anomaly_review SET delivery_status/.test(s)) {
                    return [{ affectedRows: 1 }];
                }
                throw new Error(`未预期的 SQL: ${s.slice(0, 80)}`);
            },
        };
    }

    const route = () => findRoute('POST', '/api/testclaw/reviews/:id/decide');
    // 这个 handler 读 req.body；共用的 callHandler 只搭 params
    function callWithBody(handler, params, body) {
        return new Promise((resolve, reject) => {
            const res = {
                statusCode: 200,
                status(code) { this.statusCode = code; return this; },
                json(b) { resolve({ status: this.statusCode, body: b }); },
            };
            handler({ params, body }, res, reject);
        });
    }

    test('通过并选了动作 → 审核行落库 + 动作进 ops_anomaly_action', async () => {
        const pool = makeDecidePool();
        api.init(pool);
        const r = await callWithBody(route(), { id: 7 }, {
            status: 'approved', stage: 'review_pending_diagnosed',
            action: { action: ['submit_issue'] },
        });
        expect(r.status).toBe(200);
        expect(pool.review.status).toBe('approved');
        // 动作行真的插了，而且带状态与 seq
        expect(pool.inserts.length).toBe(1);
        expect(pool.inserts[0]).toContain('submit_issue');
        expect(r.body.queued).toBeTruthy();
        expect(r.body.queued.actions[0].state).toBe('queued');
    });

    test('这条上还有未走完的动作 → 409，且不写裁决也不写动作', async () => {
        const pool = makeDecidePool({ busy: [{ id: 55, group_id: 'g-old', state: 'queued' }] });
        api.init(pool);
        const r = await callWithBody(route(), { id: 7 }, {
            status: 'approved', stage: 'review_pending_diagnosed',
            action: { action: ['submit_issue'] },
        });
        expect(r.status).toBe(409);
        expect(r.body.code).toBe('GROUP_IN_FLIGHT');
        expect(pool.review.status).toBe('pending');
        expect(pool.inserts.length).toBe(0);
    });

    test('不带动作的通过（纯标记）不写动作行', async () => {
        const pool = makeDecidePool();
        api.init(pool);
        const r = await callWithBody(route(), { id: 7 }, {
            status: 'approved', stage: 'review_pending_diagnosed',
        });
        expect(r.status).toBe(200);
        expect(pool.inserts.length).toBe(0);
        expect(r.body.queued).toBe(null);
    });
});

describe('按有无待审核项决定是否回流', () => {
    const review = require('../../Service/dfx_platform/anomaly_review');

    test('无需处理但有草稿/待审行 → 必须回流，不受 verdict 限制', () => {
        expect(review.shouldReviewDespiteNoneNeeded('known_non_bug', true)).toBe(true);
        expect(review.shouldReviewDespiteNoneNeeded('known_bug', true)).toBe(true);
        expect(review.shouldReviewDespiteNoneNeeded('manual_processing', true)).toBe(true);
    });

    test('无需处理且没有待审核项 → 才保持无需处理', () => {
        expect(review.shouldReviewDespiteNoneNeeded('known_non_bug', false)).toBe(false);
    });

    test('本身就要处理的 verdict 走正常建行，不靠回流', () => {
        expect(review.shouldReviewDespiteNoneNeeded('pending', true)).toBe(false);
        expect(review.shouldReviewDespiteNoneNeeded('suspected_bug', true)).toBe(false);
    });

    test('hasPendingReviewWork 同时识别 proposed 草稿和 pending 审核行', async () => {
        let seen = '';
        const pool = {
            async query(sql) { seen = sql; return [[{ hit: 1 }]]; },
        };
        expect(await review.hasPendingReviewWork(pool, { resultId: 'r', anomalyId: 1 })).toBe(true);
        expect(seen).toMatch(/ops_anomaly_artifact/);
        expect(seen).toMatch(/status = 'proposed'/);
        expect(seen).toMatch(/status = 'pending'/);

        const empty = { async query() { return [[]]; } };
        expect(await review.hasPendingReviewWork(empty, { resultId: 'r', anomalyId: 1 })).toBe(false);
    });
});

describe('GitLab 指派人搜索 · 项目路径', () => {
    test('完整 URL 转成 group/name', () => {
        expect(api.gitlabProjectPath('http://mq.code.sangfor.org/52253/dfx-issues'))
            .toBe('52253/dfx-issues');
    });

    test('已经是 group/name 时只去首尾斜杠', () => {
        expect(api.gitlabProjectPath('/52253/dfx-issues/')).toBe('52253/dfx-issues');
    });

    test('空值不炸', () => {
        expect(api.gitlabProjectPath('')).toBe('');
        expect(api.gitlabProjectPath(null)).toBe('');
    });
});
