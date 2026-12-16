SET @ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
  AND table_name='test_scene' AND column_name='platform_product_code'), 'SELECT 1',
  'ALTER TABLE test_scene ADD COLUMN platform_product_code VARCHAR(64) DEFAULT NULL');
PREPARE product_stmt FROM @ddl;
EXECUTE product_stmt;
DEALLOCATE PREPARE product_stmt;

SET @ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
  AND table_name='tp_plan_pipeline_link' AND column_name='tp_project_id'), 'SELECT 1',
  'ALTER TABLE tp_plan_pipeline_link ADD COLUMN tp_project_id VARCHAR(64) NOT NULL DEFAULT '''',
    DROP INDEX uk_plan_pipeline, ADD UNIQUE KEY uk_tp_project_plan_pipeline(tp_project_id,plan_id,pipeline_id)');
PREPARE product_stmt FROM @ddl;
EXECUTE product_stmt;
DEALLOCATE PREPARE product_stmt;

UPDATE tp_plan_pipeline_link l JOIN pipeline_info p ON p.id=l.pipeline_id
SET l.tp_project_id='301'
WHERE l.tp_project_id='' AND LOWER(TRIM(p.product)) IN ('hci','hci_sec')
  AND (l.pipeline_name='' OR p.name=l.pipeline_name COLLATE utf8mb4_unicode_ci);
