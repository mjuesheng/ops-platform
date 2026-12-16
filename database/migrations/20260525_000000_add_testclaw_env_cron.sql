-- TestClaw 定时巡检按环境独立配置 cron 表达式
-- 安全 ALTER：先检查列是否存在再添加

SET @col1_exists = 0;
SET @col2_exists = 0;
SELECT COUNT(*) INTO @col1_exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'env_info' AND COLUMN_NAME = 'testclaw_stability_cron';
SELECT COUNT(*) INTO @col2_exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'env_info' AND COLUMN_NAME = 'testclaw_reliability_cron';

SET @sql1 = IF(@col1_exists = 0, 'ALTER TABLE env_info ADD COLUMN testclaw_stability_cron VARCHAR(64) DEFAULT NULL COMMENT ''稳定性定时cron表达式，NULL表示使用全局配置''', 'SELECT 1');
SET @sql2 = IF(@col2_exists = 0, 'ALTER TABLE env_info ADD COLUMN testclaw_reliability_cron VARCHAR(64) DEFAULT NULL COMMENT ''可靠性定时cron表达式，NULL表示使用全局配置''', 'SELECT 1');

PREPARE stmt1 FROM @sql1;
EXECUTE stmt1;
DEALLOCATE PREPARE stmt1;
PREPARE stmt2 FROM @sql2;
EXECUTE stmt2;
DEALLOCATE PREPARE stmt2;
