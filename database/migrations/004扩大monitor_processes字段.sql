-- monitor_processes 字段扩大为 TEXT，支持大量进程名存储
ALTER TABLE `env_info` MODIFY COLUMN `monitor_processes` TEXT DEFAULT NULL COMMENT '监控进程名称，逗号分隔，如 apache2,mysqld';