-- 周计划 sheet 数据表：行（人员×周） + 日单元格（计划/进展） + 缺陷单条目
-- 与 personal_plan_row 共用 config/personal_plan.yaml 的人员列表
-- 月度计划列在 list 接口中由后端实时 JOIN personal_plan_cell.okr_content 注入，不入此表

CREATE TABLE IF NOT EXISTS weekly_plan_row (
  id int NOT NULL AUTO_INCREMENT,
  year int NOT NULL COMMENT '年份（周起始日期所在年）',
  week_start_date date NOT NULL COMMENT '本周起始日期（周一）',
  person_code varchar(32) NOT NULL COMMENT '人员工号',
  person_name varchar(64) NOT NULL COMMENT '人员姓名',
  month tinyint NOT NULL COMMENT '周起始日期所在月（1~12），用于按月过滤',
  sort int NOT NULL DEFAULT 0 COMMENT '排序值，按配置顺序',
  version_lock int NOT NULL DEFAULT 0 COMMENT '乐观锁版本号',
  week_plan_content text COMMENT '本周总计划（人工输入）',
  created_by varchar(64) DEFAULT NULL COMMENT '创建人工号',
  updated_by varchar(64) DEFAULT NULL COMMENT '最近更新人工号',
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_year_week_person (year, week_start_date, person_code),
  KEY idx_year_month (year, month),
  KEY idx_week_start (week_start_date),
  KEY idx_person (person_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='周计划行表：年×周×人员';

CREATE TABLE IF NOT EXISTS weekly_plan_cell (
  id int NOT NULL AUTO_INCREMENT,
  row_id int NOT NULL COMMENT '关联 weekly_plan_row.id',
  day_of_week tinyint NOT NULL COMMENT '1=周一 ... 7=周日',
  day_plan text COMMENT '当日计划/进展（人工输入）',
  updated_by varchar(64) DEFAULT NULL,
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_row_day (row_id, day_of_week),
  KEY idx_row_id (row_id),
  CONSTRAINT fk_weekly_cell_row FOREIGN KEY (row_id) REFERENCES weekly_plan_row(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='周计划日单元格表：行×日';

CREATE TABLE IF NOT EXISTS weekly_plan_issue (
  id int NOT NULL AUTO_INCREMENT,
  row_id int NOT NULL COMMENT '关联 weekly_plan_row.id',
  day_of_week tinyint NOT NULL COMMENT '1=周一 ... 7=周日',
  issue_no varchar(64) NOT NULL COMMENT '缺陷单号',
  severity varchar(8) NOT NULL DEFAULT 'P3' COMMENT 'P1/P2/P3/P4',
  department varchar(32) NOT NULL DEFAULT '其他' COMMENT 'VT/VN/VS/LMT/SCP/云中台/其他',
  sort int NOT NULL DEFAULT 0 COMMENT '单元格内多条排序',
  created_by varchar(64) DEFAULT NULL,
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_row_day (row_id, day_of_week),
  KEY idx_issue_no (issue_no),
  CONSTRAINT fk_weekly_issue_row FOREIGN KEY (row_id) REFERENCES weekly_plan_row(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='周计划缺陷单条目表：行×日×条目';
