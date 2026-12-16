-- CSC-Codex 巡检通道的定时开关。
-- 原有的 csc_stability_enabled / csc_reliability_enabled 仍归旧 CSC-SSH 通道使用，
-- 这里另开两列，让两条通道可以各自独立配置、互不影响。

ALTER TABLE `env_info`
    ADD COLUMN `csc_codex_stability_enabled` tinyint(1) NOT NULL DEFAULT 0
        COMMENT 'CSC-Codex 稳定性巡检定时开关（走执行机会话，非 SSH）' AFTER `csc_reliability_cron`,
    ADD COLUMN `csc_codex_reliability_enabled` tinyint(1) NOT NULL DEFAULT 0
        COMMENT 'CSC-Codex 可靠性巡检定时开关（走执行机会话，非 SSH）' AFTER `csc_codex_stability_enabled`,
    ADD COLUMN `csc_codex_stability_cron` varchar(64) DEFAULT NULL
        COMMENT 'CSC-Codex 稳定性巡检 cron' AFTER `csc_codex_reliability_enabled`,
    ADD COLUMN `csc_codex_reliability_cron` varchar(64) DEFAULT NULL
        COMMENT 'CSC-Codex 可靠性巡检 cron' AFTER `csc_codex_stability_cron`;
