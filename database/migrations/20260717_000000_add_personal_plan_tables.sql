-- 个人月度计划表结构：行（人员） + 单元格（月份长文本）
-- 与 test_plan_year_config 共用年度月份配置
CREATE TABLE IF NOT EXISTS personal_plan_row (
  id int NOT NULL AUTO_INCREMENT,
  year int NOT NULL COMMENT '计划年份',
  person_code varchar(32) NOT NULL COMMENT '人员工号',
  person_name varchar(64) NOT NULL COMMENT '人员姓名',
  sort int NOT NULL DEFAULT 0 COMMENT '排序值，按配置顺序',
  version_lock int NOT NULL DEFAULT 0 COMMENT '乐观锁版本号',
  created_by varchar(64) DEFAULT NULL COMMENT '创建人工号',
  updated_by varchar(64) DEFAULT NULL COMMENT '最近更新人工号',
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_year_person (year, person_code),
  KEY idx_year (year),
  KEY idx_person (person_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='个人月度计划行表';

CREATE TABLE IF NOT EXISTS personal_plan_cell (
  id int NOT NULL AUTO_INCREMENT,
  row_id int NOT NULL COMMENT '关联 personal_plan_row.id',
  month tinyint NOT NULL COMMENT '月份（1~12）',
  content text COMMENT '月度计划正文（多行文本）',
  updated_by varchar(64) DEFAULT NULL,
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_row_month (row_id, month),
  KEY idx_row_id (row_id),
  KEY idx_month (month),
  CONSTRAINT fk_personal_cell_row FOREIGN KEY (row_id) REFERENCES personal_plan_row(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='个人月度计划单元格表';
