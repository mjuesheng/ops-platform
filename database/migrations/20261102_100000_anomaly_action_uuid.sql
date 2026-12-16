-- 每个问题项必须能被 uuid 唯一跟踪
--
-- 现状问题（实测 debug 库）：
--   * testclaw_anomalies 255 行里 206 行 source_uuid 为 NULL/空——老报告没带 uuid；
--   * ops_anomaly_action 根本没有 uuid 列，提示词只能念自增主键 anomaly_id /
--     action_id。clean rebuild 之后主键会变，历史回执就再也对不上；
--     同一结果里多条 anomaly 的 source_uuid 全为空时，回执连"是哪一条"都分不出。
--
-- 两件事：
--   1. 动作行冗余一份 uuid，下发提示词与回执认领都以它为准（主键只做本库内定位）；
--   2. 老数据回填稳定的派生 uuid，不用随机值——同一行每次回填必须得到同一个值，
--      否则重推报告会把同一异常当成新的一条。
--
-- 派生规则：md5(result_id + '|' + source_item_key)（无 key 时用 id）
--   取前 8-4-4-4-12 形造成 UUID v4 的样子，只在 source_uuid 为空时使用。
--   已有 uuid 的行一律不动。

ALTER TABLE `ops_anomaly_action`
  ADD COLUMN `source_uuid` VARCHAR(64) DEFAULT NULL
    COMMENT '被跟踪异常的稳定标识，与 testclaw_anomalies.source_uuid 同源；回执按它认领'
    AFTER `item_id`,
  ADD INDEX `idx_action_source_uuid` (`source_uuid`);

-- 回填 1：动作行从所属 item 的 anomaly 抄 uuid
UPDATE `ops_anomaly_action` a
  JOIN `ops_anomaly_item` i ON i.id = a.item_id
  JOIN `testclaw_anomalies` an ON an.id = i.anomaly_id
   SET a.source_uuid = an.source_uuid
 WHERE (a.source_uuid IS NULL OR a.source_uuid = '')
   AND an.source_uuid IS NOT NULL AND an.source_uuid <> '';

-- 回填 2：异常表里 source_uuid 为空的，用稳定派生值补齐
UPDATE `testclaw_anomalies` a
  JOIN (
        SELECT id AS aid,
               CONCAT_WS('-',
                 SUBSTR(MD5(CONCAT(COALESCE(result_id, ''), '|',
                     COALESCE(NULLIF(source_item_key, ''), CONCAT('id:', id)))), 1, 8),
                 SUBSTR(MD5(CONCAT(COALESCE(result_id, ''), '|',
                     COALESCE(NULLIF(source_item_key, ''), CONCAT('id:', id)))), 9, 4),
                 SUBSTR(MD5(CONCAT(COALESCE(result_id, ''), '|',
                     COALESCE(NULLIF(source_item_key, ''), CONCAT('id:', id)))), 13, 4),
                 SUBSTR(MD5(CONCAT(COALESCE(result_id, ''), '|',
                     COALESCE(NULLIF(source_item_key, ''), CONCAT('id:', id)))), 17, 4),
                 SUBSTR(MD5(CONCAT(COALESCE(result_id, ''), '|',
                     COALESCE(NULLIF(source_item_key, ''), CONCAT('id:', id)))), 21, 12)
               ) AS derived_uuid
          FROM `testclaw_anomalies`
         WHERE source_uuid IS NULL OR source_uuid = ''
       ) d ON d.aid = a.id
   SET a.source_uuid = d.derived_uuid;

-- 回填 3：动作行再抄一次（此时异常表已全部有值）
UPDATE `ops_anomaly_action` a
  JOIN `ops_anomaly_item` i ON i.id = a.item_id
  JOIN `testclaw_anomalies` an ON an.id = i.anomaly_id
   SET a.source_uuid = an.source_uuid
 WHERE (a.source_uuid IS NULL OR a.source_uuid = '');
