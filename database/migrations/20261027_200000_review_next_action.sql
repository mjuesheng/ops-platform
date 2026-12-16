-- 审核与纠正都要带「下一步动作」，不只是理由。
--
-- 驳回原来只存 decision_note（一句话理由），执行机拿到后还得自己猜人想干什么：
-- 补日志？重跑？改判定？猜错就多跑一轮。现在拆成两个字段：
--   next_action        枚举（recollect_log / recheck / change_disposition /
--                      change_verdict / submit_experience / submit_issue / close_as_invalid）
--   next_action_note   补充说明，具体要查什么
--   target_disposition / target_verdict
--                      动作需要目标值时（改趋向/改判定）的落点
--
-- 纠正（非待确认异常被人推翻）走同一套字段，见 20261027_200000_anomaly_correction.sql。

ALTER TABLE `ops_anomaly_review`
    ADD COLUMN `next_action` VARCHAR(32) NULL COMMENT '驳回后的下一步动作（枚举）' AFTER `decision_note`,
    ADD COLUMN `next_action_note` VARCHAR(512) NULL COMMENT '下一步动作补充说明' AFTER `next_action`,
    ADD COLUMN `target_disposition` VARCHAR(32) NULL COMMENT 'change_disposition 的目标趋向' AFTER `next_action_note`,
    ADD COLUMN `target_verdict` VARCHAR(32) NULL COMMENT 'change_verdict 的目标机器判定' AFTER `target_disposition`;
