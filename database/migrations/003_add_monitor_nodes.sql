-- 添加节点级监控配置字段
-- monitor_nodes: JSON，存储每个节点的监控状态和进程配置
-- {
--   "enabled": true,
--   "enabledAt": "2026-05-01T...",
--   "nodes": {
--     "198.51.100.141": {
--       "status": "installed" | "installing" | "failed",
--       "nodeExporter": "ok" | "failed" | "skipped",
--       "processExporter": "ok" | "failed" | "skipped",
--       "processes": {
--         "java": {
--           "cmdline": "regex pattern",
--           "enabled": true
--         }
--       },
--       "installedAt": "2026-05-01T...",
--       "error": null
--     }
--   }
-- }

ALTER TABLE `env_info`
  ADD COLUMN `monitor_nodes` JSON DEFAULT NULL COMMENT '每个节点的监控状态和进程配置' AFTER `monitor_processes`;