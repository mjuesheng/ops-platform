-- 巡检记录保存会话所在的执行机（daemon），后台任务不再需要反查维护人。
--
-- 下发时平台已经拿着运行时行（daemon_id / employee_id 都在上面），把这个事实记进
-- 记录即可。看门狗读消息时直接按 daemon 取 token 转发，不需要维护人、不需要
-- hardware_db、更不需要「当前登录用户」。
--
-- 旧记录该列为空：回退到按 cluster_ip 反查维护人（见 ops_session_access）。

ALTER TABLE `testclaw_results_new`
    ADD COLUMN `codex_daemon_id` varchar(128) DEFAULT NULL
        COMMENT '会话所在执行机的 daemon_id（下发时写入，后台任务据此直连会话）' AFTER `codex_thread_id`,
    ADD COLUMN `codex_employee_id` varchar(64) DEFAULT NULL
        COMMENT '会话所属执行机运行时的工号（取 token 用，与 daemon 同源同一次下发）' AFTER `codex_daemon_id`;
