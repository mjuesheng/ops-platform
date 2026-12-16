-- 新增 upgrade_record 表的发起人字段
-- 用于记录通过 IDTrust 登录的用户信息，方便升级通知定位通知人

-- 安全 ALTER：先检查表和列是否存在，避免建表脚本尚未执行时报错
SET @table_exists = 0;
SELECT COUNT(*) INTO @table_exists FROM INFORMATION_SCHEMA.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'upgrade_record';

SET @exists1 = 0;
SET @exists2 = 0;
SELECT COUNT(*) INTO @exists1 FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'upgrade_record' AND COLUMN_NAME = 'initiator_username';
SELECT COUNT(*) INTO @exists2 FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'upgrade_record' AND COLUMN_NAME = 'initiator_name';

SET @sql1 = IF(@table_exists > 0 AND @exists1 = 0, 'ALTER TABLE `upgrade_record` ADD COLUMN `initiator_username` VARCHAR(64) DEFAULT NULL COMMENT ''发起升级的用户工号（IDTrust userid）''', 'SELECT 1');
SET @sql2 = IF(@table_exists > 0 AND @exists2 = 0, 'ALTER TABLE `upgrade_record` ADD COLUMN `initiator_name` VARCHAR(128) DEFAULT NULL COMMENT ''发起升级的用户姓名（IDTrust username）''', 'SELECT 1');
PREPARE stmt1 FROM @sql1;
EXECUTE stmt1;
DEALLOCATE PREPARE stmt1;
PREPARE stmt2 FROM @sql2;
EXECUTE stmt2;
DEALLOCATE PREPARE stmt2;
