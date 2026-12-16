-- 每个用户可按工作区配置 csc-codex 运行时会话保留天数。
-- 0 表示该工作区不自动清理；NULL 理论上不会出现（默认 7）。
ALTER TABLE `ops_workspace_agent_runtime`
  ADD COLUMN `session_retention_days` int NOT NULL DEFAULT 7
  COMMENT '该工作区 csc-codex 会话保留天数，0=不自动清理'
  AFTER `last_init_at`;
