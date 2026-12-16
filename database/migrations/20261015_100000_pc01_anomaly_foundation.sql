-- P-C / S01-S03 基础：异常稳定关联与机器快照
--
-- 背景：旧接收对 anomalies 纯 INSERT，报告重传会产生重复行；无规范键、无机器版本、
--   无法区分历史别名与当前条目。本迁移只加**可空字段与新增表**（M03 阶段语义）：
--   不建 UUID 唯一键、不改既有数据，为后续回填（M04）与新接收（M05）留位。
--
-- 幂等：迁移锁保证只跑一次；重复列错误由 migrate.js 吞掉（Duplicate column name）。
--   注意：不使用 DELIMITER/存储过程——migrate.js 以 conn.query(整文件) 执行，
--   DELIMITER 是 mysql 客户端指令，非 SQL，会导致语法错误。

-- 1) testclaw_results_new 新增运行/协议/完整性字段
ALTER TABLE `testclaw_results_new` ADD COLUMN `source_task_id` VARCHAR(64) NULL COMMENT '来源任务标识';
ALTER TABLE `testclaw_results_new` ADD COLUMN `source_run_id` VARCHAR(128) NULL COMMENT '来源运行标识（run 生命周期主键）';
ALTER TABLE `testclaw_results_new` ADD COLUMN `machine_revision` BIGINT NOT NULL DEFAULT 0 COMMENT '机器结果版本';
ALTER TABLE `testclaw_results_new` ADD COLUMN `report_protocol_version` VARCHAR(16) NOT NULL DEFAULT 'legacy' COMMENT '报告协议版本：legacy/v2';
ALTER TABLE `testclaw_results_new` ADD COLUMN `source_report_revision` BIGINT NOT NULL DEFAULT 0 COMMENT '来源报告修订号';
ALTER TABLE `testclaw_results_new` ADD COLUMN `report_hash` CHAR(64) NULL COMMENT '业务报告哈希（含条目/状态/窗口/环境/知识版本）';
ALTER TABLE `testclaw_results_new` ADD COLUMN `experience_revision` VARCHAR(80) NULL COMMENT '本次使用的知识版本';
ALTER TABLE `testclaw_results_new` ADD COLUMN `check_completeness` VARCHAR(16) NOT NULL DEFAULT 'unknown' COMMENT 'complete/partial/interrupted/unknown';
ALTER TABLE `testclaw_results_new` ADD COLUMN `completion_source` VARCHAR(32) NULL COMMENT '完成来源：skill/ui/manual/legacy';
