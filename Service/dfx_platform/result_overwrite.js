/**
 * “覆盖原记录”的硬清理。
 *
 * 语义：覆盖 = 这次巡检任务的**结果和全部审核链路**都作废，只保留外部
 * 已提交的问题单（issue_info / gitlab_issues）和审计事件。新一轮巡检跑完
 * 重新生成异常、问题项、审核、批次。
 *
 * 不保留（删除）：
 *   ops_action_receipt / ops_anomaly_action / ops_anomaly_artifact /
 *   ops_anomaly_item / ops_anomaly_review / ops_anomaly_correction /
 *   ops_review_batch / anomaly_experience_draft / anomaly_feedback_event /
 *   ops_ai_action / testclaw_anomaly_machine_snapshot / testclaw_anomalies
 *
 * 保留：
 *   testclaw_results_new（重置后复用）、issue_info、gitlab_issues、
 *   ops_run_event、weekly_plan_issue
 */

const DELETE_STEPS = [
    // 回执的 action_id 是 ops_ai_action.id（unix uuid），不是 ops_anomaly_action.id
    [`DELETE FROM ops_action_receipt
       WHERE action_id IN (
         SELECT id FROM ops_ai_action
          WHERE anomaly_id IN (SELECT id FROM testclaw_anomalies WHERE result_id = ?))`, 'receipts'],
    [`DELETE FROM ops_anomaly_action
       WHERE item_id IN (SELECT id FROM ops_anomaly_item WHERE result_id = ?)`, 'actions'],
    // 产物的 result_id 允许为空（调用方没传），按异常 id 兜底一并删
    [`DELETE FROM ops_anomaly_artifact
       WHERE anomaly_id IN (SELECT id FROM testclaw_anomalies WHERE result_id = ?)
          OR result_id = ?`, 'artifacts', 2],
    ['DELETE FROM ops_anomaly_item WHERE result_id = ?', 'items'],
    ['DELETE FROM ops_anomaly_review WHERE result_id = ?', 'reviews'],
    ['DELETE FROM ops_anomaly_correction WHERE result_id = ?', 'corrections'],
    ['DELETE FROM ops_review_batch WHERE result_id = ?', 'batches'],
    [`DELETE FROM anomaly_experience_draft
       WHERE anomaly_id IN (SELECT id FROM testclaw_anomalies WHERE result_id = ?)
          OR result_id = ?`, 'experience_drafts', 2],
    [`DELETE FROM anomaly_feedback_event
       WHERE anomaly_id IN (SELECT id FROM testclaw_anomalies WHERE result_id = ?)`, 'feedback_events'],
    [`DELETE FROM ops_ai_action
       WHERE anomaly_id IN (SELECT id FROM testclaw_anomalies WHERE result_id = ?)`, 'ai_actions'],
    [`DELETE FROM testclaw_anomaly_machine_snapshot
       WHERE original_anomaly_id IN (SELECT id FROM testclaw_anomalies WHERE result_id = ?)
          OR result_id = ?`, 'snapshots', 2],
    ['DELETE FROM testclaw_anomalies WHERE result_id = ?', 'anomalies'],
];

async function clearResultWorkflow(conn, resultId) {
    const deleted = {};
    for (const [sql, key, repeat = 1] of DELETE_STEPS) {
        const [r] = await conn.query(sql, new Array(repeat).fill(resultId));
        deleted[key] = r.affectedRows;
    }
    return deleted;
}

/**
 * 覆盖前检查：审核批次已投递/执行中，或动作/AI 任务正在跑时拒绝覆盖，
 * 避免把人家正在执行的东西抽走。
 */
async function hasActiveWork(conn, resultId) {
    const [[b]] = await conn.query(
        `SELECT COUNT(*) c FROM ops_review_batch
          WHERE result_id = ? AND status IN ('processing','dispatched')`,
        [resultId]);
    const [[a]] = await conn.query(
        `SELECT COUNT(*) c
           FROM ops_anomaly_action ac
           JOIN ops_anomaly_item i ON i.id = ac.item_id
          WHERE i.result_id = ? AND ac.state = 'running'`,
        [resultId]);
    const [[ai]] = await conn.query(
        `SELECT COUNT(*) c
           FROM ops_ai_action ai
           JOIN testclaw_anomalies an ON an.id = ai.anomaly_id
          WHERE an.result_id = ? AND ai.status IN ('claimed','running','leased')`,
        [resultId]);
    return { batches: b.c, actions: a.c, ai_actions: ai.c };
}

module.exports = { clearResultWorkflow, hasActiveWork, DELETE_STEPS };
