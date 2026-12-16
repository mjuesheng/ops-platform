-- 审核/纠正行的「执行机与人的要求不一致」标记
--
-- 为什么 P2 就要有：lifecycle.derive 的判断里，"回执发散" 是 needs_decision
-- 的一个独立来源（走了动作但得出相反结论）。列不加，derive 里那条分支
-- 在真库上永远是 0，页面也就永远收不到这个信号。
--
-- 本迁移只加列（默认 0），不写任何数据：发散信号由回执处理器在 P3 填。
-- 加在这里而不是 P3，是因为 P2 的详情查询已经在 SELECT 这几列，
-- 缺列会让整个详情接口 500（已实测）。
--
-- 写法同 20261029_160000：每步先查 information_schema，避免
-- "整文件回滚 + Duplicate column 被当成幂等冲突 → 假成功"。

SET @db := DATABASE();

-- ops_anomaly_review
SET @s := (SELECT IF(
    EXISTS(SELECT 1 FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'ops_anomaly_review'
              AND COLUMN_NAME = 'diverged'),
    'DO 0',
    "ALTER TABLE `ops_anomaly_review`
        ADD COLUMN `diverged` TINYINT(1) NOT NULL DEFAULT 0
            COMMENT '执行机结论与人的要求不一致',
        ADD COLUMN `diverged_reason` VARCHAR(512) NULL
            COMMENT '为什么不一致（执行机给的说明）'"));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ops_anomaly_correction
SET @s := (SELECT IF(
    EXISTS(SELECT 1 FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'ops_anomaly_correction'
              AND COLUMN_NAME = 'diverged'),
    'DO 0',
    "ALTER TABLE `ops_anomaly_correction`
        ADD COLUMN `diverged` TINYINT(1) NOT NULL DEFAULT 0
            COMMENT '执行机结论与人的要求不一致',
        ADD COLUMN `diverged_reason` VARCHAR(512) NULL
            COMMENT '为什么不一致（执行机给的说明）'"));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;
