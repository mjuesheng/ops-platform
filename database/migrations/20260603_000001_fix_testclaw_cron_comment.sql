-- 修正 testclaw cron 字段注释：NULL 语义已废弃，"恢复默认"直接写入默认值
-- 安全 MODIFY：先检查列是否存在

SET @col1_exists = 0;
SET @col2_exists = 0;
SELECT COUNT(*) INTO @col1_exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'env_info' AND COLUMN_NAME = 'testclaw_stability_cron';
SELECT COUNT(*) INTO @col2_exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'env_info' AND COLUMN_NAME = 'testclaw_reliability_cron';

SET @sql1 = IF(@col1_exists > 0, 'ALTER TABLE env_info MODIFY COLUMN testclaw_stability_cron varchar(64) DEFAULT NULL COMMENT ''TestClaw稳定性运维cron表达式，未配置时使用默认值''', 'SELECT 1');
SET @sql2 = IF(@col2_exists > 0, 'ALTER TABLE env_info MODIFY COLUMN testclaw_reliability_cron varchar(64) DEFAULT NULL COMMENT ''TestClaw可靠性运维cron表达式，未配置时使用默认值''', 'SELECT 1');

PREPARE stmt1 FROM @sql1;
EXECUTE stmt1;
DEALLOCATE PREPARE stmt1;
PREPARE stmt2 FROM @sql2;
EXECUTE stmt2;
DEALLOCATE PREPARE stmt2;
