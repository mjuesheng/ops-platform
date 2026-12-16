-- 经验共享方案 / 阶段 2：经验库写入任务表 + 执行机知识版本登记
--
-- 设计要点：
--  - 平台是经验增删改的**唯一写入汇聚点**；每次增删改落一条任务，由队列串行执行；
--  - 串行粒度 = target_file（同一文件串行、不同文件可并行）；全局 git 操作仍串行；
--  - idempotency_key 唯一 → 重复提交返回原任务，不产生第二个 commit。

CREATE TABLE IF NOT EXISTS `ops_experience_write_job` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `op` VARCHAR(16) NOT NULL COMMENT 'create/update/delete',
  `target_file` VARCHAR(512) NOT NULL COMMENT '经验文件相对路径（相对 experience_rel_path）',
  `payload_json` LONGTEXT NULL COMMENT '请求体（正文、分类、命中计数等）',
  `status` VARCHAR(16) NOT NULL DEFAULT 'queued' COMMENT 'queued/running/done/failed',
  `attempts` INT NOT NULL DEFAULT 0,
  `last_error` TEXT NULL,
  `conflict_files_json` TEXT NULL COMMENT 'rebase 冲突文件（失败时）',
  `requested_by` VARCHAR(128) NULL COMMENT '提交人',
  `request_channel` VARCHAR(24) NOT NULL DEFAULT 'ui' COMMENT 'ui/skill/api',
  `requested_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `started_at` DATETIME NULL,
  `finished_at` DATETIME NULL,
  `commit_sha` CHAR(40) NULL COMMENT '成功任务的 commit sha',
  `changed_files_json` TEXT NULL COMMENT '本任务实际改动的文件（含三处索引）',
  `idempotency_key` VARCHAR(191) NOT NULL COMMENT '唯一幂等键',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_experience_job_idem` (`idempotency_key`),
  KEY `idx_experience_job_status` (`status`, `requested_at`),
  KEY `idx_experience_job_file` (`target_file`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='经验库写入任务（文件级串行 + 幂等）';

-- 执行机知识版本：每个 target 当前使用的 commit sha（下发前比对用）
-- MySQL 不支持 ADD COLUMN IF NOT EXISTS，用 INFORMATION_SCHEMA 预检查保证可重复执行。
SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ops_skill_target'
    AND COLUMN_NAME = 'knowledge_revision'
);
SET @ddl := IF(@col_exists = 0,
  'ALTER TABLE `ops_skill_target` ADD COLUMN `knowledge_revision` CHAR(40) NULL COMMENT ''执行机当前工作副本 commit sha''',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col_exists := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ops_skill_target'
    AND COLUMN_NAME = 'knowledge_synced_at'
);
SET @ddl := IF(@col_exists = 0,
  'ALTER TABLE `ops_skill_target` ADD COLUMN `knowledge_synced_at` DATETIME NULL COMMENT ''最近一次同步成功时间''',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 经验同步动作的任务态：记录每个 target 的同步请求与结果（可诊断）
CREATE TABLE IF NOT EXISTS `ops_experience_sync_request` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `request_key` VARCHAR(191) NOT NULL COMMENT '幂等键 target:sha',
  `target_id` VARCHAR(128) NOT NULL,
  `target_sha` CHAR(40) NOT NULL COMMENT '要同步到的 commit',
  `action_id` VARCHAR(64) NULL COMMENT '对应的 ops_ai_action',
  `status` VARCHAR(24) NOT NULL DEFAULT 'pending' COMMENT 'pending/succeeded/failed/timeout',
  `phase` VARCHAR(24) NULL COMMENT 'fetch/checkout/probe 失败阶段',
  `error_detail` TEXT NULL,
  `attempts` INT NOT NULL DEFAULT 0,
  `requested_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `finished_at` DATETIME NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_experience_sync_key` (`request_key`),
  KEY `idx_experience_sync_target` (`target_id`, `requested_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='经验同步请求（下发前门禁的等待对象）';
