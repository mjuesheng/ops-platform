-- 批次表区分两代模型
--
-- v1：按审核行/纠正行组批，条目记在 ops_anomaly_review.batch_id /
--     ops_anomaly_correction.batch_id（旧模型，保留下线期作审计）。
-- v2：按问题项的动作组组批，条目记在 ops_anomaly_action.batch_id，
--     提示词每行带 action_id，回执按 action_id 对账。
--
-- 为什么要区分：两者共用一张 ops_review_batch，进度面板要能同时显示；
-- 清空重建 v1 过程表时按 model 过滤，不会误伤 v2 的批次。
-- 另外 v2 的 ""完成"" 判定看的是动作状态（deriveStage），不是行的
-- processing_state，混在一起重算会让两套口径互相干扰。

ALTER TABLE `ops_review_batch`
  ADD COLUMN `model` VARCHAR(8) NOT NULL DEFAULT 'v1'
    COMMENT 'v1=审核/纠正行组批 / v2=问题项动作组组批' AFTER `batch_no`,
  ADD KEY `idx_model` (`model`, `result_id`);

-- 动作表记操作人，供审计（不参与阶段推导）
ALTER TABLE `ops_anomaly_action`
  ADD COLUMN `created_by` VARCHAR(64) NULL COMMENT '选这组动作的人' AFTER `note`;
