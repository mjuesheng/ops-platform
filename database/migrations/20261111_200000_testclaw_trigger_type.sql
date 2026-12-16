-- 运维历史记录来源：manual / scheduled / rerun / external
--
-- 背景：/api/testclaw/tasks 一直在收 trigger_type，但表里没有这一列，
-- INSERT 也没写，事后无法区分"定时跑 / 人点的 / 脚本推的"。加列后：
--   - 建任务时写入（默认 manual）
--   - 报告 UPDATE 用 COALESCE 保留任务创建时的值
--   - 无法归属的独立报告记为 external

ALTER TABLE `testclaw_results_new`
    ADD COLUMN `trigger_type` VARCHAR(16) DEFAULT NULL
    COMMENT '触发来源：manual/scheduled/rerun/external'
    AFTER `test_type`;

CREATE INDEX `idx_tc_trigger` ON `testclaw_results_new` (`trigger_type`);
