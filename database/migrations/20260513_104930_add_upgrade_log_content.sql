-- 添加升级日志字段
SET @exists = 0;
SELECT COUNT(*) INTO @exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'upgrade_record' AND COLUMN_NAME = 'log_content';
SET @sql = IF(@exists = 0, 'ALTER TABLE `upgrade_record` ADD COLUMN `log_content` LONGTEXT COLLATE utf8mb4_unicode_ci COMMENT ''升级执行日志'' AFTER `error_msg`', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;