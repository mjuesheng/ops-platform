-- ============================================================
-- 迁移文件: 001_init.sql
-- 说明: 初始建表，从 schema.sql 提取
-- 执行时间: 2026-04-01
-- 注意: 新数据库执行此迁移；有数据的数据库会自动标记为已执行
-- ============================================================

-- 环境表
CREATE TABLE IF NOT EXISTS `env_info` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `cluster_ip` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '集群IP',
  `version` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '版本',
  `cluster_version` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '集群版本',
  `arch` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '架构',
  `cpu_model` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'CPU型号',
  `storage_types` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '存储类型',
  `tags` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '标签',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '空闲' COMMENT '状态',
  `collect_enabled` tinyint(1) DEFAULT 0 COMMENT '启用定时采集',
  `inspect_enabled` tinyint(1) DEFAULT 0 COMMENT '启用自动巡检',
  `notify_enabled` tinyint(1) DEFAULT 0 COMMENT '启用自动通知',
  `collect_ips` text COLLATE utf8mb4_unicode_ci COMMENT '采集主机IP列表',
  `collect_password` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '采集密码',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_cluster_ip` (`cluster_ip`),
  KEY `idx_version` (`version`),
  KEY `idx_arch` (`arch`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='环境表';

-- 流水线/测试套表
CREATE TABLE IF NOT EXISTS `pipeline_info` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `pipeline_id` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '流水线ID(ObjectId)',
  `pipeline_num` int DEFAULT NULL COMMENT '流水线数字ID',
  `name` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '流水线名称',
  `product` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT 'HCI' COMMENT '产品名称',
  `version` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '版本号',
  `suite_type` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'performance' COMMENT '测试套类型',
  `tester` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '责任人',
  `desc` text COLLATE utf8mb4_unicode_ci COMMENT '描述',
  `path` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '流水线路径',
  `catalog` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '构建路径',
  `env_version` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '环境版本',
  `cpu_type` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'x86' COMMENT 'CPU类型',
  `module` text COLLATE utf8mb4_unicode_ci COMMENT '模块/用例标识',
  `tlx_tag` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'TL3' COMMENT 'TL级别',
  `feature` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '特性ID',
  `env_ip` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '执行环境IP',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '待执行' COMMENT '状态',
  `progress` int DEFAULT '0' COMMENT '进度0-100',
  `last_execution_id` int DEFAULT NULL COMMENT '最近执行ID',
  `last_execution_time` datetime DEFAULT NULL COMMENT '最近执行时间',
  `last_cost_seconds` int DEFAULT NULL COMMENT '最近执行耗时(秒)',
  `success_rate` varchar(16) DEFAULT '0%' COMMENT '成功率',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_name_version` (`name`, `version`),
  KEY `idx_pipeline_id` (`pipeline_id`),
  KEY `idx_version` (`version`),
  KEY `idx_suite_type` (`suite_type`),
  KEY `idx_status` (`status`),
  KEY `idx_env_ip` (`env_ip`),
  KEY `idx_tester` (`tester`(64))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='流水线/测试套表';

-- 问题表
CREATE TABLE IF NOT EXISTS `issue_info` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `issue_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '问题ID',
  `title` varchar(512) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '问题标题',
  `pipeline_id` int DEFAULT NULL COMMENT '关联流水线ID',
  `env_ip` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '环境IP',
  `severity` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT '中' COMMENT '严重程度',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT '待处理' COMMENT '状态',
  `owner` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '负责人',
  `description` text COLLATE utf8mb4_unicode_ci COMMENT '问题描述',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_issue_id` (`issue_id`),
  KEY `idx_pipeline_id` (`pipeline_id`),
  KEY `idx_env_ip` (`env_ip`),
  KEY `idx_status` (`status`),
  KEY `idx_owner` (`owner`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='问题表';

-- 巡检结果表
CREATE TABLE IF NOT EXISTS `inspection_result` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `env_ip` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '环境IP',
  `env_type` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'hci' COMMENT '环境类型',
  `start_time` datetime NOT NULL COMMENT '巡检开始时间',
  `end_time` datetime DEFAULT NULL COMMENT '巡检结束时间',
  `total_ulog` int DEFAULT 0 COMMENT '总操作数',
  `success_ulog` int DEFAULT 0 COMMENT '成功操作数',
  `fail_ulog` int DEFAULT 0 COMMENT '失败操作数',
  `timeout_ulog` int DEFAULT 0 COMMENT '超时操作数',
  `total_alert` int DEFAULT 0 COMMENT '告警数',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'completed' COMMENT '状态',
  `report` text COLLATE utf8mb4_unicode_ci COMMENT '巡检报告',
  `inspector` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '巡检人',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_env_ip` (`env_ip`),
  KEY `idx_create_time` (`create_time`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='巡检结果表';

-- 巡检日志表
CREATE TABLE IF NOT EXISTS `inspection_log` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `inspection_id` int NOT NULL COMMENT '巡检结果ID',
  `log_type` varchar(32) NOT NULL COMMENT '日志类型',
  `log_id` varchar(128) DEFAULT NULL COMMENT '原始日志ID',
  `occurrence_count` int DEFAULT 1 COMMENT '出现次数',
  `time_period` varchar(256) DEFAULT NULL COMMENT '时间段',
  `td_template` longtext COMMENT '问题模板',
  `hostname` varchar(256) DEFAULT NULL COMMENT '主机名',
  `target` varchar(512) DEFAULT NULL COMMENT '目标对象',
  `type` varchar(128) DEFAULT NULL COMMENT '类型',
  `description` text COMMENT '描述',
  `status` varchar(64) DEFAULT NULL COMMENT '状态',
  `errcode_tracing` varchar(512) DEFAULT NULL COMMENT '错误码',
  `experience_result` text DEFAULT NULL COMMENT '经验脚本执行结果',
  `experience_time` datetime DEFAULT NULL COMMENT '经验脚本执行时间',
  `object_type` varchar(128) DEFAULT NULL COMMENT '对象类型(SCP)',
  `object_name` varchar(256) DEFAULT NULL COMMENT '对象名称(SCP)',
  `action` varchar(128) DEFAULT NULL COMMENT '操作(SCP)',
  `state` varchar(64) DEFAULT NULL COMMENT '状态(SCP)',
  `ha_result` varchar(128) DEFAULT NULL COMMENT 'HA结果(SCP)',
  `error_code` varchar(128) DEFAULT NULL COMMENT '错误码(SCP)',
  `alarm_name` varchar(256) DEFAULT NULL COMMENT '告警名称',
  `severity_level` varchar(32) DEFAULT NULL COMMENT '告警级别',
  `suggestion` text COMMENT '处理建议',
  `group` varchar(128) DEFAULT NULL COMMENT '分组',
  `issue_url` varchar(512) DEFAULT NULL COMMENT '关联Issue链接',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_inspection_id` (`inspection_id`),
  KEY `idx_log_type` (`log_type`),
  KEY `idx_status` (`status`),
  KEY `idx_hostname` (`hostname`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='巡检日志表';

-- 流水线构建表
CREATE TABLE IF NOT EXISTS `pipeline_build` (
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
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_build_id` (`build_id`),
  KEY `idx_pipeline_id` (`pipeline_id`),
  KEY `idx_status` (`status`),
  KEY `idx_start_time` (`start_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='流水线构建表';

-- 用例失败记录表
CREATE TABLE IF NOT EXISTS `case_failure` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `pipeline_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '流水线ID(ObjectId)',
  `case_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '用例ID',
  `case_name` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '用例名称',
  `real_case_name` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '实际用例名称',
  `env_info` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '环境信息',
  `env_infos` text COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '环境信息列表',
  `failure_reason` text COLLATE utf8mb4_unicode_ci COMMENT '失败原因',
  `failure_type` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT '待确认' COMMENT '失败类型',
  `process_status` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT '待处理' COMMENT '处理状态',
  `failure_count` int DEFAULT 1 COMMENT '失败次数',
  `build_urls` text COLLATE utf8mb4_unicode_ci COMMENT '失败构建链接JSON',
  `build_times` text COLLATE utf8mb4_unicode_ci COMMENT '构建时间JSON',
  `pipeline_name` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '流水线名称',
  `td_template` text COLLATE utf8mb4_unicode_ci COMMENT 'Issue模板',
  `issue_url` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '关联Issue链接',
  `last_occurrence` datetime DEFAULT NULL COMMENT '最近发生时间',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_pipeline_id` (`pipeline_id`),
  KEY `idx_case_id` (`case_id`),
  KEY `idx_real_case_name` (`real_case_name`),
  KEY `idx_failure_type` (`failure_type`),
  KEY `idx_process_status` (`process_status`),
  KEY `idx_failure_count` (`failure_count`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用例失败记录表';

-- 用例执行结果表
CREATE TABLE IF NOT EXISTS `case_result` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `pipeline_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '流水线ID(ObjectId)',
  `build_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '构建ID',
  `case_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '用例ID',
  `case_name` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '原始用例名称',
  `real_case_name` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '实际用例名称',
  `env_info` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '环境信息',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '执行状态',
  `failure_reason` text COLLATE utf8mb4_unicode_ci COMMENT '失败原因',
  `build_url` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '构建链接',
  `start_time` datetime DEFAULT NULL COMMENT '开始时间',
  `end_time` datetime DEFAULT NULL COMMENT '结束时间',
  `execute_time` datetime DEFAULT NULL COMMENT '执行时间',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_pipeline_build_case` (`pipeline_id`, `build_id`, `case_id`),
  KEY `idx_pipeline_id` (`pipeline_id`),
  KEY `idx_build_id` (`build_id`),
  KEY `idx_case_id` (`case_id`),
  KEY `idx_real_case_name` (`real_case_name`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用例执行结果表';

-- 环境采集日志表
CREATE TABLE IF NOT EXISTS `env_collect_log` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `env_ip` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '环境集群IP',
  `task_id` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '采集任务ID',
  `collect_ips` text COLLATE utf8mb4_unicode_ci COMMENT '采集主机IP列表',
  `collect_log_date_range` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '日志时间范围',
  `special_collect_ids` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '采集专项',
  `collect_vm` tinyint(1) DEFAULT 0 COMMENT '是否采集虚拟机',
  `collect_core` tinyint(1) DEFAULT 0 COMMENT '是否采集core文件',
  `collect_kernel_core` tinyint(1) DEFAULT 0 COMMENT '是否采集内核core文件',
  `core_files` text COLLATE utf8mb4_unicode_ci COMMENT '采集的core文件列表',
  `download_link` varchar(1024) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '采集日志下载链接',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'pending' COMMENT '状态',
  `process` int DEFAULT 0 COMMENT '采集进度',
  `error_msg` text COLLATE utf8mb4_unicode_ci COMMENT '错误信息',
  `collect_date` date DEFAULT NULL COMMENT '采集日期',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_env_ip` (`env_ip`),
  KEY `idx_status` (`status`),
  KEY `idx_collect_date` (`collect_date`),
  KEY `idx_task_id` (`task_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='环境采集日志表';

-- 经验库表
CREATE TABLE IF NOT EXISTS `experience_library` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `name` varchar(128) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '经验名称',
  `problem_pattern` varchar(512) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '问题匹配模式',
  `script_file` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '脚本文件名',
  `script_command` text COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '脚本命令',
  `script_description` varchar(512) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '脚本作用描述',
  `script_params` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '脚本参数说明',
  `log_type_filter` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '适用的日志类型',
  `tags` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '标签',
  `enabled` tinyint(1) DEFAULT 1 COMMENT '是否启用',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_enabled` (`enabled`),
  KEY `idx_log_type` (`log_type_filter`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='经验库表';

-- 初始经验数据
INSERT INTO `experience_library` (`name`, `problem_pattern`, `script_file`, `script_command`, `script_description`, `script_params`, `log_type_filter`, `tags`, `enabled`) VALUES
('远程虚拟机启动失败诊断', '{"description_pattern":"远程虚拟机启动失败","type":"迁移虚拟机"}', 'check_vm_start.sh', NULL, '输出当前节点上执行qm start命令失败的原因', '["env_ip","node_ip"]', 'hci_ulog', 'HCI,虚拟机,迁移', 1);

-- 用户配置表
CREATE TABLE IF NOT EXISTS `user_config` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `config_key` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '配置键',
  `config_value` text COLLATE utf8mb4_unicode_ci COMMENT '配置值',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_config_key` (`config_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户配置表';

-- 报告信息表
CREATE TABLE IF NOT EXISTS `report_info` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `report_id` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '报告唯一ID',
  `filename` varchar(128) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '文件名',
  `name` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '报告名称',
  `description` text COLLATE utf8mb4_unicode_ci COMMENT '报告描述',
  `source` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '来源',
  `file_size` int DEFAULT 0 COMMENT '文件大小(字节)',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_report_id` (`report_id`),
  UNIQUE KEY `uk_filename` (`filename`),
  KEY `idx_create_time` (`create_time`),
  KEY `idx_source` (`source`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='报告信息表';

-- 流水线环境配置表
CREATE TABLE IF NOT EXISTS `pipeline_config` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `pipeline_id` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '流水线ID(CRH系统)',
  `pipeline_num` int DEFAULT NULL COMMENT '流水线数字ID',
  `pipeline_name` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '流水线名称',
  `env_ips` text COLLATE utf8mb4_unicode_ci COMMENT '环境IP列表',
  `type` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT 'official' COMMENT '流水线类型',
  `catalog` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '测试用例路径',
  `description` text COLLATE utf8mb4_unicode_ci COMMENT '描述',
  `tester` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '测试人员列表',
  `path` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '流水线路径',
  `version` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '版本',
  `ecloud_branch` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'ecloud分支',
  `testclaw_branch` varchar(128) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'testclaw分支',
  `epoch_branch` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'epoch分支',
  `cpu_type` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'x86' COMMENT 'CPU类型',
  `module` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '模块',
  `tlx_tag` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'TL级别',
  `feature` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '特性ID',
  `env_version` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'CRH配置的环境版本/IP列表',
  `concurrency` int DEFAULT NULL COMMENT '并发数',
  `xdist` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'pytest-xdist模式',
  `run_set` int DEFAULT NULL COMMENT '运行设置',
  `is_active` tinyint(1) DEFAULT 1 COMMENT '是否启用',
  `sync_time` datetime DEFAULT NULL COMMENT '同步时间',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_pipeline_name` (`pipeline_name`),
  KEY `idx_pipeline_id` (`pipeline_id`),
  KEY `idx_version` (`version`),
  KEY `idx_catalog` (`catalog`),
  KEY `idx_is_active` (`is_active`),
  KEY `idx_tlx_tag` (`tlx_tag`),
  KEY `idx_tester` (`tester`(64))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='流水线环境配置表';

-- 巡检项类型表
CREATE TABLE IF NOT EXISTS `inspection_item_types` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `code` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '巡检项代码',
  `name` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '巡检项名称',
  `icon` varchar(8) COLLATE utf8mb4_unicode_ci DEFAULT '📋' COMMENT '图标',
  `description` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '描述',
  `category` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT 'log' COMMENT '分类',
  `type` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'builtin' COMMENT '类型',
  `script_path` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '脚本路径',
  `script_params` text COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '脚本参数模板',
  `is_default` tinyint(1) DEFAULT 0 COMMENT '是否默认执行',
  `sort_order` int DEFAULT 0 COMMENT '排序顺序',
  `enabled` tinyint(1) DEFAULT 1 COMMENT '是否启用',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_code` (`code`),
  KEY `idx_enabled` (`enabled`),
  KEY `idx_category` (`category`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='巡检项类型表';

-- 巡检项执行记录表
CREATE TABLE IF NOT EXISTS `inspection_items` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `inspection_id` int NOT NULL COMMENT '巡检结果ID',
  `item_type_id` int NOT NULL COMMENT '巡检项类型ID',
  `item_code` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '巡检项代码',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'pending' COMMENT '状态',
  `result_count` int DEFAULT 0 COMMENT '发现数量',
  `result_summary` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '结果摘要',
  `start_time` datetime DEFAULT NULL COMMENT '开始时间',
  `end_time` datetime DEFAULT NULL COMMENT '结束时间',
  `error_msg` text COLLATE utf8mb4_unicode_ci COMMENT '错误信息',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_inspection_id` (`inspection_id`),
  KEY `idx_item_type_id` (`item_type_id`),
  KEY `idx_item_code` (`item_code`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='巡检项执行记录表';

-- 测试场景表
CREATE TABLE IF NOT EXISTS `test_scene` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `name` varchar(128) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '场景名称',
  `icon` varchar(8) COLLATE utf8mb4_unicode_ci DEFAULT '🎯' COMMENT '图标',
  `description` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '场景描述',
  `sort` int DEFAULT 0 COMMENT '排序顺序',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='测试场景表';

-- 测试场景流水线关联表
CREATE TABLE IF NOT EXISTS `test_scene_pipeline` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `scene_id` int NOT NULL COMMENT '场景ID',
  `pipeline_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '流水线ID',
  `add_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '添加时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_scene_pipeline` (`scene_id`, `pipeline_id`),
  KEY `idx_scene_id` (`scene_id`),
  KEY `idx_pipeline_id` (`pipeline_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='测试场景流水线关联表';