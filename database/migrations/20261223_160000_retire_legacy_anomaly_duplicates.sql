-- 旧版 /api/reports/json 上报每次重推都会 INSERT 一批 source_item_key 为 NULL 的
-- 重复异常（测试环境一次报告重推 3 次 → 异常行变成 4 倍）。v2 上报的退场 SQL 用
-- NOT IN，NULL 永远不匹配，这些重复行一直留在 is_current=1。
--
-- 只对「已经有规范行（source_item_key 非空且 current）」的结果退场，
-- 纯旧数据（只有 NULL 行）不动，避免历史结果突然没有异常。
UPDATE `testclaw_anomalies` a
  JOIN (
    SELECT DISTINCT `result_id`
      FROM `testclaw_anomalies`
     WHERE `is_current` = 1 AND `source_item_key` IS NOT NULL
  ) v ON v.`result_id` = a.`result_id`
   SET a.`is_current` = 0
 WHERE a.`is_current` = 1 AND a.`source_item_key` IS NULL;
