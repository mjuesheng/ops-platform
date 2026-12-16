-- 报告表增加 content_type 字段，支持区分 HTML 报告和图片截图
-- 安全 ALTER：先检查列是否存在再添加

SET @col_exists = 0;
SELECT COUNT(*) INTO @col_exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'report_info' AND COLUMN_NAME = 'content_type';

SET @sql = IF(@col_exists = 0, 'ALTER TABLE `report_info` ADD COLUMN `content_type` VARCHAR(64) DEFAULT ''text/html'' COMMENT ''内容类型: text/html, image/png 等''', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
