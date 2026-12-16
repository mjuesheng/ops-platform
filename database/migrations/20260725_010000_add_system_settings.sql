-- 系统设置表：存放 CRH 同步开关等全局配置
-- key/value 模型，简单灵活，避免每次加设置都改表结构

CREATE TABLE IF NOT EXISTS `system_settings` (
  `key` varchar(64) NOT NULL COMMENT '设置项 key',
  `value` varchar(500) DEFAULT NULL COMMENT '设置项 value（字符串存）',
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `update_by` varchar(64) DEFAULT NULL COMMENT '修改人',
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='系统设置';

-- 默认值：失败原因分类同步到流水线 = 关闭（避免全量同步 10000+ 条记录）
INSERT INTO `system_settings` (`key`, `value`) VALUES
  ('sync_failure_to_crh', 'false'),
  ('crh_token', ''),
  ('crh_auth', '')
ON DUPLICATE KEY UPDATE `key` = `key`;
