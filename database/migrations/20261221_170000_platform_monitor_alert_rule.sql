-- 监控告警：页面可配置的告警规则覆盖值
-- 默认规则定义在 Service/api_server/modules/platform-monitor/alert-rules.js，
-- 本表只保存页面修改过的开关、阈值、级别与持续时长；未保存的规则沿用默认值。
CREATE TABLE IF NOT EXISTS platform_monitor_alert_rule (
  rule_key VARCHAR(64) NOT NULL PRIMARY KEY,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  threshold DOUBLE DEFAULT NULL,
  severity VARCHAR(16) NOT NULL DEFAULT 'warning',
  duration VARCHAR(16) NOT NULL DEFAULT '5m',
  updated_by VARCHAR(128) NOT NULL DEFAULT '',
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
