-- 失败分析页手动构建同步任务
-- 任务状态以 job_id 持久化，页面轮询时按操作者和产品范围读取。
CREATE TABLE IF NOT EXISTS `pipeline_sync_job` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `job_id` CHAR(36) NOT NULL,
  `runner_id` CHAR(36) NOT NULL,
  `product_code` VARCHAR(64) NULL,
  `actor_id` VARCHAR(128) NOT NULL,
  `pipeline_ids_json` LONGTEXT NOT NULL,
  `status` VARCHAR(16) NOT NULL DEFAULT 'queued' COMMENT 'queued/running/succeeded/failed',
  `total` INT NOT NULL DEFAULT 0,
  `done` INT NOT NULL DEFAULT 0,
  `current_pipeline_id` VARCHAR(128) NULL,
  `current_index` INT NOT NULL DEFAULT 0,
  `errors_json` LONGTEXT NULL,
  `synced_json` LONGTEXT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `started_at` DATETIME NULL,
  `finished_at` DATETIME NULL,
  `heartbeat_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_pipeline_sync_job_id` (`job_id`),
  KEY `idx_pipeline_sync_job_runner` (`runner_id`, `status`, `heartbeat_at`),
  KEY `idx_pipeline_sync_job_actor` (`actor_id`, `product_code`, `created_at`),
  KEY `idx_pipeline_sync_job_status` (`status`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='失败分析页手动构建同步任务状态';
