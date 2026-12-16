-- 审核裁决的投递状态
--
-- 裁决是按钮完成的（落库），投递是**决策之后**的动作：把结论送到审核会话，
-- 让执行机 codex 去生成 issue/经验草稿。
--
-- 两件事必须分开记：
--   * 裁决成功但投递失败 → 人已经定了，不能因为没送达就回滚；
--   * 但也不能让人以为执行机收到了 → 所以记录 delivery_status，页面显示并可重投。
--
-- delivered_at 只在成功时写，失败留 NULL + delivery_error 说明原因。

ALTER TABLE `ops_anomaly_review`
  ADD COLUMN `delivery_status` VARCHAR(16) NULL
      COMMENT '裁决投递到会话的状态：pending / delivered / failed；NULL = 尚未尝试'
      AFTER `decision_note`,
  ADD COLUMN `delivery_error` VARCHAR(512) NULL
      COMMENT '投递失败原因（成功时为空）' AFTER `delivery_status`,
  ADD COLUMN `delivered_at` DATETIME NULL
      COMMENT '投递成功时间' AFTER `delivery_error`;
