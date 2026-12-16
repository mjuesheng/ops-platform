-- 通用临时会话（人工介入用的临时会话框）
--
-- 场景：AI 会话里某一步需要人看一眼再决定（经验写入审核、冲突处置确认…）。
-- 技能脚本改完文件、算好索引后，**不直接 commit 推远端**，而是开一个会话，
-- 把待审内容放进来，然后返回；UI 上出现会话框，人点预设按钮推进；
-- 人在会话里给出决定后，AI 在同一条会话里继续调下一个脚本完成提交。
--
-- 为什么不是"技能进程挂住等人"：这里的执行主体是会话（AI 调脚本，脚本跑完就返回），
-- 没有常驻进程可以等。所以会话是**持久化的**，靠状态推进，不靠阻塞。
--
-- 生命周期：默认 3 天到期，ETL 每日清理。到期的会话：
--  - pending（还等人）→ expired，**不再允许作答**，避免人点了一个早已过时的确认；
--  - decided → 保留到期限后删除（留着是给人回看"当时批了什么"）。
--
-- 设计要点：
--  - kind: 会话类型（experience_review / conflict_decision / ...）。表通用，
--    新增一类介入只需多一个 kind 值，不加表不加接口。
--  - payload_json: 待审内容（如 diff、冲突文件清单）。**不得放凭据**。
--  - actions_json: 预设按钮 [{key,label,style,confirm_text}]。前端按它渲染按钮，
--    不在前端硬编码按钮，避免新增类型要改前端。
--  - decision: 人选的按钮 key；note 是人填的意见。
--  - 只有 status='pending' 且未过期才能作答（服务端强制，见 interaction_session.js）。
--  - expires_at 有索引，清理与"过期不可作答"都靠它。

CREATE TABLE IF NOT EXISTS `ops_interaction_session` (
  `session_id` CHAR(36) NOT NULL,
  `kind` VARCHAR(48) NOT NULL COMMENT '会话类型：experience_review/conflict_decision/...',
  `title` VARCHAR(255) NOT NULL COMMENT '会话框标题，给人看',
  `summary` TEXT NULL COMMENT '一句话说明要人决定什么',
  `payload_json` MEDIUMTEXT NULL COMMENT '待审内容（diff/文件清单等），不得含凭据',
  `actions_json` TEXT NULL COMMENT '预设按钮 [{key,label,style}]',
  `status` VARCHAR(24) NOT NULL DEFAULT 'pending' COMMENT 'pending/decided/expired/cancelled',
  `decision` VARCHAR(48) NULL COMMENT '人选的按钮 key',
  `note` TEXT NULL COMMENT '人的意见/说明',
  `decided_by` VARCHAR(128) NULL COMMENT '作答人工号',
  `decided_at` DATETIME NULL,
  `requested_by` VARCHAR(128) NULL COMMENT '发起人工号',
  `correlation_id` VARCHAR(128) NULL COMMENT '关联业务 id（如 job_id / target_id）',
  `expires_at` DATETIME NOT NULL COMMENT '到期后不可作答，并被清理',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`session_id`),
  KEY `idx_isess_status_expiry` (`status`, `expires_at`),
  KEY `idx_isess_kind_created` (`kind`, `created_at`),
  KEY `idx_isess_correlation` (`correlation_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='通用临时会话（人工介入：审批/决策，带生命周期）';
