-- 为 case_failure.failure_count 补建索引，加速 ORDER BY failure_count DESC LIMIT N 查询
-- 001_init.sql 中定义了 idx_failure_count，但生产库因 CREATE TABLE IF NOT EXISTS 跳过已存在的表，
-- 索引未实际创建。本迁移补建。
-- 使用独立 ALTER 语句便于迁移失败时定位。

ALTER TABLE case_failure ADD INDEX idx_failure_count (failure_count);
