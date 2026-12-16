-- 升级记录表
CREATE TABLE IF NOT EXISTS `upgrade_record` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '自增ID',
  `cluster_ip` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '集群IP',
  `upgrade_file` varchar(512) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '升级文件路径',
  `timeout_minutes` int DEFAULT 180 COMMENT '升级超时时间(分钟)',
  `username` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT 'admin' COMMENT '登录用户名',
  `password` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT '' COMMENT '登录密码(加密存储)',
  `status` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT 'pending' COMMENT '状态: pending/running/paused/completed/failed',
  `product` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '产品类型',
  `product_version` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '产品版本',
  `error_msg` text COLLATE utf8mb4_unicode_ci COMMENT '错误信息',
  `start_time` datetime DEFAULT NULL COMMENT '开始时间',
  `end_time` datetime DEFAULT NULL COMMENT '结束时间',
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  PRIMARY KEY (`id`),
  KEY `idx_cluster_ip` (`cluster_ip`),
  KEY `idx_status` (`status`),
  KEY `idx_start_time` (`start_time`)
) ENGINE=InnoDB AUTO_INCREMENT=1 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='升级记录表';