-- 给 test_plan_row 加 year 字段：
--   1. 新增 year int NOT NULL DEFAULT 2026 - 计划年份
--   2. 修改唯一约束 uk_version_type_feature → uk_year_version_type_feature (year, version, type, feature)
--      使同一特性可以在不同年份独立存储
--   3. 新增 idx_year 索引，加速按年份过滤
--
-- 数据迁移：现有 7 行数据全部归到 2026 年（DEFAULT 2026 自动应用）
-- 切换到 2027 年时从空开始，2026 年历史数据保留

ALTER TABLE test_plan_row
  DROP INDEX uk_version_type_feature,
  ADD COLUMN year int NOT NULL DEFAULT 2026 COMMENT '计划年份' AFTER id,
  ADD UNIQUE KEY uk_year_version_type_feature (year, version, type, feature),
  ADD KEY idx_year (year);
