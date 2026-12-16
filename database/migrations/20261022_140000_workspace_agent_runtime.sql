-- 工作区分两层：**模板（公共）** + **我的执行机运行时（个人）**
--
-- 用户确认的模型（修正 20261022_120000 那版）：
--   * 工作区 Agent 是**公共配置**——名字、工作路径、技能组，大家共用同一份，类似模板；
--   * **执行机是个人**的——谁在自己的机器上把某个工作区初始化出来，是每个人各一份。
--   因此机器维度的字段（host/device/daemon/workspace/init_*）不能写在模板行上，
--   否则谁先点初始化就把模板占走了，别人再点会覆盖。
--
-- 预置模板：环境运维强绑定一套"目录 + 技能组"，平台内置一条（is_builtin=1），
--   不给普通用户删。名字/路径/技能组来自 config/shenma.yaml，由启动时 seed 写入。

-- ---------------------------------------------------------------------------
-- 1. 模板表瘦身：去掉机器维度字段（那些搬去个人绑定表）
-- ---------------------------------------------------------------------------
ALTER TABLE `ops_workspace_agent`
  DROP INDEX `uk_ws_host_path`;

ALTER TABLE `ops_workspace_agent`
  DROP COLUMN `host`,
  DROP COLUMN `device_id`,
  DROP COLUMN `daemon_id`,
  DROP COLUMN `workspace_id`,
  DROP COLUMN `workspace_name`,
  DROP COLUMN `init_status`,
  DROP COLUMN `init_error`,
  DROP COLUMN `last_init_at`;

ALTER TABLE `ops_workspace_agent`
  ADD COLUMN `is_builtin` TINYINT NOT NULL DEFAULT 0
      COMMENT '预置模板（来自 shenma.yaml），不允许删除' AFTER `skills_json`,
  ADD COLUMN `description` VARCHAR(512) NULL
      COMMENT '模板说明（给使用者看的用途）' AFTER `is_builtin`;

-- ---------------------------------------------------------------------------
-- 2. 个人绑定表：某人在某台执行机上把某个模板初始化成什么
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `ops_workspace_agent_runtime` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `employee_id` VARCHAR(64) NOT NULL COMMENT '工号（谁的执行机）',
  `employee_name` VARCHAR(64) NULL COMMENT '姓名',
  `workspace_agent_id` BIGINT NOT NULL COMMENT '模板 id（ops_workspace_agent.id）',
  `cloud_ip` VARCHAR(64) NOT NULL COMMENT '执行机 IP',
  `device_id` VARCHAR(128) NULL COMMENT 'shenma 设备 id',
  `daemon_id` VARCHAR(128) NULL COMMENT 'shenma daemon id',
  `workspace_id` VARCHAR(128) NULL COMMENT 'shenma 工作空间 id',
  `workspace_name` VARCHAR(255) NULL COMMENT 'shenma 上的工作空间名',
  `workspace_path` VARCHAR(512) NULL COMMENT 'shenma 上的工作空间路径',
  `init_status` VARCHAR(24) NOT NULL DEFAULT 'uninitialized'
      COMMENT 'uninitialized / ok / failed',
  `init_error` VARCHAR(1000) NULL COMMENT '失败原因',
  `last_init_at` DATETIME NULL COMMENT '上次初始化时间',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_war_emp_agent` (`employee_id`, `workspace_agent_id`),
  UNIQUE KEY `uk_war_host_path` (`cloud_ip`, `workspace_path`),
  KEY `idx_war_agent` (`workspace_agent_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='工作区模板在某人的执行机上的运行时绑定（一人一模板一行）';
