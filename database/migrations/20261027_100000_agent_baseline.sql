-- 记录初始化时检查的执行机 agent 基线
--
-- 背景
-- ----
-- cs-cloud 的内置默认 agent 是 **csc**（`cs-cloud config agent --unset` 会回到
-- csc）。一台机器 codex 装好了、但 `default_agent` 还停在 csc，初始化流程过去
-- 会一路"成功"：之后所有 AI 会话跑在 csc 上，技能不加载、
-- `shell_environment_policy` 不生效、注入的环境变量全部落空。
--
-- 现在初始化会强制把 `default_agent` 纠正成 codex 并读回校验，失败就拒绝初始化。
-- 把结果存下来，页面才能显示"上次初始化时这台机器是什么状态"，
-- 排查问题不必再登录执行机。
--
-- 结构：
--   {
--     "agent": "codex",              // 初始化结束时的默认 agent
--     "changed": true,               // 本次是否真的改过（false = 本来就对）
--     "candidates": {"codex": true, "csc": true, "dsh": false},
--     "upgraded_to": "1.2.87",       // 仅当 init-runtime 带 upgrade=true 才有
--     "checked_at": "2026-10-27T02:00:00.000Z"
--   }
-- NULL = 老数据（这次改造之前初始化的），页面显示"未检查"。
ALTER TABLE `ops_workspace_agent_runtime`
    ADD COLUMN `agent_baseline` JSON NULL
        COMMENT '初始化时检查的执行机 agent 基线 {"agent","changed","candidates","checked_at"}';
