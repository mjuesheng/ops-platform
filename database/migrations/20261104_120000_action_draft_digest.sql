-- 下发时的草稿内容摘要，用来判断"人在下发后又改过草稿"。
--
-- 提交类动作（submit_issue / revise_then_submit_issue / submit_exp /
-- revise_then_submit_exp）建批时会把草稿原文念进提示词（review_batch 的
-- pushDraftBlock）。那之后人若在页面 PATCH 了草稿，改的只是
-- ops_anomaly_artifact.payload_json——已生成的提示词不会重发，也不入队。
-- 执行机手上仍是旧版正文，提交出去的和人最后确认的对不上。
--
-- 真实案例：结果 32 的异常 293。批次 26 于 2026-11-03 19:30 下发，
-- 提示词里是「HCI日志链接：待采集」；2026-11-04 11:29 人把草稿改成
-- 「已采集 + 链接 + 解压密码」，11:36 提交回执到达。提交用的到底是哪一版，
-- 当时无从判断——回执正文没入库，日志里的请求体也被截断。
--
-- 记下发那一刻的摘要，提交回执到达时与当前 payload 比对：不一致就说明
-- "改过但没重发"，如实标出来，不静默接受。
ALTER TABLE `ops_anomaly_action`
  ADD COLUMN `draft_digest` CHAR(64) DEFAULT NULL
  COMMENT '建批时念进提示词的草稿内容摘要（sha256），用于核对提交是否基于当前草稿';

ALTER TABLE `ops_anomaly_action`
  ADD COLUMN `draft_snapshot_json` MEDIUMTEXT DEFAULT NULL
  COMMENT '建批时实际下发的草稿快照（title/body_md 等），比对不一致时可展示差异';

ALTER TABLE `ops_anomaly_action`
  ADD COLUMN `draft_stale_reason` VARCHAR(255) DEFAULT NULL
  COMMENT '提交时发现与下发草稿不一致的原因；NULL 表示一致或无法判断';
