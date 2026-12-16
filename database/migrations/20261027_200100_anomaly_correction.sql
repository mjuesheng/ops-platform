-- 纠正：对「已经定性」的异常（verdict 不是 pending）人工推翻并给出下一步动作。
--
-- 为什么不复用 ops_anomaly_review：
--   那张表的语义是「AI 给了趋向、等人裁决是否成立」，status 只有
--   pending/approved/rejected/superseded。纠正的语义是「机器已经定了，
--   人不同意，要求重查」，起点、状态机、列表口径都不同。混进来会让
--   「待审队列」和「待处理纠错」互相污染，也会让 ensureReviewRow 的
--   already_processed 判断出现歧义。
--
-- 链路与驳回完全一致：人给指示 → 下发到会话 → 执行机重查 → rediagnosed 回执
-- → 写回异常本身。所以字段形态刻意对齐 review 表，回执侧可以共用一套定位逻辑。

CREATE TABLE IF NOT EXISTS `ops_anomaly_correction` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `result_id` VARCHAR(64) NOT NULL COMMENT '所属巡检结果',
    `anomaly_id` BIGINT UNSIGNED NOT NULL COMMENT '被纠正的异常',
    `verdict_snapshot` VARCHAR(32) NULL COMMENT '纠正时的机器判定（历史留痕）',
    `disposition_snapshot` VARCHAR(32) NULL COMMENT '纠正时的定性趋向（历史留痕）',
    `reason` TEXT NULL COMMENT '人认为哪里判错了',
    `next_action` VARCHAR(32) NOT NULL COMMENT '要求的下一步动作（枚举，见 review_action.js）',
    `next_action_note` VARCHAR(512) NULL COMMENT '补充说明',
    `target_disposition` VARCHAR(32) NULL COMMENT 'change_disposition 的目标趋向',
    `target_verdict` VARCHAR(32) NULL COMMENT 'change_verdict 的目标判定',
    `status` VARCHAR(16) NOT NULL DEFAULT 'pending'
        COMMENT 'pending=待下达 / dispatched=已下达 / resolved=已修正 / dismissed=人撤回',
    `processing_state` VARCHAR(16) NOT NULL DEFAULT 'pending'
        COMMENT '与审核行同义：pending/processing/done/failed/not_required',
    `created_by` VARCHAR(64) NULL,
    `dispatched_at` DATETIME NULL,
    `resolved_at` DATETIME NULL,
    `result_summary` TEXT NULL COMMENT '执行机回执正文（重查说明）',
    `process_error` VARCHAR(512) NULL,
    `delivery_status` VARCHAR(16) NULL COMMENT 'delivered / failed',
    `delivery_error` VARCHAR(512) NULL,
    `codex_thread_id` VARCHAR(128) NULL,
    `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    KEY `idx_result` (`result_id`),
    KEY `idx_anomaly` (`anomaly_id`),
    KEY `idx_status` (`result_id`, `status`),
    KEY `idx_processing` (`result_id`, `processing_state`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='异常纠正（人工推翻机器判定）';
