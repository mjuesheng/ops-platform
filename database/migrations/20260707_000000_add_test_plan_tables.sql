-- 测试计划三表结构：行 / 单元格 / 卡片
-- 行表：版本 × 测试类型 × 特性
CREATE TABLE IF NOT EXISTS test_plan_row (
  id int NOT NULL AUTO_INCREMENT,
  version varchar(64) NOT NULL COMMENT '版本号（HCI7.0.0）',
  type varchar(32) NOT NULL COMMENT '测试类型（可靠性/性能/稳定性/大集群）',
  feature varchar(256) NOT NULL COMMENT '特性名',
  strategy varchar(512) DEFAULT NULL COMMENT '总体测试策略',
  sort int NOT NULL DEFAULT 0 COMMENT '排序值，越大越靠前',
  version_lock int NOT NULL DEFAULT 0 COMMENT '乐观锁版本号',
  created_by varchar(64) DEFAULT NULL COMMENT '创建人工号',
  updated_by varchar(64) DEFAULT NULL COMMENT '最近更新人工号',
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_version_type_feature (version, type, feature),
  KEY idx_version (version),
  KEY idx_type (type),
  KEY idx_sort (sort)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='测试计划行表';

-- 单元格表：行 × 月份 × 周序号
CREATE TABLE IF NOT EXISTS test_plan_cell (
  id int NOT NULL AUTO_INCREMENT,
  row_id int NOT NULL COMMENT '关联 test_plan_row.id',
  month tinyint NOT NULL COMMENT '月份（6~12）',
  week_seq tinyint NOT NULL COMMENT '周序号：0=月计划,1~5=周',
  placeholder varchar(8) DEFAULT NULL COMMENT '占位符（/ 表示不参与）',
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_row_month_week (row_id, month, week_seq),
  KEY idx_row_id (row_id),
  KEY idx_month (month),
  CONSTRAINT fk_cell_row FOREIGN KEY (row_id) REFERENCES test_plan_row(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='测试计划单元格表';

-- 卡片表：单元格内多卡片
CREATE TABLE IF NOT EXISTS test_plan_card (
  id int NOT NULL AUTO_INCREMENT,
  cell_id int NOT NULL COMMENT '关联 test_plan_cell.id',
  seq int NOT NULL DEFAULT 0 COMMENT '卡片在单元格内的顺序',
  status varchar(16) NOT NULL DEFAULT 'neutral' COMMENT 'done/prog/block/todo/neutral',
  status_text varchar(32) DEFAULT NULL COMMENT '✓ / ◐ 50% / · / R1 测试左移',
  name text NOT NULL COMMENT '事项描述（支持\\n多行）',
  meta varchar(256) DEFAULT NULL COMMENT '@责任人工号 · 工期 · 进度',
  wrap tinyint(1) NOT NULL DEFAULT 0 COMMENT '0=紧凑单行,1=多行',
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_cell_seq (cell_id, seq),
  KEY idx_cell_id (cell_id),
  KEY idx_status (status),
  CONSTRAINT fk_card_cell FOREIGN KEY (cell_id) REFERENCES test_plan_cell(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='测试计划卡片表';
