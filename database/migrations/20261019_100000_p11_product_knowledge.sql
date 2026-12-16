-- P11 / S11：产品知识维护（独立草案表 + 发布目标结果表）
--
-- 与经验草案（anomaly_experience_draft）语义独立：产品知识为 HCI/SCP/SKE 白皮书知识卡，
-- 走独立的 K01-K05 管线与 prepare/render/publish_product_knowledge 三类动作。
-- 复用通用动作基座 ops_ai_action / ops_action_receipt（不新建动作表）。
--
-- 全部 CREATE TABLE IF NOT EXISTS，重复执行安全（migration_lock 只记录、MySQL DDL 隐式提交）。

-- 1) 产品知识草案（版本化、可审核、可发布的批次）
CREATE TABLE IF NOT EXISTS `product_knowledge_draft` (
  `id` BIGINT NOT NULL AUTO_INCREMENT COMMENT '与 ops_ai_action.product_knowledge_draft_id(bigint) 对齐',
  `product_id` VARCHAR(32) NOT NULL COMMENT '规范产品枚举：hci/scp/ske',
  `operation` VARCHAR(16) NOT NULL DEFAULT 'import' COMMENT 'import/update/withdraw/restore',
  `version` VARCHAR(64) NOT NULL COMMENT '目标产品知识版本',
  `status` VARCHAR(24) NOT NULL DEFAULT 'draft_prepare'
    COMMENT 'draft_prepare/draft/rejected/approved/publishing/published/publish_failed/failed',
  `draft_version` BIGINT NOT NULL DEFAULT 0 COMMENT '乐观并发；每次编辑 +1',
  `source_revision` VARCHAR(64) NULL COMMENT '来源修订标识',
  `source_scope` VARCHAR(128) NULL COMMENT '来源范围（产品内分区）',
  `source_refs_json` JSON NULL COMMENT '已登记的来源清单（含 source_file_hash）',
  `source_batch_hash` CHAR(64) NULL COMMENT '来源批次哈希（幂等建草案键）',
  `builder_version` VARCHAR(40) NULL,
  `builder_artifact_hash` CHAR(64) NULL,
  `intent_json` JSON NULL COMMENT '建草案意图（model-supplied 下载 URL 落此并校验拦截）',
  `canonical_json` LONGTEXT NULL COMMENT '规范草案内容（知识卡集合）',
  `canonical_hash` CHAR(64) NULL,
  `card_list_json` LONGTEXT NULL COMMENT '卡片清单 + 每卡哈希',
  `gaps_json` JSON NULL COMMENT '覆盖缺口（K04 展示）',
  `expected_base_knowledge_revision` VARCHAR(80) NULL COMMENT '发布时的基线知识修订',
  `render_status` VARCHAR(16) NOT NULL DEFAULT 'pending' COMMENT 'pending/running/ready/failed',
  `rendered_version` BIGINT NULL,
  `renderer_version` VARCHAR(40) NULL,
  `renderer_artifact_hash` CHAR(64) NULL,
  `rendered_files_json` LONGTEXT NULL COMMENT '渲染产物文件清单（path/hash/bytes 哈希）',
  `file_list_hash` CHAR(64) NULL COMMENT '文件清单哈希（审核绑定）',
  `prepare_action_id` CHAR(36) NULL,
  `render_action_id` CHAR(36) NULL,
  `approved_version` BIGINT NULL,
  `approved_hash` CHAR(64) NULL,
  `approved_file_list_hash` CHAR(64) NULL,
  `approved_bundle_hash` CHAR(64) NULL COMMENT '冻结 bundle 整包哈希',
  `approved_bundle_manifest_json` LONGTEXT NULL COMMENT '冻结 bundle 清单（文件集 + 哈希 + 来源）',
  `approved_by` VARCHAR(128) NULL,
  `approved_at` DATETIME NULL,
  `review_note` VARCHAR(1024) NULL,
  `approval_identity_assurance` VARCHAR(24) NULL COMMENT '已验证身份强度标记',
  `approval_record_id` VARCHAR(64) NULL,
  `approved_product_scope` VARCHAR(32) NULL COMMENT '审核人放行的产品范围',
  `reviewer_role` VARCHAR(48) NULL COMMENT 'product_knowledge_reviewer',
  `publish_targets_json` JSON NULL COMMENT '发布目标清单',
  `publish_action_id` CHAR(36) NULL,
  `product_publish_id` VARCHAR(80) NULL COMMENT '一次发布唯一键（子动作 install 幂等）',
  `published_files_json` LONGTEXT NULL,
  `published_file_list_hash` CHAR(64) NULL,
  `published_batch_hash` CHAR(64) NULL,
  `knowledge_revision` VARCHAR(80) NULL COMMENT '技能侧回执的知识修订',
  `product_sub_revision` VARCHAR(80) NULL COMMENT '技能侧回执的产品子修订',
  `per_target_result_json` JSON NULL,
  `origin_source_check_action_id` CHAR(36) NULL COMMENT '来自 K05 只读来源检查的动作',
  `supersedes_draft_id` BIGINT NULL COMMENT '被本批次取代的草案 id',
  `last_error_code` VARCHAR(48) NULL,
  `last_error_message` VARCHAR(1024) NULL,
  `created_by` VARCHAR(128) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_pkd_publish_id` (`product_publish_id`),
  UNIQUE KEY `uk_pkd_origin_source_check` (`origin_source_check_action_id`),
  KEY `idx_pkd_product` (`product_id`, `status`, `created_at`),
  KEY `idx_pkd_source_batch` (`product_id`, `source_scope`, `source_batch_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='产品知识草案（版本化批次，P11）';

-- 2) 产品知识发布目标结果
CREATE TABLE IF NOT EXISTS `product_publish_target_result` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `product_publish_id` VARCHAR(80) NOT NULL,
  `target_id` VARCHAR(128) NOT NULL,
  `install_action_id` CHAR(36) NULL,
  `status` VARCHAR(24) NOT NULL DEFAULT 'pending'
    COMMENT 'pending/queued/running/succeeded/failed',
  `probe_json` JSON NULL COMMENT '目标端探针回执',
  `error_code` VARCHAR(48) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_pptr_publish_target` (`product_publish_id`, `target_id`),
  KEY `idx_pptr_action` (`install_action_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='产品知识发布目标结果（P11）';
