-- P-D2 / M04：回填稳定关联键（在还原库演练，真实库按 M05 切换窗口执行）
--
-- 目标：
--   1) source_uuid    = raw_data.uuid（提取原始 UUID）
--   2) source_item_key= uuid:<uuid>（有 uuid）；无 uuid 的行 = legacy:<id>
--   3) canonical_anomaly_id：正常行指自己；同 (result_id, uuid) 重复组选最小 id 为规范行，
--      其余历史重复行 canonical 指向规范行、source_item_key 保持 legacy:<id>（历史别名）
--
-- 说明（方案 §）：不物理删重复行；全部旧行先 legacy 键，能证明同运行同 UUID 的组
--   选最小旧 id 作规范行。此步只 UPDATE 新增列，**不触碰业务列**。
-- 幂等：对未回填行（source_item_key IS NULL）操作；重复执行不再改动。

-- 1) 有 uuid 的行：回填 source_uuid
UPDATE `testclaw_anomalies`
SET `source_uuid` = NULLIF(JSON_UNQUOTE(JSON_EXTRACT(`raw_data`, '$.uuid')), '')
WHERE `source_item_key` IS NULL
  AND JSON_EXTRACT(`raw_data`, '$.uuid') IS NOT NULL
  AND JSON_UNQUOTE(JSON_EXTRACT(`raw_data`, '$.uuid')) <> '';

-- 2) source_item_key：有 uuid → uuid:<uuid>；否则 legacy:<id>（TO_INSERT 语义，MySQL 用 CONCAT）
UPDATE `testclaw_anomalies`
SET `source_item_key` = CONCAT('uuid:', `source_uuid`)
WHERE `source_item_key` IS NULL AND `source_uuid` IS NOT NULL;

UPDATE `testclaw_anomalies`
SET `source_item_key` = CONCAT('legacy:', `id`)
WHERE `source_item_key` IS NULL;

-- 3) canonical_anomaly_id：默认指自己（规范行）
UPDATE `testclaw_anomalies`
SET `canonical_anomaly_id` = `id`
WHERE `canonical_anomaly_id` IS NULL;

-- 3b) 修正历史误标：canonical 指向非最小 id 的，重置为自身（幂等，防止半套回填）
UPDATE `testclaw_anomalies` a
JOIN (SELECT `result_id`, `source_uuid`, MIN(`id`) AS mid FROM `testclaw_anomalies`
      WHERE `source_uuid` IS NOT NULL GROUP BY `result_id`, `source_uuid`) m
  ON a.`result_id` = m.`result_id` AND a.`source_uuid` = m.`source_uuid`
SET a.`canonical_anomaly_id` = a.`id`, a.`source_item_key` = CONCAT('uuid:', a.`source_uuid`)
WHERE a.`id` = m.`mid`;

-- 4) 同 (result_id, source_uuid) 重复组：选最小 id 为规范行，其余指向它
--    用临时表规避 MySQL "不能在 UPDATE 的子查询里 SELECT 同表" 限制。
DROP TEMPORARY TABLE IF EXISTS `_canon_dup`;
CREATE TEMPORARY TABLE `_canon_dup` AS
SELECT `result_id`, `source_uuid`, MIN(`id`) AS canon_id
FROM `testclaw_anomalies`
WHERE `source_uuid` IS NOT NULL
GROUP BY `result_id`, `source_uuid`
HAVING COUNT(*) > 1;

-- 非规范重复行：source_item_key 改为 legacy:<id>（历史别名），canonical 指向规范行；
-- 规范行保留 uuid:<uuid>。这样 (result_id, source_item_key) 才能建唯一索引（M06）。
UPDATE `testclaw_anomalies` a
JOIN `_canon_dup` d
  ON a.`result_id` = d.`result_id` AND a.`source_uuid` = d.`source_uuid`
SET a.`canonical_anomaly_id` = d.`canon_id`,
    a.`source_item_key` = CONCAT('legacy:', a.`id`)
WHERE a.`id` <> d.`canon_id`;

DROP TEMPORARY TABLE IF EXISTS `_canon_dup`;
