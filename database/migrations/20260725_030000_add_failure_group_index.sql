-- 失败分析 tab /api/failures/all 性能优化
-- GROUP BY pipeline_id, real_case_name, failure_reason 之前没有覆盖索引，
-- 查询要全表扫 18641 行再排序聚合，单页 50 条要 ~800ms。
--
-- 加复合索引让 GROUP BY 的前两列走索引扫描，real_case_name 在组内排序即可。
-- failure_reason 是 TEXT 字段，MySQL 不允许整列索引；同时 utf8mb4 下
-- pipeline_id(64) + failure_reason(255) + real_case_name(512) 总长超 3072 字节限制。
-- 取 failure_reason 前 150 字符做前缀索引（avg=250 字符，前 150 区分度足够）。
-- 字段顺序：pipeline_id（高基数）→ failure_reason(150)（中基数）
-- 这能服务 GROUP BY 的前两列，第 3 列 real_case_name 在分组内数量很少，filesort 几乎零开销。
ALTER TABLE `case_failure`
  ADD INDEX `idx_failure_group` (`pipeline_id`, `failure_reason`(150));
