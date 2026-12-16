-- AI 失败分析结果表
-- 配合失败分析功能：按 (pipeline_id, normalized_signature) 分组分析一次，
-- 同根因失败 10 次 = 1 条记录（failure_count=10），不重复跑 LLM。
-- 参考设计：docs/specs/2026-07-26-ai-failure-analysis-design.md

CREATE TABLE IF NOT EXISTS `case_failure_ai_analysis` (
  `id` INT PRIMARY KEY AUTO_INCREMENT,
  `pipeline_id` VARCHAR(64) NOT NULL COMMENT '流水线 ID',
  `signature` VARCHAR(255) NOT NULL COMMENT 'normalize_failure_reason 归并后的 signature',
  `inspection_id` INT COMMENT '首次分析时关联的巡检 ID',
  `failure_count` INT NOT NULL DEFAULT 0 COMMENT '同 signature 失败次数（每次更新）',
  `case_name` VARCHAR(255) COMMENT '归并后的用例名（SUBSTRING_INDEX 后）',
  `failure_reason` TEXT COMMENT '代表记录的原始 failure_reason',
  `test_repo` VARCHAR(500) COMMENT '测试仓库 URL',
  `test_branch` VARCHAR(128) COMMENT '测试分支',
  `test_file` VARCHAR(500) COMMENT '触发失败的测试文件路径',
  `test_method` VARCHAR(255) COMMENT '失败用例方法名（如 test_scp_stability_tenant_vm_high）',
  `last_step_line` INT COMMENT '日志里最后执行的 CASE_STEP 行号',
  `last_step_desc` VARCHAR(500) COMMENT '最后执行步骤描述',
  `error_type` VARCHAR(128) COMMENT '异常类型（如 AttributeError）',
  `suspected_root_cause` TEXT COMMENT 'LLM 输出的根因',
  `fix_commit` VARCHAR(64) COMMENT '修复 commit hash',
  `fix_commit_message` TEXT COMMENT '修复 commit message',
  `fix_author` VARCHAR(128) COMMENT '修复作者',
  `fix_date` DATETIME COMMENT '修复时间',
  `fix_status` ENUM('fixed', 'unfixed', 'unknown') DEFAULT 'unknown' COMMENT '修复状态',
  `llm_raw_response` TEXT COMMENT 'LLM 完整响应，调试用',
  `analysis_status` ENUM('success', 'failed', 'pending') DEFAULT 'pending' COMMENT '分析状态',
  `error_msg` TEXT COMMENT '分析失败时的错误原因',
  `analysis_time` DATETIME COMMENT '分析完成时间',
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uk_pipeline_signature` (`pipeline_id`, `signature`),
  INDEX `idx_inspection` (`inspection_id`),
  INDEX `idx_pipeline` (`pipeline_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='AI 失败分析结果';
