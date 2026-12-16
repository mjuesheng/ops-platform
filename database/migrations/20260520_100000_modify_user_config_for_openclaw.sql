-- 用户AI配置表：按工号存储OpenClaw凭据，供定时任务使用

-- 安全 DROP INDEX：先检查索引是否存在
SET @idx_exists = 0;
SELECT COUNT(*) INTO @idx_exists FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_config' AND INDEX_NAME = 'uk_config_key';

SET @drop_idx = IF(@idx_exists > 0, 'DROP INDEX uk_config_key ON user_config', 'SELECT 1');
PREPARE stmt FROM @drop_idx;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 安全 ALTER：检查列是否存在再添加
SET @col_employee_id_exists = 0;
SET @col_employee_name_exists = 0;
SELECT COUNT(*) INTO @col_employee_id_exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_config' AND COLUMN_NAME = 'employee_id';
SELECT COUNT(*) INTO @col_employee_name_exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_config' AND COLUMN_NAME = 'employee_name';

SET @sql1 = IF(@col_employee_id_exists = 0, 'ALTER TABLE user_config ADD COLUMN employee_id VARCHAR(32) NOT NULL COMMENT ''工号（唯一索引）'' AFTER config_key', 'SELECT 1');
PREPARE stmt1 FROM @sql1;
EXECUTE stmt1;
DEALLOCATE PREPARE stmt1;

SET @sql2 = IF(@col_employee_name_exists = 0, 'ALTER TABLE user_config ADD COLUMN employee_name VARCHAR(64) COMMENT ''姓名'' AFTER employee_id', 'SELECT 1');
PREPARE stmt2 FROM @sql2;
EXECUTE stmt2;
DEALLOCATE PREPARE stmt2;

-- 安全 ADD UNIQUE INDEX：检查索引是否存在
SET @uk_employee_exists = 0;
SELECT COUNT(*) INTO @uk_employee_exists FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_config' AND INDEX_NAME = 'idx_employee_id';

SET @add_idx = IF(@uk_employee_exists = 0, 'ALTER TABLE user_config ADD UNIQUE INDEX idx_employee_id (employee_id)', 'SELECT 1');
PREPARE stmt3 FROM @add_idx;
EXECUTE stmt3;
DEALLOCATE PREPARE stmt3;

-- 安全 MODIFY：直接执行（MODIFY 不会因列已存在而失败）
ALTER TABLE user_config MODIFY COLUMN config_key VARCHAR(64) NOT NULL COMMENT '保留字段（用途变更）';

-- 清空旧数据
DELETE FROM user_config;
