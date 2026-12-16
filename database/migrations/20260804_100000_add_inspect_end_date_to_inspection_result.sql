-- 新增 inspect_end_date 列：保留巡检原始结束日期
--
-- 背景：
--   inspection_result.end_time 列被混用为两个语义：
--   1) 巡检时间窗口结束日期（INSERT 时设为 startTime/endTime/yesterdayStr/todayStr）
--   2) 巡检完成时间戳（完成后被 NOW() 覆盖）
--   一旦 end_time 被 NOW() 覆盖，原始结束日期就丢了，导致按日生成采集日志查询日期时
--   把"完成时间次日 03:00"也当作一个采集日，进而把单日巡检（如 8.1 一整天）误判成 2 天
--   采集范围。
--
-- 解决：
--   单独存 inspect_end_date 列，只表示巡检时间窗口的结束日期（不含完成时间）。
--   - INSERT 时同时写入 start_time, inspect_end_date（保留原始结束日期）
--   - end_time 仍由 NOW() 覆盖（保持兼容，作为完成时间戳）
--   - 按日生成采集日志查询日期循环改用 inspect_end_date（缺失时回退到 end_time 保持兼容）

ALTER TABLE `inspection_result`
  ADD COLUMN `inspect_end_date` date NULL DEFAULT NULL COMMENT '巡检时间窗口的原始结束日期（区别于 end_time 的完成时间戳）'
  AFTER `end_time`;
