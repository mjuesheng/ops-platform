-- 工作区的「需要哪些环境变量」——模板级声明
--
-- 分层：
--   模板（这里）= 这个工作区的技能**需要**哪些环境变量，只有变量名和用途说明。
--   使用方（ops_workspace_agent_runtime.env_bindings）= 这些变量各用**我的**哪条凭据填。
--
-- 为什么必须拆开：模板是所有人共用的，凭据却是每个人的。模板里写死
-- "用 gitlab@host/label 那条"，等于把某个人的凭据塞进公共模板；换个人用
-- 就得改模板，而改模板会影响所有人。声明需求、各自填值才成立。
--
-- 结构（JSON 数组）：
--   [{ "env_var": "OPS_WIKI_TOKEN", "description": "经验库访问 token" }]
--
-- 空数组 = 这个工作区的技能不需要额外环境变量（默认）。
ALTER TABLE `ops_workspace_agent`
    ADD COLUMN `required_env_vars` JSON NULL
        COMMENT '模板声明的环境变量需求 [{"env_var","description"}]';

-- 使用方的实际绑定：把模板声明的变量各自指向"我自己的哪条凭据"
--
-- 结构：
--   [{ "env_var": "OPS_WIKI_TOKEN",
--      "provider": "gitlab",
--      "host": "example.internal",
--      "label": "default" }]
--
-- 同一工号同一工作区只有一行（既有唯一键），所以绑定天然是"每人的"。
-- 空 = 还没为这台机器挑凭据（注入时会逐条报 NO_BINDING）。
ALTER TABLE `ops_workspace_agent_runtime`
    ADD COLUMN `env_bindings` JSON NULL
        COMMENT '使用方为模板变量选定的凭据 [{"env_var","provider","host","label"}]';
