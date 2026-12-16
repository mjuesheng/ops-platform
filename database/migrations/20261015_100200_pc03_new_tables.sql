-- P-C / S03-S06：新增表（机器快照、反馈事件、经验草案、持久动作、动作回执、技能目标/制品/登记）
--
-- 全部 CREATE TABLE IF NOT EXISTS，重复执行安全。字段与方案 §6.1-§6.6/§9.9 对齐。

-- 1) 机器快照（追加式，不改历史）
CREATE TABLE IF NOT EXISTS `testclaw_anomaly_machine_snapshot` (
  `snapshot_id` BIGINT NOT NULL AUTO_INCREMENT,
  `canonical_anomaly_id` BIGINT NULL COMMENT '规范行（过渡可空）',
  `original_anomaly_id` BIGINT NULL COMMENT '原异常行',
  `result_id` VARCHAR(128) NULL,
  `machine_revision` BIGINT NOT NULL DEFAULT 0,
  `source_hash` CHAR(64) NULL,
  `raw_data` JSON NULL COMMENT '本次机器字段原样',
  `snapshot_origin` VARCHAR(24) NOT NULL DEFAULT 'report_v2' COMMENT 'legacy_backfill/report_v2',
  `captured_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`snapshot_id`),
  KEY `idx_machine_snap_anomaly` (`original_anomaly_id`, `captured_at`),
  KEY `idx_machine_snap_result` (`result_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='异常机器字段快照（追加，不改历史）';

-- 2) 人工反馈事件
CREATE TABLE IF NOT EXISTS `anomaly_feedback_event` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `anomaly_id` BIGINT NOT NULL,
  `event_type` VARCHAR(32) NOT NULL COMMENT 'explain/defer/link_issue/link_td/confirm_ops_assessment/record_developer_outcome/record_root_cause/revise_outcome',
  `payload_json` JSON NULL,
  `judgment_subject` VARCHAR(128) NULL COMMENT '判断主体',
  `judgment_source` VARCHAR(32) NULL COMMENT 'ops_opinion/developer_direct/developer_transcribed/developer_ai_analysis',
  `source_ref` VARCHAR(512) NULL,
  `operator` VARCHAR(128) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_feedback_anomaly` (`anomaly_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='异常人工反馈事件（追加）';

-- 3) 经验草案
CREATE TABLE IF NOT EXISTS `anomaly_experience_draft` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `anomaly_id` BIGINT NULL,
  `result_id` VARCHAR(128) NULL,
  `source_uuid` VARCHAR(64) NULL,
  `operation` VARCHAR(16) NOT NULL DEFAULT 'create' COMMENT 'create/update/deactivate',
  `target_experience_id` VARCHAR(80) NULL,
  `expected_base_knowledge_revision` VARCHAR(80) NULL,
  `status` VARCHAR(32) NOT NULL DEFAULT 'draft' COMMENT 'generating/draft/approved/publishing/published/failed/rejected/publish_failed',
  `draft_version` BIGINT NOT NULL DEFAULT 0,
  `draft_content_json` LONGTEXT NULL,
  `canonical_content` LONGBLOB NULL COMMENT '规范 UTF-8 原字节',
  `content_hash` CHAR(64) NULL,
  `experience_id` VARCHAR(80) NULL COMMENT '第一次渲染前分配并沿用',
  `render_status` VARCHAR(16) NOT NULL DEFAULT 'pending' COMMENT 'pending/running/ready/failed',
  `render_action_id` CHAR(36) NULL,
  `rendered_version` BIGINT NULL,
  `renderer_version` VARCHAR(40) NULL,
  `renderer_artifact_hash` CHAR(64) NULL,
  `markdown_bytes` LONGBLOB NULL COMMENT '确定性原字节',
  `markdown_preview` LONGTEXT NULL COMMENT '仅展示',
  `markdown_hash` CHAR(64) NULL,
  `render_error_code` VARCHAR(64) NULL,
  `render_error_message` TEXT NULL,
  `verification_required` TINYINT NOT NULL DEFAULT 0,
  `verification_support` VARCHAR(32) NULL,
  `verification_plan_bytes` LONGBLOB NULL,
  `verification_plan_hash` CHAR(64) NULL,
  `plan_compiler_version` VARCHAR(40) NULL,
  `plan_compiler_artifact_hash` CHAR(64) NULL,
  `source_hash` CHAR(64) NULL,
  `source_machine_revision` BIGINT NULL,
  `source_feedback_event_id` BIGINT NULL,
  `source_feedback_version` BIGINT NULL,
  `generation_action_id` CHAR(36) NULL,
  `approved_version` BIGINT NULL,
  `approved_hash` CHAR(64) NULL,
  `approved_by` VARCHAR(128) NULL,
  `approved_at` DATETIME NULL,
  `review_note` TEXT NULL,
  `approval_identity_assurance` VARCHAR(32) NULL,
  `approval_record_id` VARCHAR(128) NULL,
  `approved_bundle_bytes` LONGBLOB NULL,
  `approved_bundle_hash` CHAR(64) NULL,
  `publish_action_id` CHAR(36) NULL,
  `published_experience_id` VARCHAR(80) NULL,
  `source_commit` VARCHAR(64) NULL,
  `knowledge_revision` VARCHAR(80) NULL,
  `expected_code_revision` VARCHAR(80) NULL,
  `source_refs_json` JSON NULL,
  `artifact_id` VARCHAR(80) NULL,
  `publish_stage` VARCHAR(40) NULL,
  `target_results_json` LONGTEXT NULL,
  `last_error_code` VARCHAR(64) NULL,
  `last_error_message` TEXT NULL,
  `created_by` VARCHAR(128) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_draft_generation_action` (`generation_action_id`),
  KEY `idx_draft_anomaly` (`anomaly_id`, `created_at`),
  KEY `idx_draft_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='经验草案（内容与审批状态）';

-- 4) 持久动作
CREATE TABLE IF NOT EXISTS `ops_ai_action` (
  `id` CHAR(36) NOT NULL,
  `action_type` VARCHAR(48) NOT NULL COMMENT 'generate_experience/render_experience/publish_experience/prepare_product_knowledge/render_product_knowledge/publish_product_knowledge/register_skill_target/install_skill_package/probe_skill_target/rollback_skill_package',
  `anomaly_id` BIGINT NULL,
  `draft_id` BIGINT NULL,
  `draft_version` BIGINT NULL,
  `product_knowledge_draft_id` BIGINT NULL,
  `status` VARCHAR(24) NOT NULL DEFAULT 'queued' COMMENT 'queued/dispatched/running/reconciling/succeeded/failed/cancelled',
  `execution_mode` VARCHAR(16) NOT NULL DEFAULT 'execute' COMMENT 'execute/reconcile',
  `activation_target` VARCHAR(128) NULL,
  `target_id` VARCHAR(128) NULL,
  `requested_by` VARCHAR(128) NULL,
  `idempotency_key` VARCHAR(191) NULL,
  `input_json` LONGTEXT NULL COMMENT '必要上下文（不含凭据）',
  `input_hash` CHAR(64) NULL,
  `attempt_no` INT NOT NULL DEFAULT 0,
  `business_key` VARCHAR(191) NULL,
  `claim_request_id` CHAR(36) NULL,
  `attempt_token_hash` CHAR(64) NULL,
  `execution_session_id` VARCHAR(128) NULL,
  `lease_owner` VARCHAR(128) NULL,
  `lease_expires_at` DATETIME NULL,
  `next_retry_at` DATETIME NULL,
  `result_json` LONGTEXT NULL,
  `error_code` VARCHAR(64) NULL,
  `error_message` TEXT NULL,
  `started_at` DATETIME NULL,
  `finished_at` DATETIME NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_action_business_key` (`business_key`),
  KEY `idx_action_status_next` (`status`, `next_retry_at`),
  KEY `idx_action_draft` (`draft_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='持久 AI 动作';

-- 5) 动作回执（原 ACK 保存）
CREATE TABLE IF NOT EXISTS `ops_action_receipt` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `action_id` CHAR(36) NOT NULL,
  `attempt_no` INT NOT NULL,
  `input_hash` CHAR(64) NULL,
  `result_hash` CHAR(64) NULL,
  `accepted_status` VARCHAR(24) NULL,
  `accepted_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `receipt_json` LONGTEXT NULL COMMENT '原精确 ACK/结果引用',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_receipt_ack` (`action_id`, `attempt_no`, `result_hash`),
  KEY `idx_receipt_action` (`action_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='动作回执（保留原精确 ACK）';

-- 6) 技能目标
CREATE TABLE IF NOT EXISTS `ops_skill_target` (
  `target_id` VARCHAR(128) NOT NULL,
  `backend_id` VARCHAR(128) NULL,
  `framework` VARCHAR(32) NULL,
  `adapter_version` VARCHAR(32) NULL,
  `management_mode` VARCHAR(24) NOT NULL DEFAULT 'managed' COMMENT 'managed/imported_legacy',
  `status` VARCHAR(24) NOT NULL DEFAULT 'pending' COMMENT 'pending/ready/degraded/unsupported',
  `capabilities_json` JSON NULL,
  `service_subject_ref` VARCHAR(255) NULL,
  `launcher_ref` VARCHAR(512) NULL,
  `managed_root_ref` VARCHAR(512) NULL,
  `artifact_id` VARCHAR(80) NULL,
  `code_revision` VARCHAR(80) NULL,
  `knowledge_revision` VARCHAR(80) NULL,
  `reader_protocol_version` VARCHAR(40) NULL,
  `last_probe_at` DATETIME NULL,
  `evidence_ref` VARCHAR(512) NULL,
  `created_by` VARCHAR(128) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`target_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='技能执行目标';

-- 7) 技能制品
CREATE TABLE IF NOT EXISTS `ops_skill_artifact` (
  `artifact_id` CHAR(64) NOT NULL COMMENT '精确包 hash 主键',
  `package_id` VARCHAR(80) NULL,
  `code_revision` VARCHAR(80) NULL,
  `knowledge_revision` VARCHAR(80) NULL,
  `source_refs_json` JSON NULL,
  `manifest_hash` CHAR(64) NULL,
  `byte_size` BIGINT NULL,
  `storage_key` VARCHAR(512) NULL,
  `verify_status` VARCHAR(24) NOT NULL DEFAULT 'pending',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`artifact_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='技能完整包制品';

-- 8) 技能登记（一次接入）
CREATE TABLE IF NOT EXISTS `ops_skill_enrollment` (
  `enrollment_id` CHAR(36) NOT NULL,
  `target_id` VARCHAR(128) NULL,
  `backend_id` VARCHAR(128) NULL,
  `requested_by` VARCHAR(128) NULL,
  `code_hash` CHAR(64) NULL COMMENT '一次接入码 hash',
  `seed_artifact_id` CHAR(64) NULL,
  `expires_at` DATETIME NULL,
  `consumed_at` DATETIME NULL,
  `status` VARCHAR(24) NOT NULL DEFAULT 'pending' COMMENT 'pending/consumed/expired',
  `bootstrap_action_id` CHAR(36) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`enrollment_id`),
  KEY `idx_enroll_status` (`status`, `expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='技能目标一次接入登记';
