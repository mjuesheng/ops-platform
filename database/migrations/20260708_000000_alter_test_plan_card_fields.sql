-- 调整 test_plan_card 字段结构：
--   1. 删除 meta 字段（原 @责任人工号 · 工期 · 进度 混合字段）
--   2. 新增 owner varchar(64) - 责任人标记（@梁锦荣49275）
--   3. 新增 workload DECIMAL(5,1) - 工作量（人天，支持 0.5d 半天粒度）
--
-- 兼容性：迁移后 owner/workload 全部为 NULL，需调用 POST /api/test-plan/seed 重新灌入种子数据
-- （或前端重新填写，本次迁移不解析原 meta 字段）

ALTER TABLE test_plan_card
  DROP COLUMN meta,
  ADD COLUMN owner varchar(64) DEFAULT NULL COMMENT '责任人标记（@姓名+工号）' AFTER name,
  ADD COLUMN workload DECIMAL(5,1) DEFAULT NULL COMMENT '工作量（人天，支持 0.5d 半天粒度）' AFTER owner;
