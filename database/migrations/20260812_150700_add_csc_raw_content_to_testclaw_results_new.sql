-- 新增 csc_raw_content 列：存放 CSC 定时巡检脚本（runSingleCSCInspection）跑完返回的原始 content
--
-- 背景：
--   testclaw_results_new.raw_report 是"AI 运维历史"的正式报告字段，由云端 csc 巡检完成后
--   主动通过 POST /api/reports/json 推送上报、再回填（匹配 task_id）。定时巡检脚本不负责、
--   也不应写入 raw_report。
--
--   但 CSC 定时巡检跑完返回的 content（执行过程的原始输出，可能是超时前最后一段文本或错误
--   日志，不一定是结构化 JSON）仍有排查价值，需单独存放。
--
-- 解决：
--   新增 csc_raw_content text 列，仅由 ops.js runSingleCSCInspection 在 csc.chat() 返回后写入
--   content 原文（success / timeout 均写，便于事后排查）。与 AI 推送上报的 raw_report 语义分离。

ALTER TABLE `testclaw_results_new`
  ADD COLUMN `csc_raw_content` text NULL COMMENT 'CSC 定时巡检脚本跑完返回的原始 content（区分 AI 推送上报的 raw_report）'
  AFTER `raw_report`;
