-- 审核按"环境整批"流转，不按单条流转。
--
-- 为什么：一个人管 10 套环境、每套 15 条待确认，单条下发要排队、人在会话里
-- 逐条等，根本干不完。改成人工审完一个环境后一次性下发整批，执行机连续处理，
-- 处理结果按动作回执交回来，平台只存状态与产出。
--
-- 为什么要单独一张表而不是塞进 ops_anomaly_review：
--   批次是一等对象——它有进度（total/done/failed）、有投递（thread/delivery）、
--   有完成态。挂在单条审核行上就又要靠聚合去算，且多条批次无法并存。

CREATE TABLE IF NOT EXISTS `ops_review_batch` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `result_id` VARCHAR(128) NOT NULL COMMENT '所属巡检结果；一个环境一次检查对应一个 result_id',
  `batch_no` INT NOT NULL DEFAULT 1 COMMENT '该结果下第几次下发，从 1 起',
  `status` VARCHAR(24) NOT NULL DEFAULT 'pending'
      COMMENT 'pending 待下发 / processing AI 处理中 / completed 全部完成 / partial_failed 部分失败 / cancelled 已取消',
  `total` INT NOT NULL DEFAULT 0 COMMENT '本批条目数（快照，下发时确定）',
  `done_count` INT NOT NULL DEFAULT 0 COMMENT '已回执成功的条目数',
  `failed_count` INT NOT NULL DEFAULT 0 COMMENT '已回执失败或明确失败的条目数',
  `prompt_used` TEXT NULL COMMENT '发给 AI 的整批提示词（可追溯当时要求了什么）',
  `codex_thread_id` VARCHAR(128) NULL COMMENT '投递到的会话；下发时取结果的 codex_thread_id',
  `delivery_status` VARCHAR(16) NULL COMMENT 'null 未投递 / delivered / failed',
  `delivery_error` VARCHAR(512) NULL,
  `dispatched_at` DATETIME NULL,
  `finished_at` DATETIME NULL,
  `created_by` VARCHAR(64) NULL COMMENT '下发人',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_result` (`result_id`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  COMMENT='审核批次：一个环境一次下发';

-- 审核行加处理状态。
--
-- 为什么要和审核 status 分开：status 是"人对趋向的裁决"（pending/approved/
-- rejected/superseded），processing_state 是"裁决之后执行机处理到哪一步"。
-- 混在一起会出现"已通过但还没处理"无法表达的问题，也会让重复入库判断出错。
ALTER TABLE `ops_anomaly_review`
  ADD COLUMN `processing_state` VARCHAR(16) NOT NULL DEFAULT 'not_required'
      COMMENT 'not_required 无可执行动作(被驳回或未裁决) / pending 待下发 / processing AI 处理中 / done 已完成 / failed 处理失败',
  ADD COLUMN `batch_id` BIGINT NULL COMMENT '所属批次；未下发为 NULL',
  ADD COLUMN `processed_at` DATETIME NULL,
  ADD COLUMN `process_error` VARCHAR(512) NULL,
  ADD COLUMN `result_summary` TEXT NULL COMMENT '执行机回执摘要：经验草案路径/issue 链接/新趋向，供页面预览';

ALTER TABLE `ops_anomaly_review`
  ADD KEY `idx_batch` (`batch_id`),
  ADD KEY `idx_processing` (`result_id`, `processing_state`);

-- 已裁决的行回填：通过/驳回的没有待执行动作（旧语义只投递过一句话），
-- 一律 not_required，避免升级后页面把它们当成待处理。
UPDATE `ops_anomaly_review`
   SET `processing_state` = 'not_required'
 WHERE `status` IN ('approved', 'rejected', 'superseded');

ALTER TABLE `testclaw_results_new`
  MODIFY COLUMN `env_status` VARCHAR(32) DEFAULT 'unknown'
      COMMENT 'pending 查询中 / completed 已完成 / failed 失败 / timeout 超时 / running 执行中 / ai_processing 审核后 AI 处理中';
