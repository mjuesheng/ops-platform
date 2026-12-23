'use strict';

/**
 * 巡检结果的「审核状态」三分类计数：待处理 / AI处理中 / 已闭环。
 *
 * 这是列表页和详情页共用的唯一口径。以前只有详情页算得出来（前端
 * tcReviewCounts）；列表要不出来，只能把数字摊给用户看。现在把数据加载
 * 和判定都收到这里，两边都调它，避免两份实现慢慢漂开。
 *
 * 为什么不用 ops_anomaly_item.stage 那一列直接 GROUP BY：
 * 那是快照，会过期（见 testclaw.js 详情路由里的注释）。前端完全按 stage
 * 决定渲染，所以必须用 deriveStage 现算——action 的顺序直接决定闭环判定，
 * 读快照会得到"库里写着 closed、实际早就被打回"的数字。
 */

const ia = require('./item_action');
const anomalyItem = require('./anomaly_item');
const log = require('../utils/logger').createLogger('result_stage');

// 单个 IN 子句的上限。当前数据量很小（几十个结果），这是给将来留的余量：
// MySQL 的占位符数受 max_prepared_stmt_count / max_allowed_packet 限制，
// 一次塞几千个 id 会直接报错。
const IN_CHUNK = 500;

function chunk(list, size) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
}

/**
 * 批量取算出审核状态所需的全部数据。
 *
 * 返回 Map<result_id, {
 *   anomalies: [{ id, verdict }],
 *   itemByAnomaly: Map<anomaly_id, item>,
 *   actionsByItem: { item_id: actions[] },
 *   reviewRowsByAnomaly: { anomaly_id: rows[] },
 * }>
 *
 * 每一步单独降级：某一步查挂了只让这几个字段为空，列表其余列照常返回，
 * 不要让整个历史列表跟着 500。
 */
async function loadStageInputs(db, resultIds) {
    const ids = [...new Set((resultIds || []).filter(Boolean))];
    const out = new Map();
    if (!ids.length) return out;

    // 1) 异常。不需要 raw_data / description，列表只用来数个数。
    let anomalies = [];
    try {
        for (const part of chunk(ids, IN_CHUNK)) {
            const [rows] = await db.query(
                `SELECT id, result_id, verdict
                   FROM testclaw_anomalies
                  WHERE result_id IN (?) AND is_current = 1
                  ORDER BY id`, [part]);
            anomalies = anomalies.concat(rows);
        }
    } catch (e) {
        log.warn('[result_stage] 查异常失败，审核状态降级:', e.message);
        return out;
    }

    const anomalyIds = anomalies.map(a => a.id);

    // 2) 审核行。排序必须和 anomaly_review.listByResult 一致
    //    （pending 优先、id 升序），前端 tcReviewOf 取的是数组最后一条；
    //    换个顺序，"最新那条审核行"就不再是同一个东西，两页数字会对不上。
    //    也不要过滤 superseded：重开异常时旧裁决会被压成 superseded，
    //    过滤掉它就取不到真正的"最后一条"了。
    let reviewRowsByAnomaly = {};
    try {
        for (const part of chunk(anomalyIds, IN_CHUNK)) {
            const [rows] = await db.query(
                `SELECT id, anomaly_id, status, processing_state, batch_id
                   FROM ops_anomaly_review
                  WHERE anomaly_id IN (?)
                  ORDER BY status = 'pending' DESC, id ASC`, [part]);
            for (const r of rows) {
                (reviewRowsByAnomaly[r.anomaly_id] = reviewRowsByAnomaly[r.anomaly_id] || []).push(r);
            }
        }
    } catch (e) {
        log.warn('[result_stage] 查审核行失败，按无审核行计:', e.message);
        reviewRowsByAnomaly = {};
    }

    // 3) 问题项（按 result 批量，比逐个 result 查省一截）
    let itemByAnomaly = new Map();
    try {
        itemByAnomaly = await anomalyItem.listItemsByResultIds(db, ids);
    } catch (e) {
        log.warn('[result_stage] 查问题项失败，按无 item 计:', e.message);
    }

    // 4) 动作。顺序敏感：deriveStage 判闭环看的是最后一条动作。
    let actionsByItem = {};
    try {
        actionsByItem = await anomalyItem.listActions(db, [...itemByAnomaly.values()].map(i => i.id));
    } catch (e) {
        log.warn('[result_stage] 查动作失败，按无动作计:', e.message);
    }

    // 按 result 分桶
    const byResult = new Map();
    for (const a of anomalies) {
        let bucket = byResult.get(a.result_id);
        if (!bucket) {
            bucket = { anomalies: [] };
            byResult.set(a.result_id, bucket);
        }
        bucket.anomalies.push(a);
    }
    for (const [rid, bucket] of byResult) {
        const items = new Map();
        const acts = {};
        const reviews = {};
        for (const a of bucket.anomalies) {
            const it = itemByAnomaly.get(a.id);
            if (it) {
                items.set(a.id, it);
                if (actionsByItem[it.id]) acts[it.id] = actionsByItem[it.id];
            }
            if (reviewRowsByAnomaly[a.id]) reviews[a.id] = reviewRowsByAnomaly[a.id];
        }
        bucket.itemByAnomaly = items;
        bucket.actionsByItem = acts;
        bucket.reviewRowsByAnomaly = reviews;
        out.set(rid, bucket);
    }
    return out;
}

/**
 * 纯函数：把异常归到 未处理 / 待跟进 / 待下发 / AI处理中 / 已闭环。
 *
 * 「待处理」不能再混在一起：用户需要一眼看出哪些是从来没处理过，哪些是
 * AI 已经返回结果、等人审核/补充/重新指示。分类只依赖现有记录（stage 由
 * 历次下发动作与审核行推出），不新增状态表：
 *   - 未处理：review_pending_undiagnosed / 无 stage（AI 还没产出结论）
 *   - 待跟进：AI 已产出、等人裁决/提交/补充/重新指示，或 AI 判定需人工
 *   - 待下发：已裁决未入批、或动作已选择等待下发
 *   - AI处理中：动作在跑
 *   - 已闭环：closed（走过审核/下发/处理流程后结束）
 *   - 无需处理：非人工类的 no_review（一开始判定就是 known_bug /
 *     known_non_bug，从没产生过动作）。两者都算"结束"，但口径必须分开：
 *     合在一起时「已闭环」会把大量从没处理过的条目混进来。
 *
 * pending = 未处理 + 待跟进 + 待下发，保证分项之和可自证。
 * without_item 不参与求和，只提示旧数据缺问题项，已按未处理计。
 */
function classifyStage(verdict, stage, rv, dispatched) {
    const manual = verdict === 'manual_processing';
    if (stage === 'closed') return 'closed';
    if (stage === 'ai_processing') return 'processing';
    if (stage === 'queued') return 'queued';
    if (stage === 'no_review') {
        // 非人工类 no_review 是终态但从未处理过；待人工处理则是没下发过的首次待办
        return manual ? (dispatched ? 'followup' : 'untouched') : 'skipped';
    }
    // 已裁决未入批：人已经审过了，只是在等下一批下发，不能算"从没处理过"
    if (stage === 'review_pending_diagnosed' && rv
            && (rv.status === 'approved' || rv.status === 'rejected') && !rv.batch_id) {
        return 'queued';
    }
    // 第一次需要审核/处理（还没下发过）算未处理；
    // 已经下发过、当前又回到需要人推进，才算待跟进。
    if (!dispatched) return 'untouched';
    return 'followup';
}

function computeStageCounts(inputs) {
    const anomalies = (inputs && inputs.anomalies) || [];
    const itemByAnomaly = (inputs && inputs.itemByAnomaly) || new Map();
    const actionsByItem = (inputs && inputs.actionsByItem) || {};
    const reviewRowsByAnomaly = (inputs && inputs.reviewRowsByAnomaly) || {};

    const out = {
        pending: 0, untouched: 0, followup: 0, queued: 0,
        processing: 0, done: 0, closed: 0, skipped: 0, without_item: 0,
    };

    for (const a of anomalies) {
        const item = itemByAnomaly.get(a.id) || null;
        if (!item) out.without_item += 1;

        // 和详情页一致：没有 item 就没有 stage，走"无审核行"分支
        const stage = item
            ? ia.deriveStage({
                actions: actionsByItem[item.id] || [],
                diagnoseState: item.diagnose_state,
                processState: item.process_state,
            })
            : '';

        const rows = reviewRowsByAnomaly[a.id] || [];
        const rv = rows.length ? rows[rows.length - 1] : null;   // = 前端 tcReviewOf

        // AI 处理中：动作在跑，或已入批、执行机上正跑（stage 可能还没回写）
        if (stage === 'ai_processing' || (rv && rv.processing_state === 'processing')) {
            out.processing += 1;
            continue;
        }

        const dispatched = (actionsByItem[item && item.id] || []).length > 0;
        const bucket = classifyStage(a.verdict, stage, rv, dispatched);
        if (bucket === 'closed' || bucket === 'skipped') {
            out.done += 1;                      // done = closed + skipped，保留给旧消费方
            if (bucket === 'closed') out.closed += 1;
            else out.skipped += 1;
            continue;
        }

        out.pending += 1;
        if (bucket === 'untouched') out.untouched += 1;
        else if (bucket === 'queued') out.queued += 1;
        else out.followup += 1;
    }
    return out;
}

/** 一步到位：给一批 result_id，返回 Map<result_id, counts> */
async function computeResultStageCounts(db, resultIds) {
    const inputs = await loadStageInputs(db, resultIds);
    const out = new Map();
    for (const [rid, bucket] of inputs) out.set(rid, computeStageCounts(bucket));
    return out;
}

module.exports = {
    loadStageInputs, computeStageCounts, computeResultStageCounts, classifyStage, IN_CHUNK,
};
