-- Empty product code retains the original unclassified plan and archive history.
SET @report_ddl = IF(EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'report_info' AND column_name = 'product_code'),
    'SELECT 1', 'ALTER TABLE report_info ADD COLUMN product_code VARCHAR(64) NOT NULL DEFAULT '''', ADD INDEX report_product_time (product_code,create_time)');
PREPARE report_stmt FROM @report_ddl;
EXECUTE report_stmt;
DEALLOCATE PREPARE report_stmt;

SET @report_ddl = IF(EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'report_template' AND column_name = 'product_code'),
    'SELECT 1', 'ALTER TABLE report_template ADD COLUMN product_code VARCHAR(64) NOT NULL DEFAULT '''', ADD INDEX report_template_product (product_code)');
PREPARE report_stmt FROM @report_ddl;
EXECUTE report_stmt;
DEALLOCATE PREPARE report_stmt;

SET @report_ddl = IF(EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'test_plan_row' AND column_name = 'product_code'),
    'SELECT 1', 'ALTER TABLE test_plan_row ADD COLUMN product_code VARCHAR(64) NOT NULL DEFAULT '''', DROP INDEX uk_year_version_type_feature, ADD UNIQUE INDEX uk_year_version_type_feature(product_code, year, version, type, feature)');
PREPARE report_stmt FROM @report_ddl;
EXECUTE report_stmt;
DEALLOCATE PREPARE report_stmt;

SET @report_ddl = IF(EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'test_plan_year_config' AND column_name = 'product_code'),
    'SELECT 1', 'ALTER TABLE test_plan_year_config ADD COLUMN product_code VARCHAR(64) NOT NULL DEFAULT '''', DROP INDEX uk_year, ADD UNIQUE INDEX uk_year(product_code,year)');
PREPARE report_stmt FROM @report_ddl;
EXECUTE report_stmt;
DEALLOCATE PREPARE report_stmt;

SET @report_ddl = IF(EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'personal_plan_row' AND column_name = 'product_code'),
    'SELECT 1', 'ALTER TABLE personal_plan_row ADD COLUMN product_code VARCHAR(64) NOT NULL DEFAULT '''', DROP INDEX uk_year_person, ADD UNIQUE INDEX uk_year_person(product_code,year,person_code)');
PREPARE report_stmt FROM @report_ddl;
EXECUTE report_stmt;
DEALLOCATE PREPARE report_stmt;

SET @report_ddl = IF(EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'weekly_plan_row' AND column_name = 'product_code'),
    'SELECT 1', 'ALTER TABLE weekly_plan_row ADD COLUMN product_code VARCHAR(64) NOT NULL DEFAULT '''', DROP INDEX uk_year_week_person, ADD UNIQUE INDEX uk_year_week_person(product_code,year,week_start_date,person_code)');
PREPARE report_stmt FROM @report_ddl;
EXECUTE report_stmt;
DEALLOCATE PREPARE report_stmt;


-- An explicit product release (e.g. HCI7.0.0) identifies the historic DFX plan.
UPDATE test_plan_row SET product_code = CASE
    WHEN UPPER(TRIM(version)) REGEXP '^HCI_SEC[ _-]*V?[0-9]' THEN 'hci'
    WHEN UPPER(TRIM(version)) REGEXP '^SKE_BUSINESS[ _-]*V?[0-9]' THEN 'scp'
    WHEN UPPER(TRIM(version)) REGEXP '^HCI[ _-]*V?[0-9]' THEN 'hci'
    WHEN UPPER(TRIM(version)) REGEXP '^SCP[ _-]*V?[0-9]' THEN 'scp'
    WHEN UPPER(TRIM(version)) REGEXP '^ACG[ _-]*V?[0-9]' THEN 'acg'
    WHEN UPPER(TRIM(version)) REGEXP '^SKE[ _-]*V?[0-9]' THEN 'scp'
    ELSE '' END WHERE product_code = '';

-- Explicit TD family recorded by the template author. Keep the original field for the old UI.
UPDATE report_template t SET product_code = CASE LOWER(TRIM(td_product_name))
    WHEN 'hci' THEN 'hci' WHEN 'hci_sec' THEN 'hci'
    WHEN 'scp' THEN 'scp' WHEN 'ske' THEN 'scp' WHEN 'ske_business' THEN 'scp'
    WHEN 'acg' THEN 'acg' ELSE '' END
WHERE product_code = ''
  AND JSON_TYPE(COALESCE(t.envs, JSON_ARRAY())) = 'ARRAY'
  AND JSON_TYPE(COALESCE(t.non_timer_envs, JSON_ARRAY())) = 'ARRAY'
  AND NOT EXISTS (
      SELECT 1 FROM JSON_TABLE(
          JSON_MERGE_PRESERVE(COALESCE(t.envs, JSON_ARRAY()), COALESCE(t.non_timer_envs, JSON_ARRAY())),
          '$[*]' COLUMNS (ip VARCHAR(128) PATH '$')
      ) AS listed
      WHERE NOT EXISTS (
          SELECT 1 FROM env_info e WHERE e.cluster_ip = listed.ip COLLATE utf8mb4_unicode_ci
          AND e.platform_product_code = CASE LOWER(TRIM(t.td_product_name))
              WHEN 'hci_sec' THEN 'hci' WHEN 'ske' THEN 'scp' WHEN 'ske_business' THEN 'scp'
              ELSE LOWER(TRIM(t.td_product_name)) END COLLATE utf8mb4_unicode_ci
      )
  );
