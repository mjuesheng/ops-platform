-- 修正 testclaw 定时巡检记录 create_time 多算 8 小时的历史数据
-- 旧代码：LOCAL_NOW_SQL = CONVERT_TZ(NOW(), '+00:00', '+08:00')
-- 会话时区已是 SYSTEM(+08:00)，NOW() 本身即本地时间，再转一次导致写入值 +8h。
-- result_id 形如 task_yyyyMMddHHmmss_xxxx，内嵌的就是触发时刻的本地时间，
-- 以此为准：仅修正与 result_id 时间戳恰好差 8 小时（或相等）的行，幂等可重复执行。
UPDATE `testclaw_results_new`
SET `create_time` = DATE_SUB(`create_time`, INTERVAL 8 HOUR)
WHERE `result_id` LIKE 'task\_20%'
  AND DATE_FORMAT(`create_time`, '%Y%m%d%H%i%s') =
      DATE_FORMAT(DATE_ADD(STR_TO_DATE(SUBSTRING(`result_id`, 6, 14), '%Y%m%d%H%i%s'), INTERVAL 8 HOUR), '%Y%m%d%H%i%s');
