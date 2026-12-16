-- 记录执行机上的工具链版本（初始化时探测写入，页面展示用）
--
-- 为什么单独存：版本是"这台机器当前状态"的快照，探测要 SSH，不能每次列表都去探。
-- 初始化时探一次写进来，刷新初始化时覆盖；用户能看到 codex / cs-cloud 的版本，
-- 排查"技能没生效"时先看是不是客户端版本太旧。

ALTER TABLE `ops_workspace_agent_runtime`
  ADD COLUMN `codex_version` VARCHAR(64) NULL
      COMMENT '执行机上 codex --version（初始化时探测）' AFTER `lk_key`,
  ADD COLUMN `cs_cloud_version` VARCHAR(64) NULL
      COMMENT '执行机上 cs-cloud version（初始化时探测）' AFTER `codex_version`,
  ADD COLUMN `codex_path` VARCHAR(512) NULL
      COMMENT 'codex 可执行文件路径' AFTER `cs_cloud_version`,
  ADD COLUMN `tools_checked_at` DATETIME NULL
      COMMENT '工具链探测时间' AFTER `codex_path`;
