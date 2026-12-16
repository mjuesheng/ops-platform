-- P-D / 7.9：run 生命周期投影列（复用 testclaw_results_new，不新增队列/表）
--   派发前事务持久 run_execution_id/execution_epoch；R03 claim 绑定 owner/输入 hash；
--   R01 run-status 投影 run_state/stage/序号/联系时间/进展时间。
-- 幂等：迁移锁保证只跑一次；重复列/索引错误由 migrate.js 吞掉（Duplicate column/key name）。

ALTER TABLE `testclaw_results_new` ADD COLUMN `run_execution_id` VARCHAR(64) NULL COMMENT 'run 稳定身份（派发前固定）';
ALTER TABLE `testclaw_results_new` ADD COLUMN `execution_epoch` INT NOT NULL DEFAULT 0 COMMENT '执行代次；失联核验不自动换 owner/epoch';
ALTER TABLE `testclaw_results_new` ADD COLUMN `target_id` VARCHAR(64) NULL COMMENT '执行目标（execution target）';
ALTER TABLE `testclaw_results_new` ADD COLUMN `run_claim_request_id` VARCHAR(64) NULL COMMENT 'R03 固定 claim_request_id（幂等）';
ALTER TABLE `testclaw_results_new` ADD COLUMN `run_owner_ref` VARCHAR(128) NULL COMMENT 'R03 owner 引用';
ALTER TABLE `testclaw_results_new` ADD COLUMN `run_input_hash` CHAR(64) NULL COMMENT 'R03 冻结输入 hash';
ALTER TABLE `testclaw_results_new` ADD COLUMN `run_state` VARCHAR(24) NULL COMMENT 'queued/running/checkpointing/interrupted/completed/failed/cancelled';
ALTER TABLE `testclaw_results_new` ADD COLUMN `stage` VARCHAR(32) NULL COMMENT '当前阶段（all_check/match/verify/diagnose/report…）';
ALTER TABLE `testclaw_results_new` ADD COLUMN `run_status_seq` BIGINT NOT NULL DEFAULT 0 COMMENT '已接受里程碑序号（投影，与 ops_run_event 同事务）';
ALTER TABLE `testclaw_results_new` ADD COLUMN `last_runtime_contact_at` DATETIME NULL COMMENT '最近宿主联系（heartbeat/里程碑当前观测）';
ALTER TABLE `testclaw_results_new` ADD COLUMN `last_progress_at` DATETIME NULL COMMENT '最近真实进展（阶段/有效产物变化）';
ALTER TABLE `testclaw_results_new` ADD COLUMN `run_deadline` DATETIME NULL COMMENT '全轮硬 deadline';
ALTER TABLE `testclaw_results_new` ADD COLUMN `stop_reason` VARCHAR(64) NULL;
ALTER TABLE `testclaw_results_new` ADD COLUMN `run_completion_source` VARCHAR(32) NULL;
ALTER TABLE `testclaw_results_new` ADD COLUMN `retry_of_run_id` VARCHAR(64) NULL COMMENT '封存后新现场检查关联的旧 run';
ALTER TABLE `testclaw_results_new` ADD COLUMN `recovery_state` VARCHAR(32) NULL COMMENT 'ok/needs_manual/storage_unavailable/owned/reconciling';
ALTER TABLE `testclaw_results_new` ADD UNIQUE KEY `uk_run_execution_id` (`run_execution_id`);

-- 追加式 run 事件表：唯一键 (run_execution_id, execution_epoch, status_seq)
-- 不与人工反馈混存；heartbeat 不写此表。
CREATE TABLE IF NOT EXISTS `ops_run_event` (
    `event_id` CHAR(36) NOT NULL COMMENT '事件主键',
    `result_id` VARCHAR(64) NULL COMMENT '关联 testclaw_results_new.result_id',
    `run_execution_id` VARCHAR(64) NOT NULL COMMENT 'run 身份',
    `execution_epoch` INT NOT NULL DEFAULT 0 COMMENT '执行代次',
    `status_seq` BIGINT NOT NULL COMMENT '里程碑序号（从 1 递增；heartbeat 不入此表）',
    `event_kind` VARCHAR(24) NOT NULL COMMENT 'accepted/stage_started/checkpoint/interrupted/finished',
    `event_hash` CHAR(64) NOT NULL COMMENT '正文规范 hash',
    `body` JSON NULL COMMENT 'R01 正文（脱敏）',
    `observed_at` DATETIME NULL COMMENT '执行端观测时间',
    `received_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '平台接收时间',
    PRIMARY KEY (`event_id`),
    UNIQUE KEY `uk_run_event_seq` (`run_execution_id`, `execution_epoch`, `status_seq`),
    KEY `idx_run_event_result` (`result_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='run 生命周期追加事件（P-D 7.9）';
