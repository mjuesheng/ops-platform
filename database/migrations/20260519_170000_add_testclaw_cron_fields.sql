-- TestClaw 定时巡检开关字段
ALTER TABLE env_info
  ADD COLUMN testclaw_stability_enabled TINYINT(1) NOT NULL DEFAULT 0 COMMENT '稳定性定时巡检开关',
  ADD COLUMN testclaw_reliability_enabled TINYINT(1) NOT NULL DEFAULT 0 COMMENT '可靠性定时巡检开关';