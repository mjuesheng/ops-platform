-- GitLab Issue 同步缓存表
-- 用于 /api/team/issues 与 /api/gitlab/issues 的本地存储，避免每次请求都打 GitLab
-- 同步来源：config/gitlab.yaml issue_repos 配置的多个仓库
CREATE TABLE IF NOT EXISTS gitlab_issues (
  id int NOT NULL AUTO_INCREMENT,
  repo_name varchar(64) NOT NULL COMMENT '仓库名（issue_repos.name）',
  repo_project varchar(255) NOT NULL COMMENT '仓库项目路径或完整 URL',
  iid int NOT NULL COMMENT 'GitLab Issue IID（仓库内编号）',
  title varchar(512) NOT NULL COMMENT 'Issue 标题',
  description text COMMENT 'Issue 描述（markdown）',
  state varchar(16) NOT NULL DEFAULT 'opened' COMMENT 'opened / closed',
  author varchar(128) DEFAULT NULL COMMENT '提交人 username（工号）',
  author_name varchar(128) DEFAULT NULL COMMENT '提交人 name（姓名+工号）',
  labels varchar(512) DEFAULT NULL COMMENT '标签列表，逗号分隔',
  web_url varchar(512) NOT NULL COMMENT 'GitLab Web URL',
  created_at datetime DEFAULT NULL COMMENT 'GitLab 创建时间',
  synced_at datetime DEFAULT CURRENT_TIMESTAMP COMMENT '本条记录最近一次同步时间',
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_repo_iid (repo_name, iid),
  KEY idx_repo_name (repo_name),
  KEY idx_state (state),
  KEY idx_author (author),
  KEY idx_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='GitLab Issue 同步缓存表';

-- Issue 定时同步配置表（单行配置，id=1）
CREATE TABLE IF NOT EXISTS gitlab_issues_sync_config (
  id int NOT NULL AUTO_INCREMENT,
  interval_minutes int NOT NULL DEFAULT 0 COMMENT '同步间隔（分钟），0=禁用',
  last_sync_at datetime DEFAULT NULL COMMENT '上次同步时间',
  last_sync_status varchar(16) DEFAULT NULL COMMENT '上次同步结果 success/failed',
  last_sync_msg varchar(512) DEFAULT NULL COMMENT '上次同步错误信息',
  last_sync_count int DEFAULT NULL COMMENT '上次同步 issue 数量',
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='GitLab Issue 定时同步配置';

INSERT IGNORE INTO gitlab_issues_sync_config (id, interval_minutes) VALUES (1, 0);
