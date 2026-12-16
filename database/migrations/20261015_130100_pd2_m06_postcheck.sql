-- P-D2 / M06 后置条件校验：唯一键迁移成功与否的判据（不成立则不记成功）
-- 用法：mysql ... < 本文件；期望每项返回 PASS 或数值。
-- 失败判据（任一为 0 / 非 0 期望不满足）→ 迁移应回退、不记成功。

SELECT '1_keys_nonnull' AS check_name,
       IF(SUM(source_item_key IS NULL) = 0, 'PASS', CONCAT('FAIL:', SUM(source_item_key IS NULL))) AS result
FROM testclaw_anomalies;

SELECT '2_no_dup_groups' AS check_name,
       IF(COUNT(*) = 0, 'PASS', CONCAT('FAIL:', COUNT(*))) AS result
FROM (SELECT result_id, source_item_key FROM testclaw_anomalies
      GROUP BY result_id, source_item_key HAVING COUNT(*) > 1) t;

SELECT '3_unique_key_exists' AS check_name,
       IF(COUNT(*) > 0, 'PASS', 'FAIL:missing') AS result
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'testclaw_anomalies'
  AND INDEX_NAME = 'uk_result_item' AND NON_UNIQUE = 0;

SELECT '4_canonical_points_valid' AS check_name,
       IF(COUNT(*) = 0, 'PASS', CONCAT('FAIL:', COUNT(*))) AS result
FROM testclaw_anomalies a
LEFT JOIN testclaw_anomalies c ON c.id = a.canonical_anomaly_id
WHERE a.canonical_anomaly_id IS NOT NULL AND c.id IS NULL;
