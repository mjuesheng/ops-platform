-- 添加监控功能字段到 env_info 表
-- 支持 Prometheus 主机/进程监控（无 Consul，file_sd 模式）

ALTER TABLE `env_info`
  ADD COLUMN `monitor_enabled` TINYINT(1) DEFAULT 0 COMMENT '是否启用监控: 0否 1是' AFTER `inspect_enabled`,
  ADD COLUMN `monitor_port` INT DEFAULT 9100 COMMENT 'node_exporter 端口' AFTER `monitor_enabled`,
  ADD COLUMN `monitor_processes` VARCHAR(512) DEFAULT NULL COMMENT '监控进程名称，逗号分隔，如 apache2,mysqld' AFTER `monitor_port`,
  ADD COLUMN `last_metric_time` DATETIME DEFAULT NULL COMMENT '最后采集时间' AFTER `monitor_processes`,
  ADD COLUMN `series_estimate` INT DEFAULT NULL COMMENT '预估 series 数量（用于容量计算）' AFTER `last_metric_time`;