-- The snapshot survives a later environment reassignment or reuse of its IP.
SET @ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
  AND table_name='inspection_result' AND column_name='platform_product_code'), 'SELECT 1',
  'ALTER TABLE inspection_result ADD COLUMN platform_product_code VARCHAR(64) NULL, ADD INDEX idx_inspection_product_time(platform_product_code, create_time)');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
  AND table_name='testclaw_results_new' AND column_name='platform_product_code'), 'SELECT 1',
  'ALTER TABLE testclaw_results_new ADD COLUMN platform_product_code VARCHAR(64) NULL, ADD INDEX idx_testclaw_product_time(platform_product_code, create_time)');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
  AND table_name='env_collect_log' AND column_name='platform_product_code'), 'SELECT 1',
  'ALTER TABLE env_collect_log ADD COLUMN platform_product_code VARCHAR(64) NULL, ADD INDEX idx_collect_product_time(platform_product_code, create_time)');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Ordinary inspection stored the execution protocol; HCI was also its schema
-- default, so do not guess ownership from an unexplained default or today's IP.
UPDATE inspection_result SET platform_product_code=CASE LOWER(TRIM(env_type))
  WHEN 'hci_sec' THEN 'hci' WHEN 'acg' THEN 'acg' ELSE 'scp' END
 WHERE platform_product_code IS NULL AND LOWER(TRIM(env_type)) IN ('scp','hci_sec','acg','ske','ske_business');
-- Only accept a historical product explicitly present in the report.
UPDATE testclaw_results_new
 SET platform_product_code=CASE LOWER(TRIM(COALESCE(
       NULLIF(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(env_context,'$.product_code')),'null'),''),
       JSON_UNQUOTE(JSON_EXTRACT(env_context,'$.product')))))
    WHEN 'hci' THEN 'hci' WHEN 'hci_sec' THEN 'hci' WHEN 'acg' THEN 'acg'
    WHEN 'scp' THEN 'scp' WHEN 'ske' THEN 'scp' WHEN 'ske_business' THEN 'scp' ELSE NULL END
 WHERE platform_product_code IS NULL AND env_context IS NOT NULL;

DROP TRIGGER IF EXISTS inspection_capture_product;
CREATE TRIGGER inspection_capture_product BEFORE INSERT ON inspection_result FOR EACH ROW
 SET NEW.platform_product_code=(SELECT e.platform_product_code FROM env_info e
  WHERE e.cluster_ip=NEW.env_ip COLLATE utf8mb4_unicode_ci OR (e.cluster_ip IS NULL AND e.env_key=NEW.env_ip COLLATE utf8mb4_unicode_ci) LIMIT 1);
DROP TRIGGER IF EXISTS testclaw_capture_product;
CREATE TRIGGER testclaw_capture_product BEFORE INSERT ON testclaw_results_new FOR EACH ROW
 SET NEW.platform_product_code=(SELECT e.platform_product_code FROM env_info e
  WHERE e.cluster_ip=NEW.cluster_ip COLLATE utf8mb4_unicode_ci OR (e.cluster_ip IS NULL AND e.env_key=NEW.cluster_ip COLLATE utf8mb4_unicode_ci) LIMIT 1);
DROP TRIGGER IF EXISTS env_collect_capture_product;
CREATE TRIGGER env_collect_capture_product BEFORE INSERT ON env_collect_log FOR EACH ROW
 SET NEW.platform_product_code=(SELECT e.platform_product_code FROM env_info e
  WHERE e.cluster_ip=NEW.env_ip COLLATE utf8mb4_unicode_ci OR (e.cluster_ip IS NULL AND e.env_key=NEW.env_ip COLLATE utf8mb4_unicode_ci) LIMIT 1);


SET @ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
  AND table_name='mysql_proc_check_result' AND column_name='platform_product_code'), 'SELECT 1',
  'ALTER TABLE mysql_proc_check_result ADD COLUMN platform_product_code VARCHAR(64) NULL, ADD INDEX idx_mysql_check_product_time(platform_product_code, run_at)');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
DROP TRIGGER IF EXISTS mysql_check_capture_product;
CREATE TRIGGER mysql_check_capture_product BEFORE INSERT ON mysql_proc_check_result FOR EACH ROW
 SET NEW.platform_product_code=(SELECT e.platform_product_code FROM env_info e
  WHERE e.cluster_ip=NEW.cluster_ip COLLATE utf8mb4_unicode_ci LIMIT 1);

SET @ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
  AND table_name='resource_leak_result' AND column_name='platform_product_code'), 'SELECT 1',
  'ALTER TABLE resource_leak_result ADD COLUMN platform_product_code VARCHAR(64) NULL, ADD INDEX idx_leak_product_time(platform_product_code, run_at)');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
DROP TRIGGER IF EXISTS resource_leak_capture_product;
CREATE TRIGGER resource_leak_capture_product BEFORE INSERT ON resource_leak_result FOR EACH ROW
 SET NEW.platform_product_code=(SELECT e.platform_product_code FROM env_info e
  WHERE e.cluster_ip=NEW.cluster_ip COLLATE utf8mb4_unicode_ci LIMIT 1);
