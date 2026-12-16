-- 统一异常审核链路的字符集排序规则
--
-- 这批表建表时有的显式写了 COLLATE=utf8mb4_general_ci（ops_review_batch、
-- ops_anomaly_correction），有的只写了 DEFAULT CHARSET=utf8mb4。
-- 在 MySQL 8 上后者会落到库默认的 utf8mb4_0900_ai_ci，于是 result_id 这类
-- VARCHAR 列一和别的表比较就报：
--   1267 Illegal mix of collations (utf8mb4_0900_ai_ci,IMPLICIT)
--        and (utf8mb4_general_ci,IMPLICIT) for operation '='
-- 下发审核条目（dispatchBatch）和回收执回执（receiveReceipt）都会踩到。
--
-- 这里把整条链路统一成 utf8mb4_general_ci —— 与 ops_review_batch 及平台其余
-- 老表一致，MySQL 8 和 MariaDB 都支持（0900_ai_ci 在 MariaDB 上不存在）。
--
-- testclaw_anomalies.result_id 上有指向 testclaw_results_new 的外键，
-- 两张表必须同步转换，转换期间先关掉外键检查，结束后恢复。

SET FOREIGN_KEY_CHECKS = 0;

ALTER TABLE `testclaw_results_new`
    CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;

ALTER TABLE `testclaw_anomalies`
    CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;

ALTER TABLE `ops_anomaly_review`
    CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;

ALTER TABLE `ops_anomaly_item`
    CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;

ALTER TABLE `ops_anomaly_action`
    CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;

SET FOREIGN_KEY_CHECKS = 1;
