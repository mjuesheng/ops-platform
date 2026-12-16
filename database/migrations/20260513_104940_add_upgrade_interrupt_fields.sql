-- 添加升级中断相关字段
SET @exists = 0;
SELECT COUNT(*) INTO @exists FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'upgrade_record' AND COLUMN_NAME = 'interrupt_step';
SET @sql = IF(@exists = 0,
  'ALTER TABLE `upgrade_record`
   ADD COLUMN `interrupt_step` INT DEFAULT NULL COMMENT ''中断发生的步骤'' AFTER `status`,
   ADD COLUMN `interrupt_reason` TEXT DEFAULT NULL COMMENT ''中断原因'' AFTER `interrupt_step`,
   ADD COLUMN `interrupt_options` VARCHAR(512) DEFAULT NULL COMMENT ''可用的恢复选项JSON'' AFTER `interrupt_reason`',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;