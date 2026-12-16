-- 添加 testclaw 启用字段到 env_info 表
-- testclaw_stability_enabled: 稳定性采集开关
-- testclaw_reliability_enabled: 可靠性采集开关

ALTER TABLE `env_info` ADD COLUMN `testclaw_stability_enabled` tinyint(1) NOT NULL DEFAULT 0 COMMENT 'TestClaw稳定性采集开关' AFTER `csc_reliability_cron`;
ALTER TABLE `env_info` ADD COLUMN `testclaw_reliability_enabled` tinyint(1) NOT NULL DEFAULT 0 COMMENT 'TestClaw可靠性采集开关' AFTER `testclaw_stability_enabled`;
