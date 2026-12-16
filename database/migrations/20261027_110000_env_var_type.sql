-- required_env_vars 的每条声明新增 `type`（注入方式），并带 `path`（仅 file 用）
--
-- 结构变化（JSON 内部，无 DDL 主体）：
--   改前： [{"env_var":"OPS_WIKI_TOKEN","description":"经验库 token"}]
--   改后： [{"env_var":"OPS_WIKI_TOKEN","description":"经验库 token","type":"codex_env"}]
--   可选： {"env_var":"...","type":"file","path":"/root/.ops-experience/token"}
--
-- `type` 取值（见 Service/dfx_platform/inject/）：
--   codex_env    写 codex 的 [shell_environment_policy.set]，技能子进程能读到
--   file         写成一个文件（600），技能按约定路径读
--   git_config   写 ~/.git-credentials + credential.helper=store
--   system_env   写 /etc/profile.d/*.sh（需重启 daemon 才生效，风险最高）
--
-- **老数据不需要 UPDATE**：读取时缺 `type` 一律按 `codex_env` 处理
-- （`normalizeType` 兜底），所以存量模板照旧工作。这里只改列注释说明新结构。
--
-- 本迁移不做数据回填，避免把"缺省即默认"这个语义固化进库里——
-- 将来默认值若要变，改代码即可，不用再改一遍历史数据。

ALTER TABLE `ops_workspace_agent`
    MODIFY COLUMN `required_env_vars` JSON NULL
        COMMENT '模板声明的环境变量需求 [{"env_var","description","type","path?"}]；type 缺省 codex_env';
