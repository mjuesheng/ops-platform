-- 动作回执正文落库。
--
-- 之前 V2 动作流（回执带 action_id）只把一段错误文本写进 error_text，
-- 回执里的 summary / diverged_reason / 新定性 / 证据全都没存。结果执行机
-- 报"失败"或"结论与要求不符"之后，页面只剩一行「需要你给下一步指示」，
-- 人看不到 AI 查到了什么、为什么对不上，没法判断下一步该改哪里。
--
-- 存整份归一化后的回执（原始 payload 已在 ops_review_batch 侧留档，
-- 这里存的是这条动作自己的结论摘要），一个 TEXT 列够用。
ALTER TABLE `ops_anomaly_action`
  ADD COLUMN `result_json` TEXT DEFAULT NULL
  COMMENT '动作回执正文：summary/error/diverged_reason/disposition/evidence 等';
