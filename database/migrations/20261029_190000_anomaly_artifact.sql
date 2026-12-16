-- 异常产物表：执行机交回的 issue / 经验草稿，等人提交
--
-- 背景：回执里 `kind=issue` 原先只把 markdown 塞进 `ops_anomaly_review.result_summary`，
-- 前端当纯文本渲染，没有提交按钮；`kind=experience_draft` 更彻底，它的正文
-- **进不了** `anomaly_experience_draft`（那张表只由平台侧 AI 生成写入）。
-- 结果是"执行机把草稿交回来了，然后它就停在文本里"，没有任何出口。
--
-- 本表把产物当成一等对象：一条回执 → 一条 artifact，status=proposed，
-- 人在页面上决定「提交到 GitLab / 采纳为经验 / 丢弃」。提交成功后写回
-- `testclaw_anomalies.issue_url / experience_id`，由 lifecycle.close() 闭环。
--
-- 为什么必须人工：issue 进 GitLab、经验进仓库都不可逆。这次重设计的核心
-- 诉求是"每个产物有确定下一步和负责人"，把人放在这个不可逆环节上，
-- 同时保证页面上永远有那个按钮。
--
-- 幂等：`uk_receipt` 保证同一条回执（执行机生成的 uuid）不会建两次产物；
-- 执行机重试是常态，没有这个唯一键就会出现两份一样的草稿等人提交。

SET @db := DATABASE();

SET @s := (SELECT IF(
    EXISTS(SELECT 1 FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'ops_anomaly_artifact'),
    'DO 0',
    "CREATE TABLE `ops_anomaly_artifact` (
        `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
        `anomaly_id` BIGINT NOT NULL COMMENT '所属异常',
        `result_id` VARCHAR(64) NULL COMMENT '冗余，便于按环境查询',
        `batch_id` BIGINT NULL COMMENT '来自哪个批次（审计）',
        `review_id` BIGINT NULL COMMENT '来自哪条审核行',
        `correction_id` BIGINT NULL COMMENT '来自哪条纠正行',
        `receipt_id` VARCHAR(64) NULL COMMENT '执行机回执 uuid，用于幂等',
        `kind` VARCHAR(24) NOT NULL COMMENT 'issue / experience',
        `status` VARCHAR(16) NOT NULL DEFAULT 'proposed'
            COMMENT 'proposed/submitted/published/discarded/failed',
        `payload_json` JSON NOT NULL COMMENT 'envelope.payload：title/body_md/labels/repo…',
        `envelope_json` JSON NULL COMMENT '整个信封，审计用（谁、何时、acted、diverged）',
        `submitted_by` VARCHAR(64) NULL,
        `submitted_at` DATETIME NULL,
        `external_url` VARCHAR(512) NULL COMMENT 'issue web_url 或经验 id',
        `error_text` TEXT NULL COMMENT '提交失败原因',
        `create_time` DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY `uk_receipt` (`receipt_id`),
        KEY `idx_artifact_anomaly` (`anomaly_id`, `kind`, `status`),
        KEY `idx_artifact_batch` (`batch_id`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='异常产物：执行机交回、等人提交的草稿'"));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 审核行 / 纠正行记录最近一次回执信封与发散信号。
-- `diverged` 两列已由 20261029_183000 加上，这里只补 receipt_json。
SET @s := (SELECT IF(
    EXISTS(SELECT 1 FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'ops_anomaly_review'
              AND COLUMN_NAME = 'receipt_json'),
    'DO 0',
    "ALTER TABLE `ops_anomaly_review`
        ADD COLUMN `receipt_json` JSON NULL COMMENT '最近一次回执信封（审计）'"));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @s := (SELECT IF(
    EXISTS(SELECT 1 FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'ops_anomaly_correction'
              AND COLUMN_NAME = 'receipt_json'),
    'DO 0',
    "ALTER TABLE `ops_anomaly_correction`
        ADD COLUMN `receipt_json` JSON NULL COMMENT '最近一次回执信封（审计）'"));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;
