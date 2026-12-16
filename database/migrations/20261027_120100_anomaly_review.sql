-- 异常审核记录：谁审的、审到哪一步
--
-- 一行 = 一条异常的一次审核。会话只按"这次检查"建（见 testclaw_results_new.codex_thread_id），
-- 所以这里**不存会话 id**，用 result_id 反查即可。这样同一个会话能审多条异常，
-- 只换基础提示词指明"现在说的是第几条问题"。
--
-- 状态流转：
--   pending     AI 已给出趋向，等人在平台审核
--   approved    人批准 → 执行机 codex 据此提交（issue 草稿或经验草稿）
--   rejected    人驳回 → AI 回去重查，重新提审时**新开一行**
--   superseded  被新一次提审取代（旧行保留，审核历史不丢）
--
-- **没有 expires_at、没有自动清理**：会话由平台统一管理，不主动删就不会消失。
-- 之前那版 interaction_session 设计了 3 天过期 + 每日清理，语义是错的，已废弃。

CREATE TABLE IF NOT EXISTS `ops_anomaly_review` (
    `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `result_id`         VARCHAR(64)  NOT NULL COMMENT '所属巡检结果，用于反查 codex_thread_id',
    `anomaly_id`        BIGINT UNSIGNED NOT NULL COMMENT '→ testclaw_anomalies.id',
    `disposition`       VARCHAR(32)  NOT NULL COMMENT '提交审核时的趋向快照（防止后续被改）',
    `confidence`        VARCHAR(16)  NULL COMMENT '提交审核时的可信度快照',
    `evidence_snapshot` JSON         NULL COMMENT '提交审核时的证据链快照',
    `diagnosis_snapshot` TEXT        NULL COMMENT '提交审核时的诊断摘要快照',
    `prompt_used`       TEXT         NULL COMMENT '指明"这是第几条问题"的基础提示词',
    `status`            VARCHAR(16)  NOT NULL DEFAULT 'pending'
        COMMENT 'pending/approved/rejected/superseded',
    `decided_by`        VARCHAR(64)  NULL COMMENT '审批人工号',
    `decided_at`        DATETIME     NULL,
    `decision_note`     TEXT         NULL COMMENT '人的意见（驳回原因等）',
    `created_at`        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `update_time`       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    KEY `idx_review_result` (`result_id`, `status`),
    KEY `idx_review_anomaly` (`anomaly_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  COMMENT='异常定性趋向的人工审核记录。一行=一条异常的一次审核；会话按检查结果复用，不在这里存';
