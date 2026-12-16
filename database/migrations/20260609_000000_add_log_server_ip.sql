-- 新增 log_server_ip 字段，存储 HCI 环境的日志服务器 IP
-- 安全 ALTER：先检查列是否存在再添加

SET @col_exists = 0;
SELECT COUNT(*) INTO @col_exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'env_info' AND COLUMN_NAME = 'log_server_ip';

SET @sql = IF(@col_exists = 0, 'ALTER TABLE `env_info` ADD COLUMN `log_server_ip` varchar(64) DEFAULT NULL COMMENT ''日志服务器IP'' AFTER `testclaw_reliability_cron`', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
