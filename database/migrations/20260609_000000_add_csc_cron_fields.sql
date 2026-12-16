-- 添加 CSC 定时巡检字段
-- 安全 ALTER：先检查列是否存在再添加

SET @col1_exists = 0;
SET @col2_exists = 0;
SET @col3_exists = 0;
SET @col4_exists = 0;
SELECT COUNT(*) INTO @col1_exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'env_info' AND COLUMN_NAME = 'csc_stability_enabled';
SELECT COUNT(*) INTO @col2_exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'env_info' AND COLUMN_NAME = 'csc_reliability_enabled';
SELECT COUNT(*) INTO @col3_exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'env_info' AND COLUMN_NAME = 'csc_stability_cron';
SELECT COUNT(*) INTO @col4_exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'env_info' AND COLUMN_NAME = 'csc_reliability_cron';

SET @sql1 = IF(@col1_exists = 0, 'ALTER TABLE `env_info` ADD COLUMN `csc_stability_enabled` tinyint(1) NOT NULL DEFAULT 0 COMMENT ''是否启用CSC稳定性运维: 0否 1是'' AFTER `testclaw_reliability_cron`', 'SELECT 1');
SET @sql2 = IF(@col2_exists = 0, 'ALTER TABLE `env_info` ADD COLUMN `csc_reliability_enabled` tinyint(1) NOT NULL DEFAULT 0 COMMENT ''是否启用CSC可靠性运维: 0否 1是'' AFTER `csc_stability_enabled`', 'SELECT 1');
SET @sql3 = IF(@col3_exists = 0, 'ALTER TABLE `env_info` ADD COLUMN `csc_stability_cron` varchar(64) DEFAULT NULL COMMENT ''CSC稳定性运维自定义cron，NULL使用全局'' AFTER `csc_reliability_enabled`', 'SELECT 1');
SET @sql4 = IF(@col4_exists = 0, 'ALTER TABLE `env_info` ADD COLUMN `csc_reliability_cron` varchar(64) DEFAULT NULL COMMENT ''CSC可靠性运维自定义cron，NULL使用全局'' AFTER `csc_stability_cron`', 'SELECT 1');

PREPARE stmt1 FROM @sql1;
EXECUTE stmt1;
DEALLOCATE PREPARE stmt1;
PREPARE stmt2 FROM @sql2;
EXECUTE stmt2;
DEALLOCATE PREPARE stmt2;
PREPARE stmt3 FROM @sql3;
EXECUTE stmt3;
DEALLOCATE PREPARE stmt3;
PREPARE stmt4 FROM @sql4;
EXECUTE stmt4;
DEALLOCATE PREPARE stmt4;
