-- 测试计划「整体表格」页签：每个产品 × 年份 × sheet 一行整体 grid JSON 文档。
-- 与既有 test_plan_row / test_plan_cell / test_plan_card 三表并存，不影响原有测试计划数据。
CREATE TABLE IF NOT EXISTS test_plan_grid (
  id int NOT NULL AUTO_INCREMENT,
  product_code varchar(64) NOT NULL DEFAULT '' COMMENT '产品编码（沿用 platformProducts 产品维度）',
  year int NOT NULL DEFAULT 2026 COMMENT '计划年份',
  sheet_key varchar(32) NOT NULL DEFAULT 'overall' COMMENT '页签标识，整体表格固定 overall',
  content longtext NOT NULL COMMENT '整体表格 JSON 文档（columns/rowCount/cells/merges）',
  created_by varchar(64) DEFAULT NULL,
  updated_by varchar(64) DEFAULT NULL,
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_test_plan_grid_scope (product_code, year, sheet_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='测试计划整体表格';
