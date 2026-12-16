-- 「修改后提交」多一个勾选：提交前再复核
--
-- 动作 revise_then_submit_issue / revise_then_submit_exp 原来的语义是"改完直接交"。
-- 用户要求把"改完交回来看"合并进来（用复选框，不再单独给第三个按钮），
-- 所以这个布尔值必须随动作链一起落库，否则下发时丢了，执行机只能猜。
--
-- 放在 ops_anomaly_action 上而不是 next_action 字符串里：
--   动作链是 JSON 数组，序列化时只有动作名；参数单独一列可以让
--   建批 SQL 直接取，不必在提示词拼装时反解析 JSON。

ALTER TABLE `ops_anomaly_action`
  ADD COLUMN `review_before_submit` TINYINT(1) NOT NULL DEFAULT 0
    COMMENT '修改后提交：1=改完先交回人复核，0=改完直接提交'
    AFTER `target_disposition`;

-- 审核行也有一份动作链（next_action / target_disposition...），
-- 建批时提示词直接从这张表读，所以这里也要能带出这个勾。
ALTER TABLE `ops_anomaly_review`
  ADD COLUMN `review_before_submit` TINYINT(1) NOT NULL DEFAULT 0
    COMMENT '修改后提交：1=改完先交回人复核，0=改完直接提交'
    AFTER `target_verdict`;

-- 纠正行同样带动作链，同样要能带出这个勾
ALTER TABLE `ops_anomaly_correction`
  ADD COLUMN `review_before_submit` TINYINT(1) NOT NULL DEFAULT 0
    COMMENT '修改后提交：1=改完先交回人复核，0=改完直接提交'
    AFTER `target_verdict`;
