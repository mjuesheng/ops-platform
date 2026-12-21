-- 监控告警：确认记录
-- 按「产品 + 告警身份 + 触发时间（active_at）」记录确认人与时间；
-- 告警恢复后再次触发会带新的 active_at，旧确认不再生效，历史告警仍能核对到确认记录。
CREATE TABLE IF NOT EXISTS platform_monitor_alert_ack (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  product_code VARCHAR(64) NOT NULL,
  alert_key CHAR(40) NOT NULL,
  alert_name VARCHAR(255) NOT NULL DEFAULT '',
  target VARCHAR(255) NOT NULL DEFAULT '',
  severity VARCHAR(32) NOT NULL DEFAULT '',
  active_at VARCHAR(64) NOT NULL DEFAULT '',
  actor VARCHAR(128) NOT NULL DEFAULT '',
  acked_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_monitor_alert_ack (product_code, alert_key, active_at),
  KEY idx_monitor_alert_ack_product (product_code, acked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
