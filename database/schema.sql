-- ============================================================
-- AI性能测试框架 - 数据库建表SQL脚本
-- 数据库: dfx_ops_console
-- 更新时间: 2026-04-01
-- 说明: 整合所有表结构，支持流水线字段映射
-- ============================================================

-- 创建数据库
CREATE DATABASE IF NOT EXISTS dfx_ops_console DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

USE dfx_ops_console;

-- ============================================================
-- 表1: env_info (环境表)
-- 存储HCI测试环境信息
-- ============================================================
DROP TABLE IF EXISTS env_info;

CREATE TABLE `env_info` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `cluster_ip` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '集群IP',
  `collect_enabled` tinyint(1) DEFAULT 0 COMMENT '是否启用定时采集: 0否 1是',
  `inspect_enabled` tinyint(1) DEFAULT 0 COMMENT '是否启用自动巡检: 0否 1是',
  `notify_enabled` tinyint(1) DEFAULT 0 COMMENT '是否启用自动通知: 0否 1是',
  `testclaw_stability_enabled` tinyint(1) NOT NULL DEFAULT 0 COMMENT '是否启用TestClaw稳定性运维: 0否 1是',
  `testclaw_reliability_enabled` tinyint(1) NOT NULL DEFAULT 0 COMMENT '是否启用TestClaw可靠性运维: 0否 1是',
  `testclaw_stability_cron` varchar(64) DEFAULT NULL COMMENT 'TestClaw稳定性运维自定义cron，NULL使用全局',
  `testclaw_reliability_cron` varchar(64) DEFAULT NULL COMMENT 'TestClaw可靠性运维自定义cron，NULL使用全局',
  `log_server_ip` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '日志服务器IP',
  `collect_ips` text COLLATE utf8mb4_unicode_ci COMMENT '采集主机IP列表(逗号分隔)',
  `collect_password` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '采集密码',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_cluster_ip` (`cluster_ip`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='环境表';

-- ============================================================
-- 表3: pipeline_info (流水线/测试套表)
-- 存储流水线信息，一个流水线对应一个测试套
-- 字段映射自流水线脚本
-- ============================================================
DROP TABLE IF EXISTS pipeline_info;

CREATE TABLE `pipeline_info` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `pipeline_id` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '流水线ID(ObjectId)',
  `pipeline_num` int DEFAULT NULL COMMENT '流水线数字ID',
  `name` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '流水线名称',
  `product` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT 'HCI' COMMENT '产品名称',
  `version` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '版本号：6.11.3/6.12.0',
  `suite_type` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'performance' COMMENT '测试套类型：stability/reliability/performance',
  `tester` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '责任人/测试人员',
  `desc` text COLLATE utf8mb4_unicode_ci COMMENT '描述',
  `path` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '流水线路径',
  `catalog` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '构建路径(catalog)',
  `env_version` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '环境版本',
  `cpu_type` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'x86' COMMENT 'CPU类型：x86/aarch64',
  `module` text COLLATE utf8mb4_unicode_ci COMMENT '模块/用例标识',
  `tlx_tag` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'TL3' COMMENT 'TL级别',
  `feature` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '特性ID',
  `env_ip` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '执行环境IP',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '待执行' COMMENT '状态：待执行/执行中/暂停/已完成/失败/中断',
  `progress` int DEFAULT '0' COMMENT '进度0-100',
  `last_execution_id` int DEFAULT NULL COMMENT '最近执行ID',
  `last_execution_time` datetime DEFAULT NULL COMMENT '最近执行时间',
  `last_cost_seconds` int DEFAULT NULL COMMENT '最近执行耗时(秒)',
  `success_rate` varchar(16) DEFAULT '0%' COMMENT '成功率',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_name_version` (`name`, `version`),
  KEY `idx_pipeline_id` (`pipeline_id`),
  KEY `idx_version` (`version`),
  KEY `idx_suite_type` (`suite_type`),
  KEY `idx_status` (`status`),
  KEY `idx_env_ip` (`env_ip`),
  KEY `idx_tester` (`tester`(64))
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='流水线/测试套表';

-- ============================================================
-- 表7: issue_info (问题表)
-- 存储测试发现的问题
-- ============================================================
DROP TABLE IF EXISTS issue_info;

CREATE TABLE `issue_info` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `issue_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '问题ID',
  `title` varchar(512) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '问题标题',
  `pipeline_id` int DEFAULT NULL COMMENT '关联流水线ID',
  `env_ip` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '环境IP',
  `severity` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT '中' COMMENT '严重程度：高/中/低',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT '待处理' COMMENT '状态：待处理/处理中/已解决/已关闭',
  `owner` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '负责人',
  `description` text COLLATE utf8mb4_unicode_ci COMMENT '问题描述',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_issue_id` (`issue_id`),
  KEY `idx_pipeline_id` (`pipeline_id`),
  KEY `idx_env_ip` (`env_ip`),
  KEY `idx_status` (`status`),
  KEY `idx_owner` (`owner`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='问题表';

-- ============================================================
-- 表8: inspection_result (巡检结果表)
-- 存储环境巡检结果
-- ============================================================
DROP TABLE IF EXISTS inspection_result;

CREATE TABLE `inspection_result` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `env_ip` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '环境IP',
  `env_type` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'hci' COMMENT '环境类型: hci/scp',
  `start_time` datetime NOT NULL COMMENT '巡检开始时间',
  `end_time` datetime DEFAULT NULL COMMENT '巡检结束时间',
  `total_ulog` int DEFAULT 0 COMMENT '总操作数',
  `success_ulog` int DEFAULT 0 COMMENT '成功操作数',
  `fail_ulog` int DEFAULT 0 COMMENT '失败操作数',
  `timeout_ulog` int DEFAULT 0 COMMENT '超时/长耗时操作数',
  `total_alert` int DEFAULT 0 COMMENT '告警数',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'completed' COMMENT '状态: running/completed/failed',
  `report` text COLLATE utf8mb4_unicode_ci COMMENT '巡检报告',
  `inspector` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '巡检人',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  PRIMARY KEY (`id`),
  KEY `idx_env_ip` (`env_ip`),
  KEY `idx_create_time` (`create_time`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='巡检结果表';

-- ============================================================
-- 表9: inspection_log (巡检日志表)
-- 存储去重后的巡检日志，包含td_template字段
-- ============================================================
DROP TABLE IF EXISTS inspection_log;

CREATE TABLE `inspection_log` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `inspection_id` int NOT NULL COMMENT '巡检结果ID',
  `log_type` varchar(32) NOT NULL COMMENT '日志类型: hci_ulog/hci_alert/scp_ulog/scp_alert',
  `log_id` varchar(128) DEFAULT NULL COMMENT '原始日志ID',
  `occurrence_count` int DEFAULT 1 COMMENT '出现次数',
  `time_period` varchar(256) DEFAULT NULL COMMENT '时间段',
  `td_template` longtext COMMENT '问题模板(用于创建问题)',
  -- HCI ulog 字段
  `hostname` varchar(256) DEFAULT NULL COMMENT '主机名',
  `target` varchar(512) DEFAULT NULL COMMENT '目标对象',
  `type` varchar(128) DEFAULT NULL COMMENT '类型',
  `description` text COMMENT '描述',
  `status` varchar(64) DEFAULT NULL COMMENT '状态',
  `errcode_tracing` varchar(512) DEFAULT NULL COMMENT '错误码',
  `experience_result` text DEFAULT NULL COMMENT '经验脚本执行结果',
  `experience_time` datetime DEFAULT NULL COMMENT '经验脚本执行时间',
  -- SCP ulog 字段
  `object_type` varchar(128) DEFAULT NULL COMMENT '对象类型',
  `object_name` varchar(256) DEFAULT NULL COMMENT '对象名称',
  `action` varchar(128) DEFAULT NULL COMMENT '操作',
  `state` varchar(64) DEFAULT NULL COMMENT '状态(SCP)',
  `ha_result` varchar(128) DEFAULT NULL COMMENT 'HA结果',
  `error_code` varchar(128) DEFAULT NULL COMMENT '错误码(SCP)',
  -- SCP alert 字段
  `alarm_name` varchar(256) DEFAULT NULL COMMENT '告警名称',
  `severity_level` varchar(32) DEFAULT NULL COMMENT '告警级别',
  `suggestion` text COMMENT '处理建议',
  `group` varchar(128) DEFAULT NULL COMMENT '分组',
  `issue_url` varchar(512) DEFAULT NULL COMMENT '关联Issue链接',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  PRIMARY KEY (`id`),
  KEY `idx_inspection_id` (`inspection_id`),
  KEY `idx_log_type` (`log_type`),
  KEY `idx_status` (`status`),
  KEY `idx_hostname` (`hostname`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='巡检日志表';

-- ============================================================
-- 表10: pipeline_build (流水线构建表)
-- 存储流水线构建记录
-- ============================================================
DROP TABLE IF EXISTS pipeline_build;

CREATE TABLE `pipeline_build` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `pipeline_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '流水线ID(ObjectId)',
  `build_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '构建ID',
  `group_id` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '任务组ID',
  `build_number` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '构建编号',
  `status` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '构建状态',
  `start_time` datetime DEFAULT NULL COMMENT '开始时间',
  `end_time` datetime DEFAULT NULL COMMENT '结束时间',
  `duration` int DEFAULT NULL COMMENT '耗时(秒)',
  `build_url` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '构建链接',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_build_id` (`build_id`),
  KEY `idx_pipeline_id` (`pipeline_id`),
  KEY `idx_status` (`status`),
  KEY `idx_start_time` (`start_time`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='流水线构建表';

-- ============================================================
-- 表11: case_failure (用例失败记录表)
-- 存储用例失败记录及失败原因分析
-- ============================================================
DROP TABLE IF EXISTS case_failure;

CREATE TABLE `case_failure` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `pipeline_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '流水线ID(ObjectId)',
  `case_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '用例ID',
  `case_name` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '用例名称',
  `real_case_name` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '实际用例名称',
  `env_info` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '环境信息',
  `env_infos` text COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '环境信息列表(逗号分隔)',
  `failure_reason` text COLLATE utf8mb4_unicode_ci COMMENT '失败原因',
  `failure_type` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT '待确认' COMMENT '失败类型：待确认/产品问题/环境问题/脚本问题/已处理',
  `process_status` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT '待处理' COMMENT '处理状态：待处理/处理中/已解决',
  `failure_count` int DEFAULT 1 COMMENT '失败次数',
  `build_urls` text COLLATE utf8mb4_unicode_ci COMMENT '失败构建链接JSON数组',
  `build_times` text COLLATE utf8mb4_unicode_ci COMMENT '构建时间JSON数组',
  `pipeline_name` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '流水线名称',
  `td_template` text COLLATE utf8mb4_unicode_ci COMMENT 'Issue模板',
  `issue_url` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '关联Issue链接',
  `last_occurrence` datetime DEFAULT NULL COMMENT '最近发生时间',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  KEY `idx_pipeline_id` (`pipeline_id`),
  KEY `idx_case_id` (`case_id`),
  KEY `idx_real_case_name` (`real_case_name`),
  KEY `idx_failure_type` (`failure_type`),
  KEY `idx_process_status` (`process_status`),
  KEY `idx_failure_count` (`failure_count`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用例失败记录表';

-- ============================================================
-- 表12: case_result (用例执行结果表)
-- 存储所有用例执行结果（成功和失败）
-- ============================================================
DROP TABLE IF EXISTS case_result;

CREATE TABLE `case_result` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `pipeline_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '流水线ID(ObjectId)',
  `build_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '构建ID',
  `case_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '用例ID',
  `case_name` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '原始用例名称',
  `real_case_name` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '实际用例名称(解析后)',
  `env_info` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '环境信息',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '执行状态: passed/failed/broken',
  `failure_reason` text COLLATE utf8mb4_unicode_ci COMMENT '失败原因(仅失败时有)',
  `build_url` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '构建链接',
  `start_time` datetime DEFAULT NULL COMMENT '开始时间',
  `end_time` datetime DEFAULT NULL COMMENT '结束时间',
  `execute_time` datetime DEFAULT NULL COMMENT '执行时间',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_pipeline_build_case` (`pipeline_id`, `build_id`, `case_id`),
  KEY `idx_pipeline_id` (`pipeline_id`),
  KEY `idx_build_id` (`build_id`),
  KEY `idx_case_id` (`case_id`),
  KEY `idx_real_case_name` (`real_case_name`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用例执行结果表';

-- ============================================================
-- 表13: env_collect_log (环境采集日志表)
-- 存储环境日志采集记录和下载链接
-- ============================================================
DROP TABLE IF EXISTS env_collect_log;

CREATE TABLE `env_collect_log` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `env_ip` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '环境集群IP',
  `task_id` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '采集任务ID',
  `collect_ips` text COLLATE utf8mb4_unicode_ci COMMENT '采集主机IP列表(逗号分隔)',
  `collect_log_date_range` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '日志时间范围(开始日期,结束日期)',
  `special_collect_ids` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '采集专项(逗号分隔)',
  `collect_vm` tinyint(1) DEFAULT 0 COMMENT '是否采集虚拟机(0否1是)',
  `collect_core` tinyint(1) DEFAULT 0 COMMENT '是否采集core文件(0否1是)',
  `collect_kernel_core` tinyint(1) DEFAULT 0 COMMENT '是否采集内核core文件(0否1是)',
  `core_files` text COLLATE utf8mb4_unicode_ci COMMENT '采集的core文件列表(JSON格式)',
  `download_link` varchar(1024) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '采集日志下载链接',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'pending' COMMENT '状态: pending/running/success/failed',
  `process` int DEFAULT 0 COMMENT '采集进度(0-100)',
  `error_msg` text COLLATE utf8mb4_unicode_ci COMMENT '错误信息',
  `collect_date` date DEFAULT NULL COMMENT '采集日期(日志所属日期)',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  KEY `idx_env_ip` (`env_ip`),
  KEY `idx_status` (`status`),
  KEY `idx_collect_date` (`collect_date`),
  KEY `idx_task_id` (`task_id`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='环境采集日志表';

-- ============================================================
-- 表14: experience_library (经验库表)
-- 存储问题诊断脚本和经验
-- ============================================================
DROP TABLE IF EXISTS experience_library;

CREATE TABLE `experience_library` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `name` varchar(128) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '经验名称',
  `problem_pattern` varchar(512) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '问题匹配模式(JSON格式: {log_type, description_pattern, type, state})',
  `script_file` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '脚本文件名(从scripts目录读取)',
  `script_command` text COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '直接执行的脚本命令(当script_file为空时使用)',
  `script_description` varchar(512) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '脚本作用描述',
  `script_params` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '脚本参数说明(JSON格式)',
  `log_type_filter` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '适用的日志类型',
  `tags` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '标签(逗号分隔)',
  `enabled` tinyint(1) DEFAULT 1 COMMENT '是否启用: 0否 1是',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  KEY `idx_enabled` (`enabled`),
  KEY `idx_log_type` (`log_type_filter`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='经验库表';

-- 初始经验数据：远程虚拟机启动失败诊断
INSERT INTO `experience_library` (`name`, `problem_pattern`, `script_file`, `script_command`, `script_description`, `script_params`, `log_type_filter`, `tags`, `enabled`) VALUES
('远程虚拟机启动失败诊断', '{"description_pattern":"远程虚拟机启动失败","type":"迁移虚拟机"}', 'check_vm_start.sh', NULL, '输出当前节点上执行qm start命令失败的原因', '["env_ip","node_ip"]', 'hci_ulog', 'HCI,虚拟机,迁移', 1);

-- ============================================================
-- 表14: user_config (用户配置表)
-- 存储用户自定义配置（如默认版本、默认测试类型等）
-- ============================================================
CREATE TABLE IF NOT EXISTS `user_config` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `config_key` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '配置键',
  `config_value` text COLLATE utf8mb4_unicode_ci COMMENT '配置值',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_config_key` (`config_key`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户配置表';

-- ============================================================
-- 表15: report_info (报告信息表)
-- 存储SKILL生成的HTML报告元信息
-- ============================================================
CREATE TABLE IF NOT EXISTS `report_info` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `report_id` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '报告唯一ID(时间戳+随机串)',
  `filename` varchar(128) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '文件名',
  `name` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '报告名称(用户指定)',
  `description` text COLLATE utf8mb4_unicode_ci COMMENT '报告描述',
  `source` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '来源(如skill名称)',
  `file_size` int DEFAULT 0 COMMENT '文件大小(字节)',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_report_id` (`report_id`),
  UNIQUE KEY `uk_filename` (`filename`),
  KEY `idx_create_time` (`create_time`),
  KEY `idx_source` (`source`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='报告信息表';

-- ============================================================
-- 表16: pipeline_config (流水线环境配置表)
-- 存储流水线的环境配置信息
-- ============================================================
CREATE TABLE IF NOT EXISTS `pipeline_config` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `pipeline_id` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '流水线ID(CRH系统)',
  `pipeline_num` int DEFAULT NULL COMMENT '流水线数字ID',
  `pipeline_name` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '流水线名称',
  `env_ips` text COLLATE utf8mb4_unicode_ci COMMENT '环境IP列表(逗号分隔，手动配置)',
  `type` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT 'official' COMMENT '流水线类型：official/personal',
  `catalog` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '测试用例路径',
  `description` text COLLATE utf8mb4_unicode_ci COMMENT '描述',
  `tester` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '测试人员列表',
  `path` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '流水线路径',
  `version` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '版本',
  `ecloud_branch` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'ecloud分支',
  `testclaw_branch` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'testclaw分支',
  `epoch_branch` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'epoch分支',
  `cpu_type` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'x86' COMMENT 'CPU类型：x86/aarch64',
  `module` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '模块',
  `tlx_tag` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'TL级别',
  `feature` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '特性ID',
  `env_version` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'CRH配置的环境版本/IP列表',
  `concurrency` int DEFAULT NULL COMMENT '并发数',
  `xdist` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'pytest-xdist模式',
  `run_set` int DEFAULT NULL COMMENT '运行设置',
  `is_active` tinyint(1) DEFAULT 1 COMMENT '是否启用',
  `sync_time` datetime DEFAULT NULL COMMENT '同步时间',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_pipeline_name` (`pipeline_name`),
  KEY `idx_pipeline_id` (`pipeline_id`),
  KEY `idx_version` (`version`),
  KEY `idx_catalog` (`catalog`),
  KEY `idx_is_active` (`is_active`),
  KEY `idx_tlx_tag` (`tlx_tag`),
  KEY `idx_tester` (`tester`(64))
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='流水线环境配置表';

-- ============================================================
-- 表17: inspection_item_types (巡检项类型表)
-- 定义可执行的巡检项类型
-- ============================================================
CREATE TABLE IF NOT EXISTS `inspection_item_types` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `code` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '巡检项代码(唯一标识)',
  `name` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '巡检项名称',
  `icon` varchar(8) COLLATE utf8mb4_unicode_ci DEFAULT '📋' COMMENT '图标',
  `description` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '描述',
  `category` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT 'log' COMMENT '分类: log/system/storage/network',
  `type` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'builtin' COMMENT '类型: builtin=内置代码, script=外部脚本',
  `script_path` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '脚本路径(type=script时必填)',
  `script_params` text COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '脚本参数模板，支持变量: {env_ip}, {password}, {start_date}, {end_date}',
  `is_default` tinyint(1) DEFAULT 0 COMMENT '是否默认执行: 0否 1是',
  `sort_order` int DEFAULT 0 COMMENT '排序顺序',
  `enabled` tinyint(1) DEFAULT 1 COMMENT '是否启用: 0否 1是',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_code` (`code`),
  KEY `idx_enabled` (`enabled`),
  KEY `idx_category` (`category`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='巡检项类型表';

-- 注意：巡检项配置已迁移到 config/inspection_items.yaml
-- 服务启动时会自动从配置文件同步到数据库
-- 如需修改巡检项，请编辑 config/inspection_items.yaml

-- ============================================================
-- 表18: inspection_items (巡检项执行记录表)
-- 记录每次巡检中各巡检项的执行情况
-- ============================================================
CREATE TABLE IF NOT EXISTS `inspection_items` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `inspection_id` int NOT NULL COMMENT '巡检结果ID',
  `item_type_id` int NOT NULL COMMENT '巡检项类型ID',
  `item_code` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '巡检项代码',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'pending' COMMENT '状态: pending/running/completed/failed/skipped',
  `result_count` int DEFAULT 0 COMMENT '发现数量(如失败日志数、告警数)',
  `result_summary` text COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '结果摘要',
  `start_time` datetime DEFAULT NULL COMMENT '开始时间',
  `end_time` datetime DEFAULT NULL COMMENT '结束时间',
  `error_msg` text COLLATE utf8mb4_unicode_ci COMMENT '错误信息',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  KEY `idx_inspection_id` (`inspection_id`),
  KEY `idx_item_type_id` (`item_type_id`),
  KEY `idx_item_code` (`item_code`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='巡检项执行记录表';

-- ============================================================
-- 表19: test_scene (测试场景表)
-- 存储测试场景信息
-- ============================================================
CREATE TABLE IF NOT EXISTS `test_scene` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `name` varchar(128) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '场景名称',
  `icon` varchar(8) COLLATE utf8mb4_unicode_ci DEFAULT '🎯' COMMENT '图标',
  `description` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '场景描述',
  `sort` int DEFAULT 0 COMMENT '排序顺序',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_name` (`name`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='测试场景表';

-- ============================================================
-- 表20: test_scene_pipeline (测试场景流水线关联表)
-- 存储测试场景与流水线的关联关系
-- ============================================================
CREATE TABLE IF NOT EXISTS `test_scene_pipeline` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `scene_id` int NOT NULL COMMENT '场景ID',
  `pipeline_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '流水线ID',
  `add_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '添加时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_scene_pipeline` (`scene_id`, `pipeline_id`),
  KEY `idx_scene_id` (`scene_id`),
  KEY `idx_pipeline_id` (`pipeline_id`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='测试场景流水线关联表';
