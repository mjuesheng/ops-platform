-- 补齐内置模板 dfx_env_ops 缺失的 5 项环境变量（token / 身份）。
--
-- 背景：20261106_120000_builtin_env_ops_wiki_and_identity.sql 本应补这 5 项，
-- 但迁移在服务启动时先执行（21:58:48），而 seedBuiltin 建出内置模板要更晚
-- （21:58:51），UPDATE 匹配不到行；迁移已记入 migration_lock 不会重跑，
-- 导致页面上 AI 设置 → 工作区模板的环境变量一直是 seed 的 3 项。
--
-- 本迁移在模板已存在后再补一次。与 154 号迁移一致：逐条 JSON_CONTAINS 判断，
-- 幂等可重复执行；只作用于 is_builtin=1，用户自建模板不动。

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
