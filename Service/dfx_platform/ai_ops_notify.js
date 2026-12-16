'use strict';

/**
 * AI 运维批次处理完成后的 DIM 通知。
 *
 * 触发：review_batch.recomputeBatch / recomputeV2Batch 在 pending 归零、
 * 批次进入 completed/partial_failed 时调用 schedule()。
 * 收件人：批次 created_by（下发人工号），复用 alert.js 的 DimAlert。
 * 幂等：notify_state 条件更新 claim，重复回执/重算不会重复发。
 * 约束：通知失败只记录状态，绝不影响批次完成。
 */

const config = require('../../config');
const { DimAlert } = require('../export_service/alert');
const log = require('../utils/logger').createLogger('ai_ops_notify');

let pool = null;

function init(dbPool) {
    pool = dbPool;
}

function schedule(batchId, summary) {
    if (!batchId) return;
    setImmediate(() => {
        maybeNotify(batchId, summary).catch(err => {
            log.error(`[AI-Ops] 通知异常 #${batchId}: ${err.message}`);
        });
    });
}

async function maybeNotify(batchId, summary) {
    if (!pool) return;
    const alertCfg = config.loadAlertConfig();
    if (!alertCfg || !alertCfg.enabled) return;
    const mod = (alertCfg.modules && alertCfg.modules.ai_ops) || {};
    if (mod.enabled === false) return;

    const [rows] = await pool.query(
        `SELECT b.id, b.result_id, b.created_by, b.notify_requested, b.notify_state,
                r.id AS result_pk, r.env_name, r.cluster_ip
           FROM ops_review_batch b
           LEFT JOIN testclaw_results_new r ON r.result_id = b.result_id
          WHERE b.id = ?`,
        [batchId]
    );
    if (!rows.length) return;
    const batch = rows[0];
    if (Number(batch.notify_requested) !== 1 || batch.notify_state) return;

    if (!batch.created_by) {
        await markState(batchId, 'failed', 'NO_DISPATCHER');
        return;
    }

    // claim：并发重算时只有一个人能发
    const [claim] = await pool.query(
        `UPDATE ops_review_batch SET notify_state = 'sending'
          WHERE id = ? AND notify_requested = 1 AND notify_state IS NULL`,
        [batchId]
    );
    if (!claim || !claim.affectedRows) return;

    const status = summary && summary.status ? String(summary.status) : '';
    const total = Number(summary && summary.total) || 0;
    const done = Number(summary && summary.done) || 0;
    const failed = Number(summary && summary.failed) || 0;
    const base = String((config.loadShenmaConfig() || {}).ops_platform_base_url || '').replace(/\/+$/, '');
    // 详情页 ?id= 用的是 testclaw_results_new 自增主键；result_id 是 task_ 开头的业务号，直接传会 404
    const detailId = batch.result_pk != null ? batch.result_pk : batch.result_id;
    const batchQuery = batch.id ? `&batch=${encodeURIComponent(batch.id)}` : '';
    const message = [
        '【AI 运维处理完成】',
        `环境：${batch.env_name || '未知环境'}（${batch.cluster_ip || '-'}）`,
        `巡检记录：#${detailId}  批次：#${batch.id}`,
        `结果：完成 ${done} / 失败 ${failed} / 总计 ${total}${status ? `（${status}）` : ''}`,
    ].join('\n') + (base ? `\n查看：${base}/#testclaw-detail?id=${encodeURIComponent(detailId)}${batchQuery}` : '');

    try {
        await new DimAlert().sendToUser(String(batch.created_by), message);
        await markState(batchId, 'sent', null);
        log.info(`[AI-Ops] 批次 #${batchId} 已通知 ${batch.created_by}`);
    } catch (err) {
        await markState(batchId, 'failed', err.message);
        log.warn(`[AI-Ops] 批次 #${batchId} 通知失败: ${err.message}`);
    }
}

async function markState(batchId, state, error) {
    try {
        await pool.query(
            `UPDATE ops_review_batch
                SET notify_state = ?, notify_error = ?,
                    notified_at = CASE WHEN ? = 'sent' THEN NOW() ELSE notified_at END
              WHERE id = ?`,
            [state, error ? String(error).slice(0, 500) : null, state, batchId]
        );
    } catch (err) {
        log.warn(`[AI-Ops] 回写通知状态失败 #${batchId}: ${err.message}`);
    }
}

module.exports = {
    init,
    schedule,
    maybeNotify,
};
