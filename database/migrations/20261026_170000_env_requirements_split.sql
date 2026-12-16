-- 环境变量两层拆分：模板「声明需求」 + 使用方「各绑自己凭据」
--
-- 背景
-- ----
-- 上一轮把两条信息放在同一处（`ops_workspace_agent.credential_env_map`）：
--   { provider, host, label, env_var }
-- 即"某个人的哪条凭据，注入成哪个变量"。模板是大家共用的，凭据却是每个人的，
-- 于是换个人用就得改模板，而改模板会影响所有人。
--
-- 正确顺序是：模板先声明**需要哪些变量**（只有变量名和用途），
-- 使用方再在**自己的**执行机上为每个变量选**自己的**凭据来填。
--
-- 因为 ops_workspace_agent_runtime 的既有唯一键就是
-- (employee_id, workspace_agent_id)，每个使用方天然各占一行，
-- 绑定放这里就自动是"每人一份、互不覆盖"。

-- 模板侧：这个工作区的技能需要哪些环境变量（所有人一样，不含凭据）
--
-- 结构：[{ "env_var": "OPS_WIKI_TOKEN", "description": "经验库访问 token" }]
-- NULL / 空数组 = 这组技能不需要额外环境变量（初始化时跳过注入）。
ALTER TABLE `ops_workspace_agent`
    ADD COLUMN `required_env_vars` JSON NULL
        COMMENT '模板声明的环境变量需求 [{"env_var","description"}]';

-- 使用方侧：把模板声明的每个变量指向"我自己的哪条凭据"
--
-- 结构：[{ "env_var": "OPS_WIKI_TOKEN", "provider": "gitlab",
--          "host": "example.internal", "label": "" }]
-- label 为空 = 该服务下的个人默认凭据。
-- 空 = 还没为这台机器挑凭据（注入时逐条报 NO_BINDING）。
ALTER TABLE `ops_workspace_agent_runtime`
    ADD COLUMN `env_bindings` JSON NULL
        COMMENT '使用方为模板变量选定的凭据 [{"env_var","provider","host","label"}]';

-- 移除旧的一体化字段。
-- 里面混着凭据指向（host/label），无法自动拆成"需求 + 绑定"两半
-- （不知道原意是有意共享还是个人配置），因此不迁移数据，由维护人在页面上
-- 重新声明变量需求、各使用方重新选凭据。字段本身是 2026-10-26 当天加的、尚无生产数据。
-- 用 IF EXISTS 兼容：全新库上该列可能根本没出现过。
SET @has_old := (
    SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'ops_workspace_agent'
      AND COLUMN_NAME = 'credential_env_map'
);
SET @sql := IF(@has_old > 0,
    'ALTER TABLE `ops_workspace_agent` DROP COLUMN `credential_env_map`',
    'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
