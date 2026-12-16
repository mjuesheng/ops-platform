-- 新增 error_msg 列：存放 AI 运维任务调用失败时的错误详情
--
-- 背景：
--   "AI 运维历史"列表中存在大量 env_status='failed' 的记录，但页面上看不到失败原因。
--   根因：testclaw_results_new 表只有 env_status 一个状态字段，没有错误详情字段；
--   后端 ops.js runSingleCSCInspection / callInternalApi('POST','/api/ai/chat') 失败时
--   仅 PATCH status=failed，未携带 err.message；前端 fetch /api/ai/chat 失败时同理。
--   失败原因只在 console.log/journalctl 中短暂出现（AI 模块日志甚至没归档到文件），
--   事后无法溯源。
--
-- 解决：
--   新增 error_msg text 列。CSC/OpenClaw 调用失败时，PATCH status=failed 同时写入 err.message；
--   前端 AI 运维详情页在 failed/timeout 状态下展示该字段。

ALTER TABLE `testclaw_results_new`
  ADD COLUMN `error_msg` text NULL COMMENT 'AI 运维任务失败时的错误详情（CSC/OpenClaw 调用失败时的 err.message）'
  AFTER `csc_raw_content`;
