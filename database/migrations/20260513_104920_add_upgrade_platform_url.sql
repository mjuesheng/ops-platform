-- 升级记录表增加 platform_url 字段
SET @exists = 0;
SELECT COUNT(*) INTO @exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'upgrade_record' AND COLUMN_NAME = 'platform_url';
SET @sql = IF(@exists = 0, 'ALTER TABLE `upgrade_record` ADD COLUMN `platform_url` varchar(256) DEFAULT NULL COMMENT ''HCI平台URL'' AFTER `password`', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;