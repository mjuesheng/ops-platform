-- 删除 user_csc_runtime：token 与目录归属已并入 ops_workspace_agent_runtime
--
-- 前置（20261023_100000 已完成）：加 6 个 token 列并按工号回填；
-- 代码侧已不再读写本表（getRuntimes / getValidToken / init 全部改指绑定表）。
--
-- 先整表备份，再 DROP。备份表不参与业务，只留作回查与人工恢复依据。
-- 如果备份表已存在（重复执行），先删掉再重建，避免 CREATE 报错。

DROP TABLE IF EXISTS `user_csc_runtime_bak`;
CREATE TABLE `user_csc_runtime_bak` LIKE `user_csc_runtime`;
INSERT INTO `user_csc_runtime_bak` SELECT * FROM `user_csc_runtime`;

DROP TABLE `user_csc_runtime`;
