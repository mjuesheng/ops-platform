-- 将 TestClaw cron 字段中的 NULL 值更新为默认值
-- NULL 语义不再使用，开启定时巡检的环境直接使用默认 cron
-- 安全写法：先检查列是否存在再 UPDATE，使用预处理语句避免列不存在时报错

-- 方式：用 mysql 的 prepare/execute 动态执行
-- 如果 testclaw_stability_enabled 列不存在则跳过
SET @col_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'env_info' AND COLUMN_NAME = 'testclaw_stability_enabled');

SET @sql1 = IF(@col_exists > 0,
    'UPDATE env_info SET testclaw_stability_cron = ''0 3 * * *'' WHERE testclaw_stability_enabled = 1 AND testclaw_stability_cron IS NULL',
    'SELECT 1');
PREPARE stmt1 FROM @sql1;
EXECUTE stmt1;
DEALLOCATE PREPARE stmt1;

SET @col_exists2 = (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'env_info' AND COLUMN_NAME = 'testclaw_reliability_enabled');

SET @sql2 = IF(@col_exists2 > 0,
    'UPDATE env_info SET testclaw_reliability_cron = ''0 3 * * *'' WHERE testclaw_reliability_enabled = 1 AND testclaw_reliability_cron IS NULL',
    'SELECT 1');
PREPARE stmt2 FROM @sql2;
EXECUTE stmt2;
DEALLOCATE PREPARE stmt2;
