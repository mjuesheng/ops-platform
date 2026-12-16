-- 监控接入：采集目标同步配置
--
-- 运维平台不再手工维护 Prometheus 采集清单，而是把监控平台（ACG console）
-- 已接入的环境同步成本机 file_sd 目标。开关与周期放在设置页「监控接入」，
-- 与 prometheus_url / console_url 同一行记录（id=1）。
ALTER TABLE `platform_monitor_configuration`
  ADD COLUMN `sync_environments` tinyint(1) NOT NULL DEFAULT 1 COMMENT '是否从监控平台同步采集目标',
  ADD COLUMN `sync_interval_minutes` int NOT NULL DEFAULT 30 COMMENT '自动同步周期（分钟）',
  ADD COLUMN `sync_products` varchar(128) NOT NULL DEFAULT 'acg' COMMENT '参与同步的产品编码，逗号分隔',
  ADD COLUMN `last_sync_at` datetime DEFAULT NULL COMMENT '上次同步完成时间',
  ADD COLUMN `last_sync_report` varchar(1024) DEFAULT NULL COMMENT '上次同步摘要（JSON）';
