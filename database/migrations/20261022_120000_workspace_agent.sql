-- 工作区 = agent（同一个东西的两面）
--
-- 用户确认的模型：
--   **创建一个新工作区 = 创建一个新 agent**，反之亦然。
--   所以不存在"独立 agent 列表 + 从里面选"的动作，也不存在"绑定"动作——
--   创建本身就是绑定。一行记录既是一个工作区，也是它自己的 agent。
--
-- 与已有助手的关系：**无关**。ai.yaml 里那几个（personal / reliability_helper /
-- csc_assistant / …）是老的调用方式，不参与、不迁移、不引用。
--
-- 与运行时（一套 csc 环境）的关系：
--   - 一个运行时可以承载多个工作区，各自不同的工作路径；
--   - 同一台机器上工作路径唯一（同一目录不能开两个工作区）；
--   - 工作区先被"定义"（名字/路径/技能组），之后在该工作区里点
--     「🔗 初始化/刷新运行时绑定」才会真的在机器上建出这个工作空间并回填 workspace_id。

CREATE TABLE IF NOT EXISTS `ops_workspace_agent` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(120) NOT NULL COMMENT '工作区名（同时是该 agent 的名字）',
  `work_path` VARCHAR(512) NOT NULL COMMENT '工作路径（运行时里 csc 干活的目录）',
  `skills_json` JSON NOT NULL COMMENT '该 agent 的技能组 ["env-ops", ...]',
  `host` VARCHAR(255) NULL COMMENT '所在执行机（云端 VSCode 环境 IP）；未绑定为空',
  `device_id` VARCHAR(128) NULL COMMENT 'shenma 设备 id（初始化后回填）',
  `daemon_id` VARCHAR(128) NULL COMMENT 'shenma daemon id（初始化后回填）',
  `workspace_id` VARCHAR(128) NULL COMMENT 'shenma 工作空间 id（初始化后回填）',
  `workspace_name` VARCHAR(255) NULL COMMENT 'shenma 上的工作空间名（初始化后回填）',
  `init_status` VARCHAR(24) NOT NULL DEFAULT 'uninitialized'
      COMMENT 'uninitialized / ok / failed',
  `init_error` VARCHAR(1000) NULL COMMENT '初始化失败原因',
  `last_init_at` DATETIME NULL COMMENT '上次初始化时间',
  `created_by` VARCHAR(64) NULL COMMENT '创建人工号',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_ws_name` (`name`),
  UNIQUE KEY `uk_ws_host_path` (`host`, `work_path`),
  KEY `idx_ws_host` (`host`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='工作区 agent（一行 = 一个工作区 = 一个 agent）';

-- 上一版（32d5b1f）按"工作空间 ↔ 已有助手绑定"建的表，模型已作废。
-- 里面没有生产数据（只做过手工接口验证），直接删。
DROP TABLE IF EXISTS `ops_workspace_agent_binding`;
