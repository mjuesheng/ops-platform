-- 添加维护人和确认状态字段
-- 用于支持环境维护人机制和巡检结果确认功能
-- 此迁移文件幂等：重复执行不会报错

-- env_info 表增加维护人字段（如果不存在）
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'env_info' AND COLUMN_NAME = 'maintainer');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE env_info ADD COLUMN maintainer VARCHAR(128) DEFAULT NULL COMMENT ''维护人''', 'SELECT 1');
PREPARE stmt FROM @sqlstmt;
EXECUTE stmt;

-- inspection_result 表增加确认状态字段（如果不存在）
SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inspection_result' AND COLUMN_NAME = 'confirmed');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE inspection_result ADD COLUMN confirmed TINYINT DEFAULT 0 COMMENT ''0=待确认,1=已确认''', 'SELECT 1');
PREPARE stmt FROM @sqlstmt;
EXECUTE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inspection_result' AND COLUMN_NAME = 'confirmed_by');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE inspection_result ADD COLUMN confirmed_by VARCHAR(128) DEFAULT NULL COMMENT ''确认人''', 'SELECT 1');
PREPARE stmt FROM @sqlstmt;
EXECUTE stmt;

SET @exist := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inspection_result' AND COLUMN_NAME = 'confirmed_time');
SET @sqlstmt := IF(@exist = 0, 'ALTER TABLE inspection_result ADD COLUMN confirmed_time DATETIME DEFAULT NULL COMMENT ''确认时间''', 'SELECT 1');
PREPARE stmt FROM @sqlstmt;
EXECUTE stmt;