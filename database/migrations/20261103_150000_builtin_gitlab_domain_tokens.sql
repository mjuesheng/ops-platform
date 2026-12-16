-- 预置模板声明 GitLab 域名专属 token 变量（给 dfx-submit-product-issue 用）。
--
-- 不同 GitLab 实例的 token 互不通用，所以按域名各声明一个，而不是共用一个
-- GITLAB_TOKEN（共用一个必然跨域名拿错 token）。变量名规则见技能侧
-- gitlab_api.env_var_name_for_host：host 里非字母数字换成下划线、转大写。
--
-- 注入类型 codex_env：写进 codex 的 shell_environment_policy.set，
-- 技能子进程直接可读，无需重启 daemon。

UPDATE `ops_workspace_agent`
   SET `required_env_vars` = JSON_ARRAY_APPEND(
         COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
         '$',
         JSON_OBJECT(
           'env_var', 'GITLAB_TOKEN_GIT_SANGFOR_COM',
           'description', 'GitLab（https://example.internal）Personal Access Token，dfx-submit-product-issue 提交 issue 用',
           'type', 'codex_env'
         )
       )
 WHERE `is_builtin` = 1
   AND JSON_VALID(COALESCE(NULLIF(`required_env_vars`, ''), '[]'))
   AND JSON_CONTAINS(COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
                     JSON_OBJECT('env_var', 'GITLAB_TOKEN_GIT_SANGFOR_COM')) = 0;

UPDATE `ops_workspace_agent`
   SET `required_env_vars` = JSON_ARRAY_APPEND(
         COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
         '$',
         JSON_OBJECT(
           'env_var', 'GITLAB_TOKEN_MQ_CODE_SANGFOR_COM',
           'description', 'GitLab（http://example.internal）Personal Access Token，dfx-submit-product-issue 提交 issue 用',
           'type', 'codex_env'
         )
       )
 WHERE `is_builtin` = 1
   AND JSON_VALID(COALESCE(NULLIF(`required_env_vars`, ''), '[]'))
   AND JSON_CONTAINS(COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
                     JSON_OBJECT('env_var', 'GITLAB_TOKEN_MQ_CODE_SANGFOR_COM')) = 0;
