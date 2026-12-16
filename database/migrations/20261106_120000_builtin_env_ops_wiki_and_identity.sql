-- 给内置工作区模板补齐经验库 / 检查库 token 与提交人身份变量。
--
-- 这 5 项此前只存在于调试库（页面手工添加），正式库的 dfx_env_ops 只有 seed
-- 的 3 项（COLLECT_TOKEN + 两个 GITLAB_TOKEN_*），导致：
--   - dfx 经验库技能（ops-experience-manage）拿不到 OPS_WIKI_TOKEN；
--   - 检查库写入（ops-check-report 一类）拿不到 OPS_CHECK_GIT_TOKEN；
--   - 提交署名回落执行机 git config，丢 author 溯源。
--
-- 身份三项标 source=platform，由平台按 aTrust 登录态注入，不需要人填；
-- 其余两项是人工填的 codex_env。
--
-- 幂等：每一条都先 JSON_CONTAINS 判断，已存在就跳过，重复执行无副作用。
-- 只作用于 is_builtin=1 的内置模板，用户自建模板不动。

-- ── OPS_WIKI_TOKEN（人工填）─────────────────────────────────────────────
UPDATE `ops_workspace_agent`
   SET `required_env_vars` = JSON_ARRAY_APPEND(
         COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
         '$',
         JSON_OBJECT(
           'env_var', 'OPS_WIKI_TOKEN',
           'description', '经验库访问 token （https://example.internal）',
           'type', 'codex_env'
         )
       )
 WHERE `is_builtin` = 1
   AND JSON_VALID(COALESCE(NULLIF(`required_env_vars`, ''), '[]'))
   AND JSON_CONTAINS(COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
                     JSON_OBJECT('env_var', 'OPS_WIKI_TOKEN')) = 0;

-- ── OPS_CHECK_GIT_TOKEN（人工填）────────────────────────────────────────
UPDATE `ops_workspace_agent`
   SET `required_env_vars` = JSON_ARRAY_APPEND(
         COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
         '$',
         JSON_OBJECT(
           'env_var', 'OPS_CHECK_GIT_TOKEN',
           'description', '检查库写入 token（https://example.internal）',
           'type', 'codex_env'
         )
       )
 WHERE `is_builtin` = 1
   AND JSON_VALID(COALESCE(NULLIF(`required_env_vars`, ''), '[]'))
   AND JSON_CONTAINS(COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
                     JSON_OBJECT('env_var', 'OPS_CHECK_GIT_TOKEN')) = 0;

-- ── OPS_USER_NAME（平台注入）────────────────────────────────────────────
UPDATE `ops_workspace_agent`
   SET `required_env_vars` = JSON_ARRAY_APPEND(
         COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
         '$',
         JSON_OBJECT(
           'env_var', 'OPS_USER_NAME',
           'description', '提交人姓名（平台按 aTrust 登录态提供，无需配置）',
           'type', 'codex_env',
           'source', 'platform',
           'platform', 'employee_name'
         )
       )
 WHERE `is_builtin` = 1
   AND JSON_VALID(COALESCE(NULLIF(`required_env_vars`, ''), '[]'))
   AND JSON_CONTAINS(COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
                     JSON_OBJECT('env_var', 'OPS_USER_NAME')) = 0;

-- ── OPS_USER_EMAIL（平台注入）───────────────────────────────────────────
UPDATE `ops_workspace_agent`
   SET `required_env_vars` = JSON_ARRAY_APPEND(
         COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
         '$',
         JSON_OBJECT(
           'env_var', 'OPS_USER_EMAIL',
           'description', '提交人邮箱（平台按 aTrust 登录态提供，工号@域）',
           'type', 'codex_env',
           'source', 'platform',
           'platform', 'employee_email'
         )
       )
 WHERE `is_builtin` = 1
   AND JSON_VALID(COALESCE(NULLIF(`required_env_vars`, ''), '[]'))
   AND JSON_CONTAINS(COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
                     JSON_OBJECT('env_var', 'OPS_USER_EMAIL')) = 0;

-- ── OPS_USER_ID（平台注入）──────────────────────────────────────────────
UPDATE `ops_workspace_agent`
   SET `required_env_vars` = JSON_ARRAY_APPEND(
         COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
         '$',
         JSON_OBJECT(
           'env_var', 'OPS_USER_ID',
           'description', '提交人工号（平台按 aTrust 登录态提供）',
           'type', 'codex_env',
           'source', 'platform',
           'platform', 'employee_id'
         )
       )
 WHERE `is_builtin` = 1
   AND JSON_VALID(COALESCE(NULLIF(`required_env_vars`, ''), '[]'))
   AND JSON_CONTAINS(COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
                     JSON_OBJECT('env_var', 'OPS_USER_ID')) = 0;
