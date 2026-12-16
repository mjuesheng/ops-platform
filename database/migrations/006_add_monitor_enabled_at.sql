-- 添加监控启用时间字段
ALTER TABLE `env_info`
  ADD COLUMN `monitor_enabled_at` DATETIME DEFAULT NULL COMMENT '监控启用时间（重新启用时更新）' AFTER `monitor_enabled`;
