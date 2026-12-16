-- 重算 case_failure.failure_count 为"该失败原因在多少个不同构建中出现过"
-- 同步逻辑修复后，failure_count 改为按 build_id 去重累加，本迁移让历史数据与新逻辑一致
-- 性能：87K 行 case_failure + 101K 行 case_result 实测约 4-5 秒
-- 执行时机：服务重启时自动调用 runMigrations 执行

-- 1. 给 case_result 表加复合索引 (pipeline_id, real_case_name, failure_reason, status)
--    加速 GROUP BY 聚合与后续详情接口查询
--    MySQL 不支持 ALTER TABLE DROP/ADD INDEX IF EXISTS，用 INFORMATION_SCHEMA 动态判断
SET @idx_exists = (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'case_result' AND index_name = 'idx_match_reason');
SET @sql = IF(@idx_exists = 0,
  'ALTER TABLE case_result ADD INDEX idx_match_reason (pipeline_id, real_case_name(255), failure_reason(255), status)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. 创建临时表，聚合每个 (pipeline_id, real_case_name, reasonKey) 的不同 build_id 数
--    case_failure.failure_reason 是 reasonKey（substring(0, 500)），≤ 500 字符；
--    case_result.failure_reason 是完整内容，可能 > 500 字符；
--    临时表按 LEFT(failure_reason, 500) 聚合，与 case_failure.reasonKey 对齐
CREATE TEMPORARY TABLE IF NOT EXISTS _tmp_build_count AS
SELECT
  pipeline_id,
  real_case_name,
  LEFT(failure_reason, 500) as reason_key,
  COUNT(DISTINCT build_id) as build_count
FROM case_result
WHERE status = 'failed'
GROUP BY pipeline_id, real_case_name, LEFT(failure_reason, 500);

-- 3. 给临时表加索引加速 JOIN UPDATE
ALTER TABLE _tmp_build_count ADD INDEX idx_match (pipeline_id, real_case_name(255), reason_key(255));

-- 4. INNER JOIN UPDATE：匹配到的，failure_count = build_count
UPDATE case_failure cf
INNER JOIN _tmp_build_count bc
  ON cf.pipeline_id = bc.pipeline_id
  AND cf.failure_reason = bc.reason_key
  AND (cf.real_case_name = bc.real_case_name OR (cf.real_case_name IS NULL AND bc.real_case_name IS NULL))
SET cf.failure_count = bc.build_count;

-- 5. LEFT JOIN UPDATE：没有匹配 case_result 的 case_failure（手动添加的用例），failure_count = 1
UPDATE case_failure cf
LEFT JOIN _tmp_build_count bc
  ON cf.pipeline_id = bc.pipeline_id
  AND cf.failure_reason = bc.reason_key
  AND (cf.real_case_name = bc.real_case_name OR (cf.real_case_name IS NULL AND bc.real_case_name IS NULL))
SET cf.failure_count = 1
WHERE bc.pipeline_id IS NULL;

-- 6. 清理临时表
DROP TEMPORARY TABLE IF EXISTS _tmp_build_count;
