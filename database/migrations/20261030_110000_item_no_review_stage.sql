-- 无需处理的项：阶段缓存 supplement → no_review
--
-- 背景：上个迁移把「无需处理」组从 review_pending_* 挪到了 supplement，当时
-- supplement 是这些行唯一的落点。之后扁平化把 action 词表拆细，deriveStage 给
-- 「零动作 + 无需处理」单独分出 no_review（出口只有「不同意就重查」），
-- 于是这批行的 stage 缓存跟纯函数算出来的结果不一致了。
--
-- 缓存不一致本身就是设计内的（stage 列只是缓存，读路径一律走 deriveStage），
-- 但列表/筛选按列查，长期漂移会让人看到旧阶段。这里按 deriveStage 此刻的等价条件
-- 一次性对齐：process_state=none_needed 且没有任何未取消的动作行 → no_review。
--
-- 只动 stage 列；process_state / diagnose_state 不动。

UPDATE `ops_anomaly_item` i
   SET i.`stage` = 'no_review'
 WHERE i.`process_state` = 'none_needed'
   AND i.`stage` = 'supplement'
   AND NOT EXISTS (
         SELECT 1 FROM `ops_anomaly_action` a
          WHERE a.`item_id` = i.`id`
            AND a.`state` <> 'cancelled'
       );
