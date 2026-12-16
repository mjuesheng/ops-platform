-- 通用配置表（key-value 存储，用于周报模板配置等）
CREATE TABLE IF NOT EXISTS `config` (
  `key` varchar(128) NOT NULL COMMENT '配置键',
  `value` text COMMENT '配置值（JSON）',
  `updated_at` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='通用配置表';
