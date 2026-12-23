-- 诊断草稿的 receipt_id 加上 result_id 维度：
-- 同一确定性 uuid 会出现在不同天/不同报告里，旧的 diagnosis:<uuid>:<kind>
-- 会在新报告推入时撞唯一键，被前一份报告的产物 dedupe 掉，新报告草稿落不了库。
ALTER TABLE `ops_anomaly_artifact`
    MODIFY COLUMN `receipt_id` varchar(128) DEFAULT NULL COMMENT '执行机回执 uuid，用于幂等';

UPDATE `ops_anomaly_artifact` ar
JOIN `testclaw_anomalies` a ON a.id = ar.anomaly_id
SET ar.receipt_id = CONCAT('diagnosis:', a.result_id, ':', a.source_uuid, ':', ar.kind)
        COLLATE utf8mb4_0900_ai_ci
WHERE ar.receipt_id = CONCAT('diagnosis:', a.source_uuid, ':', ar.kind)
        COLLATE utf8mb4_0900_ai_ci;
