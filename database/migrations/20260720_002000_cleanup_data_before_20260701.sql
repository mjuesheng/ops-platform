-- 清理 2026-07-01 之前的失败用例数据
-- 1) case_result 表：按 create_time < 2026-07-01 删除构建记录
-- 2) case_failure 表：按 last_occurrence < 2026-07-01 删除聚合的失败原因
--    （last_occurrence 是最近一次失败时间，< 7-01 表示该失败原因最近一次出现都在 7月之前，之后没再出现）
-- 不动 pipeline_info / pipeline_config / test_scene 等配置表
-- 数据量预估：case_result 删除约 56763 条，case_failure 删除约 42061 条

-- 1. 删除 case_result 中 2026-07-01 之前的构建记录
DELETE FROM case_result WHERE create_time < '2026-07-01';

-- 2. 删除 case_failure 中 last_occurrence 在 2026-07-01 之前的失败原因聚合记录
DELETE FROM case_failure WHERE last_occurrence < '2026-07-01';
