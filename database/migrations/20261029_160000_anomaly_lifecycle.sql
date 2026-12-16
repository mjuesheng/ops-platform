-- 异常闭环状态：给一条异常一个"唯一对外状态"
--
-- 背景：一条异常现在散在五个地方（anomalies / results_new.env_status /
-- ops_anomaly_review / ops_anomaly_correction / ops_review_batch），
-- 想知道"这条到底结束没有"要同时看五个字段，而且没有任何一处写下
-- "什么时候算做完"。这里加一个由 lifecycle.derive() 统一维护的对外状态，
-- 过程三表降级为审计流水，不再参与完成判定。
--
-- lifecycle_state 取值与含义：
--   idle            已上报，无趋向、不可纠正（等下一轮报告或人提纠正）
--   reviewing       有待裁决的审核行，或可纠正但还没人动
--   dispatched      已下发批次，执行机在处理
--   needs_decision  有产物/失败/分歧，等人决定
--   done            有终局结论（issue_url 或 experience_id 或 done_reason=invalid）
--
-- done 只表示"有终局结论"，不表示"没出错"。失败一律落 needs_decision，
-- 不允许假完成。这一点由 lifecycle.close() 是唯一写 done 的函数来保证。
--
-- 写法说明（踩过的坑）：`experience_id` 自 006 建表时就有（那条是
-- 经验匹配命中的经验 id），这里**不新增**。迁移脚本用 multipleStatements
-- 一次发整文件，遇到第一个报错会连同前面的语句一起回滚，而 migrate.js 把
-- "Duplicate column name" 当成幂等冲突**整份标记为已执行**——结果是
-- 一条列都没加上、锁表却记着做完了。所以下面每步都先查 information_schema，
-- 用 prepared statement 条件执行，任何一步都不会因"已存在"而失败。

SET @db := DATABASE();

-- 1. lifecycle_state
SET @s := (SELECT IF(
    EXISTS(SELECT 1 FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'testclaw_anomalies'
              AND COLUMN_NAME = 'lifecycle_state'),
    'DO 0',
    "ALTER TABLE `testclaw_anomalies`
        ADD COLUMN `lifecycle_state` VARCHAR(24) NOT NULL DEFAULT 'idle'
            COMMENT '闭环状态：idle/reviewing/dispatched/needs_decision/done，只由 lifecycle.derive 维护'
            AFTER `diagnosis_note`"));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. done_reason
SET @s := (SELECT IF(
    EXISTS(SELECT 1 FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'testclaw_anomalies'
              AND COLUMN_NAME = 'done_reason'),
    'DO 0',
    "ALTER TABLE `testclaw_anomalies`
        ADD COLUMN `done_reason` VARCHAR(32) NULL
            COMMENT '闭环原因：issue_filed/experience_published/invalid/duplicate'
            AFTER `lifecycle_state`"));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. done_at
SET @s := (SELECT IF(
    EXISTS(SELECT 1 FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'testclaw_anomalies'
              AND COLUMN_NAME = 'done_at'),
    'DO 0',
    "ALTER TABLE `testclaw_anomalies`
        ADD COLUMN `done_at` DATETIME NULL COMMENT '闭环时间'
            AFTER `done_reason`"));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. 闭环证据索引（experience_id / issue_url 都是老列，不重复添加）
SET @s := (SELECT IF(
    EXISTS(SELECT 1 FROM information_schema.STATISTICS
            WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'testclaw_anomalies'
              AND INDEX_NAME = 'idx_anomalies_lifecycle'),
    'DO 0',
    "ALTER TABLE `testclaw_anomalies`
        ADD INDEX `idx_anomalies_lifecycle` (`result_id`, `lifecycle_state`)"));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 回填：已有的行按"有没有 disposition"粗分。
-- 有趋向的当时都会建审核行，归 reviewing；没趋向的归 idle。
-- 已经处理完的（review.processing_state='done' 且没有待办）理论上该进
-- needs_decision，但它们没有 artifact，也没有 issue_url，无法判定 done，
-- 如果直接置 done 就是假完成。故意留在 reviewing，由页面显示
-- "已处理但未闭环"，等人手动确认。宁可保守，不做假完成。
UPDATE `testclaw_anomalies`
   SET `lifecycle_state` = 'reviewing'
 WHERE `is_current` = 1
   AND `disposition` IS NOT NULL
   AND `disposition` <> ''
   AND `lifecycle_state` = 'idle';
