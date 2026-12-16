-- 批次提示词包含整批异常的 description（中文 3 字节/字），实测结果 6184 的
-- 8 条待审核项拼出来 82,406 字节，超过 TEXT 的 65,535 字节上限，
-- 建批时 UPDATE ops_review_batch.prompt_used 报
-- "Data too long for column 'prompt_used'"。
-- 这份提示词后续要从库里整段取出下发给执行机，不能截断，因此放宽列类型。
ALTER TABLE `ops_review_batch`
  MODIFY COLUMN `prompt_used` mediumtext COLLATE utf8mb4_general_ci
  COMMENT '发给 AI 的整批提示词（可追溯当时要求了什么）';

-- 单条审核的提示词实测最大约 45KB，同样接近 TEXT 上限，一并放宽。
ALTER TABLE `ops_anomaly_review`
  MODIFY COLUMN `prompt_used` mediumtext COLLATE utf8mb4_general_ci
  COMMENT '指明"这是第几条问题"的基础提示词';
