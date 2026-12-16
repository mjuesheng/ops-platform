-- 批次心跳：会话还在跑（busy）时不判超时，避免长任务（采 core、传附件）
-- 被固定 30 分钟阈值误杀；会话空闲 5 分钟催回执，空闲 10 分钟才回收。
ALTER TABLE `ops_review_batch`
  ADD COLUMN `idle_since` datetime DEFAULT NULL COMMENT '平台首次探测到会话空闲的时间；会话再次 busy 时清空',
  ADD COLUMN `nudged_at` datetime DEFAULT NULL COMMENT '平台最近一次催回执的时间';
