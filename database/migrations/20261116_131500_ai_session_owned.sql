-- 平台会话归属：自动审批只放行平台自己发起过的会话（含子会话）
--
-- 内存白名单在服务重启后会丢，长会话继续跑时审批就没人接了
-- （实测：重启后白名单为空，shenma 页面开着才有人点，平台审批记录不增长）。
-- 所以把归属落库，touchDevice 时恢复。
CREATE TABLE IF NOT EXISTS `ops_ai_session_owned` (
  `session_id` varchar(64) NOT NULL COMMENT 'codex 会话 id',
  `daemon_id` varchar(64) NOT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_seen_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`session_id`),
  KEY `idx_daemon_seen` (`daemon_id`, `last_seen_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  COMMENT='平台发起过 prompt 的会话（自动审批白名单）';

-- 历史兜底：已经有过审批记录的会话，一定是平台放行过的，补登记
INSERT IGNORE INTO `ops_ai_session_owned` (`session_id`, `daemon_id`)
SELECT DISTINCT `session_id`, `daemon_id`
  FROM `ops_ai_session_permission`
 WHERE `daemon_id` IS NOT NULL;
