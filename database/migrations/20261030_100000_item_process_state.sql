-- 问题项增加 process_state（待处理 / 无需处理），与 diagnose_state 正交
--
-- 背景：以前"要不要人裁决"只由 entry_group 表达，而 deriveStage 从不读它，
-- 于是 known_bug / known_non_bug 入库后跟待审核一模一样、还得人裁决一遍，
-- 纠正完又漂回待审核——「不用审核」这条入口是死的。
--
-- 现在两个维度分开存、分开表达：
--   process_state  pending=待处理（待确认/疑是问题/待人工处理）
--                  none_needed=无需处理（已知问题/已知非问题）
--   diagnose_state none=未诊断 / undetermined=诊断无结论 / settled=诊断有结论
-- 页面显示是两者的组合（「待处理 · 诊断有结论」），不存拼好的字符串。
--
-- entry_group 保留：它是入口分流的中间量，与 process_state 一一对应但语义不同
-- （一个说"走哪个入口"，一个说"要不要人处理"）。留着是为了不破坏已有查询，
-- 两列都只由 verdict 派生，不会漂移。

ALTER TABLE `ops_anomaly_item`
  ADD COLUMN `process_state` VARCHAR(16) NOT NULL DEFAULT 'pending'
    COMMENT 'pending=待处理 / none_needed=无需处理' AFTER `entry_group`,
  ADD KEY `idx_process_state` (`result_id`, `process_state`);

-- 回填：已有行的 process_state 由 entry_group 推出（entry_group 当初就是按 verdict 定的）。
-- 不回填的话老数据默认全变成 pending，known_bug 会被重新塞回待处理队列。
UPDATE `ops_anomaly_item`
   SET `process_state` = CASE WHEN `entry_group` = 'correct' THEN 'none_needed' ELSE 'pending' END;

-- 回填后阶段要重算：correct 组里那些停在 review_pending_* 的应当进 supplement。
-- 这一步改的是 stage 列，唯一合法来源是 deriveStage；SQL 里只能表达它此刻的等价结果
-- （零动作 = 没有动作行的 item）。
UPDATE `ops_anomaly_item` i
   SET i.`stage` = CASE
         WHEN i.`diagnose_state` = 'none' THEN 'review_pending_undiagnosed'
         ELSE 'review_pending_diagnosed' END
 WHERE i.`process_state` = 'pending'
   AND i.`stage` IN ('review_pending_undiagnosed', 'review_pending_diagnosed', 'supplement');

UPDATE `ops_anomaly_item` i
   SET i.`stage` = 'supplement'
 WHERE i.`process_state` = 'none_needed'
   AND i.`stage` IN ('review_pending_undiagnosed', 'review_pending_diagnosed');
