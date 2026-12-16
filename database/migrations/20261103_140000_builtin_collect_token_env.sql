-- 预置模板 dfx_env_ops 声明日志采集技能的 token 环境变量。
--
-- dfx-collect-log 的 ensure_token() 现在支持从环境变量 COLLECT_TOKEN 取 token，
-- 优先级在 --config 之后、configs/[sender_id].json 之前。执行机上的批次是
-- 无人值守的：没有这个变量时脚本会走到 input() 提示，会话里没人能回答，直接卡住。
--
-- 注入类型用 codex_env（默认）：写进 codex 配置的 shell_environment_policy.set，
-- 技能子进程能读到，写配置 + 重启 codex 子进程即生效。不用 system_env——
-- 那个要重启 daemon 才生效，会中断该机器上所有会话。
--
-- seedBuiltin 见到模板已存在就 return，所以已部署环境只能靠迁移拿到这个声明。
-- 追加而非覆盖：required_env_vars 可能被维护人手工调整过，只补缺失的那一条。

UPDATE `ops_workspace_agent`
   SET `required_env_vars` = JSON_ARRAY_APPEND(
         COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
         '$',
         JSON_OBJECT(
           'env_var', 'COLLECT_TOKEN',
           'description', '排障平台（example.internal）采集接口的 JWT Token，dfx-collect-log 用',
           'type', 'codex_env'
         )
       )
 WHERE `is_builtin` = 1
   AND JSON_VALID(COALESCE(NULLIF(`required_env_vars`, ''), '[]'))
   AND JSON_CONTAINS(COALESCE(NULLIF(`required_env_vars`, ''), '[]'),
                     JSON_OBJECT('env_var', 'COLLECT_TOKEN')) = 0;
