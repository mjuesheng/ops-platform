-- 自动更新默认开启、默认 12 小时。
-- 新运行时直接按列默认值落库；已有运行时只调整“看起来没配置过”的行
-- （从没跑过、间隔还是旧默认 24h），显式改过间隔或关掉过的保持原样。
ALTER TABLE `ops_workspace_agent_runtime`
  ALTER COLUMN `auto_update_enabled` SET DEFAULT 1,
  ALTER COLUMN `auto_update_interval_hours` SET DEFAULT 12;

UPDATE `ops_workspace_agent_runtime`
   SET `auto_update_enabled` = 1,
       `auto_update_interval_hours` = 12
 WHERE `auto_update_last_status` IS NULL
   AND `auto_update_interval_hours` = 24;
