-- 异常状态机 v2：问题项（item）+ 动作（action）两张表
--
-- 取代 ops_anomaly_review / ops_anomaly_correction 承担的"入口与阶段"职责。
-- 那两张表保留为审计流水，不再参与阶段判定（deriveStage 只看本表两张）。
--
-- 设计依据 docs/design/anomaly-state-machine-v2.md §3

CREATE TABLE IF NOT EXISTS `ops_anomaly_item` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `result_id` VARCHAR(64) NOT NULL COMMENT '发生在哪一次检查',
  `anomaly_id` BIGINT NOT NULL,
  -- 入口分组：按入库时的 verdict 定，只决定默认给哪个入口，不是流程阶段。
  -- 是派生值，存下来只为列表筛选方便；verdict 变了要跟着重算。
  `entry_group` VARCHAR(16) NOT NULL COMMENT 'review=待审核组 / correct=不用审核组',
  -- 处理阶段。唯一来源是 deriveStage()，禁止手写 UPDATE（见 §3.3）。
  `stage` VARCHAR(32) NOT NULL,
  -- 诊断的三种形态，不能用布尔值：undetermined 和 settled 必须能区分，
  -- 否则「为什么定不了、差什么信息」在状态上看不出来（§3.1）。
  `diagnose_state` VARCHAR(16) NOT NULL DEFAULT 'none'
    COMMENT 'none=没诊断过 / undetermined=诊断过但定不了性 / settled=诊断出确定趋向',
  `diagnose_summary_json` JSON NULL COMMENT '诊断结果：趋向/可信度/证据/待定说明',
  `cluster_ip` VARCHAR(64) NULL COMMENT '冗余自 results，供按环境筛选',
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uk_item` (`result_id`, `anomaly_id`),
  KEY `idx_stage` (`stage`),
  KEY `idx_result` (`result_id`),
  KEY `idx_cluster` (`cluster_ip`, `stage`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='异常问题项（一次检查里的一条异常）';

CREATE TABLE IF NOT EXISTS `ops_anomaly_action` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `item_id` BIGINT NOT NULL,
  -- 记录的是**人对这条异常做的决定**，不是"待下发的执行队列"：
  -- 大部分动作随批下发（queued → running → 结果态），
  -- 但 close_ignore 永远不过执行机，直接落 ignored 终态。
  `action` VARCHAR(32) NOT NULL
    COMMENT 'diagnose/gen_issue_draft/gen_exp_draft/revise_issue/revise_exp/submit_issue/submit_exp/change_disposition/close_ignore',
  `dispatchable` TINYINT(1) NOT NULL DEFAULT 1 COMMENT '0=不经过执行机（仅 close_ignore）',
  -- 同一动作组内的执行序号。组内的顺序约束由此保证（§1.4）：
  --   revise_* 必须在 submit_* 之前；change_disposition 必须在 diagnose 之前。
  `seq` INT NOT NULL DEFAULT 0,
  `group_id` VARCHAR(64) NULL COMMENT '同一次点击产生的动作组',
  `state` VARCHAR(32) NOT NULL DEFAULT 'queued',
  `batch_id` BIGINT NULL,
  `receipt_id` VARCHAR(64) NULL,
  `note` VARCHAR(1024) NULL COMMENT '驳回理由 / 修改建议 / 补充信息',
  `target_disposition` VARCHAR(32) NULL,
  `target_verdict` VARCHAR(32) NULL,
  `artifact_id` BIGINT NULL COMMENT '产出物（草稿/提交结果）在 ops_anomaly_artifact 的 id',
  `error_text` TEXT NULL,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  `finished_at` DATETIME NULL,
  KEY `idx_item` (`item_id`, `seq`),
  KEY `idx_state` (`state`),
  KEY `idx_batch` (`batch_id`),
  KEY `idx_group` (`group_id`),
  UNIQUE KEY `uk_receipt_id` (`receipt_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='异常动作（人对一条异常做的决定及其执行状态）';

-- 产物表补一列指回产生它的动作，便于按动作查草稿/提交结果
ALTER TABLE `ops_anomaly_artifact`
  ADD COLUMN `action_id` BIGINT NULL COMMENT '产生该产物的动作 id' AFTER `correction_id`,
  ADD KEY `idx_action` (`action_id`);
