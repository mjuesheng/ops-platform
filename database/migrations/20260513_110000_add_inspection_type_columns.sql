-- 添加 inspection_item_types 缺失的列
-- 兼容已存在的数据库（使用条件判断避免重复添加）

-- type 列
SET @exists = 0;
SELECT COUNT(*) INTO @exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inspection_item_types' AND COLUMN_NAME = 'type';
SET @sql = IF(@exists = 0,
  'ALTER TABLE `inspection_item_types` ADD COLUMN `type` varchar(16) DEFAULT ''builtin'' COMMENT ''类型: builtin/script/custom'' AFTER `category`',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- script_path 列
SET @exists = 0;
SELECT COUNT(*) INTO @exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inspection_item_types' AND COLUMN_NAME = 'script_path';
SET @sql = IF(@exists = 0,
  'ALTER TABLE `inspection_item_types` ADD COLUMN `script_path` varchar(512) DEFAULT NULL COMMENT ''脚本路径'' AFTER `type`',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- script_params 列
SET @exists = 0;
SELECT COUNT(*) INTO @exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inspection_item_types' AND COLUMN_NAME = 'script_params';
SET @sql = IF(@exists = 0,
  'ALTER TABLE `inspection_item_types` ADD COLUMN `script_params` text DEFAULT NULL COMMENT ''脚本参数模板'' AFTER `script_path`',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;