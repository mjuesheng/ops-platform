-- 测试计划年份展示月份配置表
-- 每个年份一行，存储该年份展示的月份列表（逗号分隔）
-- 用户可自定义每年的展示月份，配置固化到 DB
--
-- Fallback 规则（后端实现）：
--   - 2026 年无配置时默认 6~12 月（保留历史展示风格）
--   - 其他年份无配置时默认 1~12 月（全年展示）
--
-- 字段：
--   year   : 年份
--   months : 逗号分隔月份列表，如 "1,2,3,6,7,8" 或 "6,7,8,9,10,11,12"

CREATE TABLE IF NOT EXISTS test_plan_year_config (
  id int NOT NULL AUTO_INCREMENT,
  year int NOT NULL COMMENT '年份',
  months varchar(64) NOT NULL COMMENT '逗号分隔月份列表，如 1,2,3,6,7,8',
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_year (year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='测试计划年份展示月份配置';
