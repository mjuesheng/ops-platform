-- 把 token 并入个人绑定表，user_csc_runtime 从此不再是唯一凭据来源
--
-- 背景：token 是**人级**的（同一工号在任何机器上签出来的 JWT subject 一致），
-- 而 ops_workspace_agent_runtime 一人至少一行（uk_war_emp_agent），所以把 token
-- 挂在绑定行上即可，不需要额外的用户级凭据表，也不需要 is_default 这种
-- "在几个运行时里挑一个"的概念。
--
-- 阶段说明：本迁移只加列 + 回填，不改读写；调用方切换在代码提交里完成。
-- 旧表 user_csc_runtime 在下一阶段（数据校验通过后）备份并删除。

ALTER TABLE `ops_workspace_agent_runtime`
  ADD COLUMN `shenma_token` TEXT NULL
      COMMENT 'casdoor access_token（人级，同一人的多行保持一致）' AFTER `init_error`,
  ADD COLUMN `shenma_refresh_token` TEXT NULL
      COMMENT 'casdoor refresh_token' AFTER `shenma_token`,
  ADD COLUMN `token_state` VARCHAR(256) NULL
      COMMENT 'casdoor state（刷新用）' AFTER `shenma_refresh_token`,
  ADD COLUMN `token_expiry_at` DATETIME NULL
      COMMENT 'access_token exp（解码得出）' AFTER `token_state`,
  ADD COLUMN `base_url` VARCHAR(128) NULL
      COMMENT 'shenma base_url' AFTER `token_expiry_at`,
  ADD COLUMN `lk_key` VARCHAR(256) NULL
      COMMENT 'cs-cloud 本地控制面 lk-key（备用直连）' AFTER `base_url`,
  ADD KEY `idx_war_emp_token` (`employee_id`, `shenma_token`(32));

-- ---------------------------------------------------------------------------
-- 回填：把旧表里每个人的 token 写到他在新表的行上
--
-- 1) 该工号在新表已有行（走过工作区初始化）→ 直接回填，优先取 is_default 那条
-- 2) 该工号在新表没有行 → 为他补一行预置模板的绑定（旧表的 workspace_path /
--    daemon_id 本来就是预置模板那个目录），否则 token 无处可放，删表时会丢
-- ---------------------------------------------------------------------------
UPDATE `ops_workspace_agent_runtime` r
  JOIN (
    SELECT u.* FROM `user_csc_runtime` u
      JOIN (
        SELECT employee_id, MIN(id) AS pick_id
          FROM `user_csc_runtime`
         WHERE shenma_token IS NOT NULL
         GROUP BY employee_id
      ) p ON p.pick_id = u.id
  ) src ON src.employee_id = r.employee_id
   SET r.shenma_token = src.shenma_token,
       r.shenma_refresh_token = src.shenma_refresh_token,
       r.token_state = src.token_state,
       r.token_expiry_at = src.token_expiry_at,
       r.base_url = src.base_url,
       r.lk_key = src.lk_key
 WHERE r.shenma_token IS NULL;

INSERT INTO `ops_workspace_agent_runtime`
  (`employee_id`, `employee_name`, `workspace_agent_id`, `cloud_ip`,
   `device_id`, `daemon_id`, `workspace_id`, `workspace_name`, `workspace_path`,
   `init_status`, `init_error`, `last_init_at`,
   `shenma_token`, `shenma_refresh_token`, `token_state`, `token_expiry_at`, `base_url`, `lk_key`)
SELECT u.employee_id, u.employee_name, b.id, u.cloud_ip,
       u.device_id, u.daemon_id, u.workspace_id, u.workspace_name, u.workspace_path,
       CASE WHEN u.status = 'ok' AND u.daemon_id IS NOT NULL THEN 'ok' ELSE 'failed' END,
       CASE WHEN u.status = 'ok' AND u.daemon_id IS NOT NULL THEN NULL
            ELSE CONCAT('由 user_csc_runtime 迁移：', COALESCE(u.status, 'unknown')) END,
       u.create_time,
       u.shenma_token, u.shenma_refresh_token, u.token_state, u.token_expiry_at, u.base_url, u.lk_key
  FROM `user_csc_runtime` u
  JOIN (SELECT id FROM `ops_workspace_agent` WHERE is_builtin = 1 ORDER BY id ASC LIMIT 1) b
 WHERE u.shenma_token IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM `ops_workspace_agent_runtime` r WHERE r.employee_id = u.employee_id
   )
   -- 同一台机器同一路径若已被别人占用，uk_war_host_path 会拒绝，跳过这一条
   AND NOT EXISTS (
     SELECT 1 FROM `ops_workspace_agent_runtime` r
      WHERE r.cloud_ip = u.cloud_ip
        AND COALESCE(r.workspace_path, '') = COALESCE(u.workspace_path, '')
   )
 -- 一个工号可能有多台设备，只迁 is_default 那条（其余在新模型下无对应位置）
   AND u.id = (SELECT MIN(x.id) FROM `user_csc_runtime` x WHERE x.employee_id = u.employee_id);
