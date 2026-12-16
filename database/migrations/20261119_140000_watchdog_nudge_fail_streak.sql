-- 巡检看门狗：记录「连续多少次催办下发失败」。
-- 成功下发一次即清零；连续失败达到上限才放弃（会话卡死 / 平台不可用）。
ALTER TABLE `testclaw_results_new`
    ADD COLUMN `ops_nudge_fail_streak` tinyint unsigned NOT NULL DEFAULT 0
        COMMENT '连续催办下发失败次数，成功一次清零' AFTER `ops_nudge_count`;
