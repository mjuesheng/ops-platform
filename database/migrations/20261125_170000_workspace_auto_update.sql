-- 每个用户可按「自己的执行机 + 工作区」配置能力自动更新。
-- 后台任务按间隔把模板能力组同步到该执行机；与调试模式互斥。
ALTER TABLE `ops_workspace_agent_runtime`
  ADD COLUMN `auto_update_enabled` TINYINT(1) NOT NULL DEFAULT 0
      COMMENT '是否定时把模板能力同步到这台执行机'
      AFTER `last_init_at`,
  ADD COLUMN `auto_update_interval_hours` INT NOT NULL DEFAULT 24
      COMMENT '自动更新间隔（小时，1-168）'
      AFTER `auto_update_enabled`,
  ADD COLUMN `auto_update_last_at` DATETIME NULL
      COMMENT '上次自动更新尝试时间'
      AFTER `auto_update_interval_hours`,
  ADD COLUMN `auto_update_last_status` VARCHAR(32) NULL
      COMMENT 'ok/failed/skipped_debug/skipped_debug_unknown/skipped_no_credential'
      AFTER `auto_update_last_at`,
  ADD COLUMN `auto_update_last_error` VARCHAR(1024) NULL
      COMMENT '上次失败/跳过原因'
      AFTER `auto_update_last_status`,
  ADD KEY `idx_war_auto` (`auto_update_enabled`, `auto_update_last_at`);
