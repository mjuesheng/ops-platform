-- AI 运维结果列表接口每次请求都会先执行超时兜底 UPDATE（按 env_status='pending' 过滤）。
-- 原表没有 env_status 索引，UPDATE 需要回表扫描 product+create_time 范围内的全量旧行（约 0.8s/次）。
-- 补充 (env_status, platform_product_code, create_time) 复合索引后，该语句命中空范围即返回。
ALTER TABLE `testclaw_results_new`
  ADD INDEX `idx_testclaw_status_product_time` (`env_status`, `platform_product_code`, `create_time`),
  ALGORITHM=INPLACE, LOCK=NONE;
