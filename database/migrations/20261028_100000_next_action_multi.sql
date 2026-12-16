-- 下一步动作可以是多个（有序），从 VARCHAR 单值改成 JSON 数组。
--
-- 为什么：真实排查是链式的——先补日志、再重跑、才判断得出该不该改判定。
-- 一次只让选一个，人就得把一件连续的事拆成几轮，中间还得等执行机跑完再点一次。
--
-- 存数组而不是逗号分隔字符串：动作名里没有逗号，但 JSON 能表达"有序列表"
-- 且不改动就是合法值，不用每次解析时再 split/trim。
--
-- 为什么保留 VARCHAR 类型而不是改用 JSON 列：
--   MariaDB 的 JSON 是 LONGTEXT 别名 + CHECK(JSON_VALID)，改列类型要重建表；
--   这里存的是我们自己拼的字符串，用 TEXT 存足够，读取侧统一 parse。
--
-- 旧值兼容：已存在的单值（如 "recheck"）不是合法 JSON，读取侧 parseActionList
-- 会把非数组当单值处理，不需要回填。

ALTER TABLE `ops_anomaly_review`
    MODIFY COLUMN `next_action` TEXT NULL
        COMMENT '下一步动作，JSON 数组（有序，可多个），如 ["recollect_log","recheck"]；旧数据为单值字符串';

ALTER TABLE `ops_anomaly_correction`
    MODIFY COLUMN `next_action` TEXT NOT NULL
        COMMENT '下一步动作，JSON 数组（有序，可多个），如 ["recollect_log","recheck"]；旧数据为单值字符串';
