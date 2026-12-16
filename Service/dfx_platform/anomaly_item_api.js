/**
 * anomaly_item_api.js — 问题项与动作的 HTTP 接口（状态机 v2）
 *
 * 设计依据 docs/design/anomaly-state-machine-v2.md
 *
 * 这一层很薄：校验参数 → 调 anomaly_item（唯一语义来源在 item_action.js）→ 返回。
 * 之所以单独成文件而不是塞进 anomaly_review_api：审核/纠正那套是旧模型的过程流水，
 * 这里是新模型的入口，两边的错误码与字段名都不同，混在一起会让人分不清
 * 哪个是"现在该用的"。
 *
 * 全部接口挂 `/api/testclaw/items`。按 item id 寻址，不按 (result, anomaly)
 * 两件套——问题项本来就有自己的 id，页面从详情接口的 `item.id` 直接拿。
 */

'use strict';

const express = require('express');
const logger = require('../utils/logger');
const log = logger.createLogger('anomaly_item_api');
const item = require('./anomaly_item');
const ia = require('./item_action');
// 组批/下发/回执的状态推进都复用这个模块，只在这里加 V2 入口。
// 它不 require 本文件，所以可以直接顶层引入。
const reviewBatch = require('./review_batch');

const router = express.Router();
let pool = null;

function init(dbPool) {
    pool = dbPool;
    return router;
}

/** 当前操作人。动作记录"人做的决定"，没有操作人就不该落库。 */
function actor(req) {
    try {
        const u = require('../api_server/modules/auth').getCurrentUser(req);
        return u ? { id: String(u.userid || u.username || ''), name: u.name || u.username || '' } : null;
    } catch (e) {
        return null;
    }
}

async function loadItem(itemId) {
    const [rows] = await pool.query(
        `SELECT i.*, r.cluster_ip
           FROM ops_anomaly_item i
           LEFT JOIN testclaw_results_new r ON r.result_id = i.result_id
          WHERE i.id = ?`, [itemId]);
    return rows[0] || null;
}

/**
 * GET /api/testclaw/items/:id — 单个问题项（含动作 + 阶段人话）
 *
 * 详情接口已经把 item 挂在异常上了，这个接口是给"选完动作后刷新这一条"
 * 用的：只重取一条，不重取整份报告。
 */
router.get('/api/testclaw/items/:id', async (req, res) => {
    try {
        const it = await loadItem(req.params.id);
        if (!it) return res.status(404).json({ success: false, code: 'NOT_FOUND', message: '问题项不存在' });
        const view = await item.itemView(pool, Object.assign({}, it, { cluster_ip: it.cluster_ip }));
        res.json({ success: true, item: view });
    } catch (e) {
        log.error(`查问题项失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'READ_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/items/:id/actions — 人选动作，落库进队列
 *
 * body: { actions: [...], note?, target_disposition?, target_verdict?, group_id? }
 *
 * 校验与排序全在 `planActions` 里（词表 / 互斥 / 三条顺序约束）。
 * 这里**只**做两件它管不了的事：
 *   1. 这条问题项当前是否允许再选动作（已闭环的不许）；
 *   2. `note` 在驳回/补充信息场景下的必填性——它依赖阶段，属于流程约束。
 */
router.post('/api/testclaw/items/:id/actions', async (req, res) => {
    try {
        const me = actor(req);
        const it = await loadItem(req.params.id);
        if (!it) return res.status(404).json({ success: false, code: 'NOT_FOUND', message: '问题项不存在' });

        const b = req.body || {};
        const current = ia.deriveStage({
            actions: (await item.listActions(pool, [it.id]))[it.id] || [],
            diagnoseState: it.diagnose_state,
            processState: it.process_state,
        });
        if (current === ia.STAGE.CLOSED) {
            return res.status(409).json({ success: false, code: 'ALREADY_CLOSED',
                message: '这条问题项已闭环，不能再选动作；如需继续处理请先重新诊断' });
        }

        // 同一 item 同时只允许一组在队动作：两组并行会让回执互相覆盖
        // （settleAction 按 action_id 落，但阶段推导会把两组混在一起算）。
        const [busy] = await pool.query(
            `SELECT id, group_id, state FROM ops_anomaly_action
              WHERE item_id = ? AND state IN (?, ?)
              ORDER BY id DESC LIMIT 1`,
            [it.id, ia.STATE.QUEUED, ia.STATE.RUNNING]);
        if (busy.length) {
            return res.status(409).json({ success: false, code: 'GROUP_IN_FLIGHT',
                message: `这条上还有一组动作没走完（group=${busy[0].group_id}，状态 ${busy[0].state}）`
                    + '，等它出结果再选下一组',
                group_id: busy[0].group_id });
        }

        const r = await item.planItemActions(pool, {
            itemId: it.id,
            actions: b.actions,
            note: b.note || null,
            targetDisposition: b.target_disposition || null,
            targetVerdict: b.target_verdict || null,
            reviewBeforeSubmit: !!b.review_before_submit,
            groupId: b.group_id || null,
        });
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });

        // 记下是谁选了这组动作。audit 用，不参与推导。
        if (me && me.id) {
            try {
                await pool.query(
                    `UPDATE ops_anomaly_action SET created_by = ?
                      WHERE group_id = ? AND item_id = ?`,
                    [me.id, r.groupId, it.id]);
            } catch (e) {
                // created_by 列不存在时（迁移未跑）不该让选动作失败
                log.warn(`记录动作操作人失败: ${e.message}`);
            }
        }

        res.json({ success: true, ...r, item: await item.itemView(pool, it) });
    } catch (e) {
        log.error(`选动作失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/**
 * DELETE /api/testclaw/items/:id/actions/:groupId — 撤销一组还没下发的动作
 *
 * 只能撤没下发过的：已经进批或已在跑的动作撤掉会让执行机的回执无处可落。
 * 撤销不删行——人确实选过这些动作，这是事实；改成 cancelled 让阶段回到
 * 「选动作之前」，同时留痕。
 */
router.delete('/api/testclaw/items/:id/actions/:groupId', async (req, res) => {
    try {
        const { id, groupId } = req.params;
        const me = actor(req);
        const [rows] = await pool.query(
            'SELECT id FROM ops_anomaly_action WHERE item_id = ? AND group_id = ?', [id, groupId]);
        if (!rows.length) {
            return res.status(404).json({ success: false, code: 'NOT_FOUND', message: '这组动作不存在' });
        }
        const r = await item.rescindActions(pool, {
            itemId: Number(id), groupId,
            by: me && me.id, reason: '人工撤销',
        });
        if (!r.ok) {
            return res.status(r.httpStatus || 409).json({ success: false, ...r });
        }
        const it = await loadItem(id);
        res.json({ success: true, ok: true, ...r, item: await item.itemView(pool, it) });
    } catch (e) {
        log.error(`撤销动作失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/items/:id/actions/rescind — 撤回这条上所有待执行的动作
 *
 * 与上面的 DELETE 差别：DELETE 按 group 撤一组；这里一把收回这条上全部 queued
 * 动作，把审核行退回 pending，人可以重新选。用于"点完发现方向写错了"。
 */
router.post('/api/testclaw/items/:id/actions/rescind', async (req, res) => {
    try {
        const me = actor(req);
        const it = await loadItem(req.params.id);
        if (!it) {
            return res.status(404).json({ success: false, code: 'NOT_FOUND', message: '问题项不存在' });
        }
        const r = await item.rescindActions(pool, {
            itemId: it.id, by: me && me.id, reason: (req.body || {}).reason || '人工撤回',
        });
        if (!r.ok) return res.status(r.httpStatus || 409).json({ success: false, ...r });
        res.json({ success: true, ...r, item: await item.itemView(pool, it) });
    } catch (e) {
        log.error(`撤回动作失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/** 页面详情用的是自增 id，问题项按 result_id 字符串关联，两种都要能吃。 */
async function resolveResultId(param) {
    let resultId = param;
    if (/^\d+$/.test(param)) {
        const [rrows] = await pool.query(
            'SELECT result_id FROM testclaw_results_new WHERE id = ?', [param]);
        if (rrows.length) resultId = rrows[0].result_id;
    }
    return resultId;
}

/**
 * POST /api/testclaw/results/:resultId/anomalies/bulk-close — 批量直接关闭待处理问题
 *
 * body: `{ anomaly_ids: [1,2,3], note? }`
 *
 * 运维结果表格勾选若干条后一次关闭。只处理**还在等人处理**的阶段；
 * 已在执行机队列/处理中的条目逐条返回失败原因，不整批回滚——人勾了 10 条，
 * 不该因为其中 1 条正在跑而让另外 9 条关不掉。
 *
 * 语义是「判定不是问题」：落 `close_ignore` 动作 + `lifecycle.close(invalid)`，
 * 与单条「直接关闭」完全同一条路径，不另写状态更新。
 */
router.post('/api/testclaw/results/:resultId/anomalies/bulk-close', async (req, res) => {
    try {
        const resultId = await resolveResultId(req.params.resultId);
        const b = req.body || {};
        const me = actor(req);
        const r = await item.closeMany(pool, {
            resultId,
            anomalyIds: b.anomaly_ids,
            note: b.note,
            by: me && me.id,
        });
        if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, ...r });
        res.json(Object.assign({ success: true }, r));
    } catch (e) {
        log.error(`批量关闭问题失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/**
 * POST /api/testclaw/results/:resultId/batches-v2 — 按问题项的动作组组批下发
 *
 * 与老的 `/batches` 的区别：老接口按**审核行/纠正行**组批；这里按
 * **问题项的动作组**组批——提示词里每一条都带 `action_id`，回执也按
 * `action_id` 对账（见 item_action.js 的契约 3.5.1）。
 *
 * body: `{ item_ids?: [] }`，不给则取本次结果下所有 queued 且未入批的动作。
 *
 * 与老接口共用 `ops_review_batch` 表，但 `model='v2'` 区分：进度面板能显示
 * 两代条目，而清空重建时不会误伤另一代。批内条目记在
 * `ops_anomaly_action.batch_id`，不写审核行——动作组才是这一代的真相。
 */
router.post('/api/testclaw/results/:resultId/batches-v2', async (req, res) => {
    try {
        // 前端传的是自增 id（#testclaw-detail?id=31），而 ops_anomaly_item.result_id
        // 存的是 report 里的 result_id 字符串；不归一就会永远 NOTHING_QUEUED。
        const param = req.params.resultId;
        let resultId = param;
        if (/^\d+$/.test(param)) {
            const [rrows] = await pool.query(
                'SELECT result_id FROM testclaw_results_new WHERE id = ?', [param]);
            if (rrows.length) resultId = rrows[0].result_id;
        }
        const b = req.body || {};
        const itemIds = Array.isArray(b.item_ids) && b.item_ids.length ? b.item_ids : null;

        // source_uuid 取动作行自己的（入库时已固定），回落异常表的——
        // 老动作行是迁移回填的，两处应一致；取 a.source_uuid 是为了让
        // 改了 source_uuid 的老异常不影响已经排队的动作的身份。
        //
        // 判据**只看动作行**：queued 且未入批。不要按"有没有审核行"过滤——
        // 前端曾经跳过有审核行的条目、后端不跳，两边对不上：一个人点了
        // 下发，前端只把没有审核行的那几条算进 v2，后端却连带审核行的动作
        // 一并取了；被取中却没人在推进的那条就永远停在「待下发」。
        // 列集与「合并重投」共用一份定义，避免两边漂移
        const select = reviewBatch.V2_ROW_SELECT;
        let rows;
        if (itemIds) {
            [rows] = await pool.query(
                `${select} WHERE i.result_id = ? AND a.item_id IN (?)
                    AND a.state = ? AND a.batch_id IS NULL
                  ORDER BY a.item_id, a.seq, a.id`,
                [resultId, itemIds, ia.STATE.QUEUED]);
        } else {
            [rows] = await pool.query(
                `${select} WHERE i.result_id = ? AND a.state = ? AND a.batch_id IS NULL
                  ORDER BY a.item_id, a.seq, a.id`,
                [resultId, ia.STATE.QUEUED]);
        }
        if (!rows.length) {
            return res.status(400).json({ success: false, code: 'NOTHING_QUEUED',
                message: '这次检查没有已选但未下发的动作' });
        }

        const made = await reviewBatch.createV2Batch(pool, resultId, rows, {
            baseUrl: require('../../config').loadShenmaConfig().dfx_ops_console_base_url || '',
        });
        if (!made.ok) return res.status(made.httpStatus || 400).json({ success: false, ...made });

        const me = actor(req);
        if (me && me.id) {
            try {
                await pool.query('UPDATE ops_review_batch SET created_by = ? WHERE id = ?',
                    [me.id, made.batch.id]);
            } catch (e) { /* 列可能不存在，不影响下发 */ }
        }

        const sent = await reviewBatch.dispatchBatch(
            { pool, sendPrompt: sendV2Prompt }, made.batch.id, me && me.id);

        res.json({
            success: true,
            // 并入上一批投递失败批次的动作数；0 表示正常新建
            merged: made.mergedCount || 0,
            batch: Object.assign({}, made.batch, {
                status: sent.ok ? 'processing' : 'pending',
                delivery_status: sent.ok ? 'delivered' : 'failed',
                delivery_error: sent.ok ? null : sent.message,
            }),
            delivery: sent.ok
                ? { status: 'delivered', threadId: sent.threadId }
                : { status: 'failed', code: sent.code, message: sent.message, detail: sent.detail },
        });
    } catch (e) {
        log.error(`V2 组批下发失败: ${e.message}`);
        res.status(500).json({ success: false, code: 'WRITE_FAILED', message: e.message });
    }
});

/** 把提示词投到本次检查的会话。与会话解析逻辑同老接口，出错由 dispatchBatch 兜住。 */
async function sendV2Prompt(batchId, text, opts) {
    const o = opts || {};
    return require('./anomaly_review_api').sendPromptToCheck(o.resultId, text, o.ownerId);
}

module.exports = { init, router };
