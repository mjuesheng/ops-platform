-- 无报告的失败/超时任务也要有「结束时间」。
-- 列表的「巡检时间」和日期筛选用的是 COALESCE(report_time, create_time)，
-- 而 create_time 来自 DB CURRENT_TIMESTAMP（调试库会话是 UTC），凌晨跑的任务
-- 会落到前一天，被「只看今天」过滤掉——失败的记录在 AI 运维历史里就看不到了。
ALTER TABLE `testclaw_results_new`
  ADD COLUMN `finished_at` DATETIME NULL
      COMMENT '本轮结束时间（失败/超时等没有报告的终态，本地时间）' AFTER `report_time`;

-- 回填已结束但没有报告的记录：看门狗记录的最后活动时间本来就是本地时间，可直接用
UPDATE `testclaw_results_new`
   SET `finished_at` = `ops_last_seen_at`
 WHERE `finished_at` IS NULL
   AND `env_status` IN ('failed', 'timeout', 'completed')
   AND `ops_last_seen_at` IS NOT NULL;
