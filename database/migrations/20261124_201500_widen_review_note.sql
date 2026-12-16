-- 裁决时前端把同一段"补充说明/下步指令"同时放进 body.note 和 action.note：
--   body.note   -> ops_anomaly_review.decision_note (本来就是 TEXT)
--   action.note -> ops_anomaly_review.next_action_note (varchar(512))
-- 这段说明很容易超过 512 字（AI 给的排查步骤、人贴的上下文），严格模式下
-- 裁决直接报 "Data too long for column 'next_action_note'"。
-- 裁决成功后同一段 note 还会写进 ops_anomaly_action.note(varchar(1024))，
-- 只放宽一处会紧接着在那边再炸一次，因此三处一起改成 TEXT。
ALTER TABLE `ops_anomaly_review`
  MODIFY COLUMN `next_action_note` text COLLATE utf8mb4_general_ci NULL
  COMMENT '下一步动作补充说明';

ALTER TABLE `ops_anomaly_action`
  MODIFY COLUMN `note` text COLLATE utf8mb4_general_ci NULL
  COMMENT '驳回理由 / 修改建议 / 补充信息';

ALTER TABLE `ops_anomaly_correction`
  MODIFY COLUMN `next_action_note` text COLLATE utf8mb4_general_ci NULL
  COMMENT '补充说明';
