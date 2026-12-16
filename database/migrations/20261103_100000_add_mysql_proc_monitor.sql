-- mysql 进程监控：目标环境清单 + 每日检查结果
--
-- 背景：
--   C86 / ARM 上使用 goldenDB 的环境，需要检查该环境是否存在 mysql 进程。
--   需要在每个节点部署常驻探针 proc_watch.py，记录 mysql 进程出现的时刻；
--   平台每天 05:00 读取各节点探针日志，判断环境上是否出现过 mysql 进程。
--
-- 说明：
--   1. mysql_proc_monitor_target 记录「哪些环境纳入监控」以及探针部署状态，
--      由批量操作页面一键部署时写入；每日检查只扫描本表中的环境。
--   2. mysql_proc_check_result 每轮检查按 (环境, 节点) 落一行，
--      保留历史便于回溯「哪台节点先出现 mysql 进程」。
--      hits 存窗口内的命中次数，sample 存一条命中样本（已脱敏截断）。

CREATE TABLE IF NOT EXISTS `mysql_proc_monitor_target` (
  `id` int NOT NULL AUTO_INCREMENT,
  `cluster_ip` varchar(64) NOT NULL COMMENT '环境管理IP（部署入口）',
  `env_key` varchar(128) DEFAULT NULL COMMENT '硬件库环境标识',
  `env_name` varchar(255) DEFAULT NULL COMMENT '环境名称快照',
  `arch` varchar(32) DEFAULT NULL COMMENT 'CPU 架构快照（ARM/C86）',
  `node_ips` text COMMENT '部署时的节点IP列表（逗号分隔）',
  `deploy_status` varchar(16) NOT NULL DEFAULT 'pending' COMMENT 'pending/success/partial/failed',
  `deploy_msg` text COMMENT '部署结果摘要（失败节点与原因）',
  `last_deploy_at` datetime DEFAULT NULL COMMENT '最近一次部署时间',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_cluster_ip` (`cluster_ip`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='mysql 进程监控目标环境（批量操作一键部署时写入）';

CREATE TABLE IF NOT EXISTS `mysql_proc_check_result` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `cluster_ip` varchar(64) NOT NULL COMMENT '环境管理IP',
  `node_ip` varchar(64) NOT NULL COMMENT '节点IP',
  `run_at` datetime NOT NULL COMMENT '本轮检查时间',
  `run_type` tinyint NOT NULL DEFAULT '0' COMMENT '0=每日定时 1=手动触发',
  `status` varchar(16) NOT NULL COMMENT 'ok(有mysql)/absent(无mysql)/unknown(探针未运行或未部署)/error(读取失败)',
  `hits` int NOT NULL DEFAULT '0' COMMENT '检查窗口内命中次数',
  `sample` varchar(512) DEFAULT NULL COMMENT '命中样本（进程描述，截断）',
  `error_msg` text COMMENT 'status=error/unknown 时的原因',
  `create_time` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_cluster_run` (`cluster_ip`, `run_at` DESC),
  KEY `idx_run_at` (`run_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='mysql 进程监控每日检查结果（按环境+节点）';
