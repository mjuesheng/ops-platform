-- 预置工作区改为「指定属主可改」：
--   * 预置模板仍然**谁都不能删**（is_builtin 保持不变）；
--   * 但**属主**（owner_id）可以改它的名字/路径/技能组/说明。
-- dfx_env_ops 的属主固定为 59032（团队约定，写死；换人时改这里）。
ALTER TABLE `ops_workspace_agent`
  ADD COLUMN `owner_id` VARCHAR(64) NULL
      COMMENT '谁可以改这条模板；预置模板固定为指定工号' AFTER `created_by`;

UPDATE `ops_workspace_agent`
   SET `owner_id` = '59032'
 WHERE `is_builtin` = 1 AND `owner_id` IS NULL;
