-- 日报模板配置表
CREATE TABLE IF NOT EXISTS report_template (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(64) NOT NULL COMMENT '模板名称',
  type ENUM('timer','non_timer') NOT NULL DEFAULT 'timer' COMMENT 'timer=计时日报, non_timer=非计时日报',

  -- 计时日报配置
  start_date DATE COMMENT '计时开始日期',
  envs JSON COMMENT '默认环境IP列表',
  td_keyword VARCHAR(256) COMMENT 'TD搜索关键词',
  td_version VARCHAR(64) COMMENT 'TD版本过滤 如HCI6.12.0',
  td_creators JSON COMMENT 'TD创建人列表',
  td_product_name VARCHAR(64) COMMENT 'TD产品名称(映射到product_id)',

  -- 邮件配置
  email_enabled TINYINT(1) DEFAULT 0 COMMENT '是否自动发邮件',
  email_time VARCHAR(8) COMMENT '发送时间 HH:mm',
  email_subject VARCHAR(256) COMMENT '邮件标题模板(支持{变量})',
  email_to VARCHAR(512) COMMENT '收件人(分号分隔)',
  email_cc VARCHAR(512) COMMENT '抄送人(分号分隔)',
  last_email_sent DATE COMMENT '上次发送日期(防重复)',

  -- 非计时日报配置
  non_timer_envs JSON COMMENT '非计时日报展示的环境IP列表',

  -- HTML模板
  html_template MEDIUMTEXT COMMENT 'HTML模板字符串(含{{变量}}占位符)',

  -- 通用
  created_by VARCHAR(64) COMMENT '创建人',
  create_time DATETIME DEFAULT CURRENT_TIMESTAMP,
  update_time DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='日报模板配置';
