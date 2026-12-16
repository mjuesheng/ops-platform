-- codex 权限审批记录：跟随会话展示、随会话删除
--
-- permission_id 是 codex 会话内的序号（不同会话可能都为 0），
-- 所以唯一键必须带上 session_id 和审批发起时间 asked_at。
CREATE TABLE IF NOT EXISTS `ops_ai_session_permission` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `session_id` varchar(64) NOT NULL COMMENT 'codex 会话 id（与 conversations 接口一致）',
  `permission_id` varchar(64) NOT NULL COMMENT '会话内权限序号',
  `asked_at` bigint NOT NULL DEFAULT 0 COMMENT '审批发起时间（毫秒时间戳）',
  `daemon_id` varchar(64) DEFAULT NULL,
  `tool` varchar(64) DEFAULT NULL COMMENT '权限类型，如 bash',
  `command` text COMMENT '命令/请求摘要',
  `decision` varchar(32) NOT NULL COMMENT 'accept / acceptForSession',
  `source` varchar(16) NOT NULL DEFAULT 'auto' COMMENT 'auto / manual',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_session_perm_asked` (`session_id`, `permission_id`, `asked_at`),
  KEY `idx_session_asked` (`session_id`, `asked_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='平台自动接收 codex 权限的审批记录';
