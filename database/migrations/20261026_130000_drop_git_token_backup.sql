-- 删除 ops_git_token 的备份表
--
-- 20261026_110000_drop_git_token.sql 在删旧表前先备份到了
-- ops_git_token_backup_20261026。实测该备份为空（旧表在设计期就未进生产，
-- 调试环境里也没有数据），保留它只会让后来的人误以为有历史数据要捡。
--
-- 确认无数据后才允许删：若某个环境的备份里确实有行，本迁移会报错停下，
-- 不会静默丢掉数据——那种情况需要人工先决定怎么处理。

-- 兼容性：源表不存在的环境不会生成备份表，这里先判断存在性再计数，
-- 避免 "Table doesn't exist" 让启动迁移失败、服务反复重启。

SET @backup_exists := (
  SELECT COUNT(*) FROM information_schema.tables
  WHERE table_schema = DATABASE() AND table_name = 'ops_git_token_backup_20261026'
);

SET @count_sql := IF(@backup_exists > 0,
  'SET @backup_rows := (SELECT COUNT(*) FROM `ops_git_token_backup_20261026`)',
  'SET @backup_rows := 0');

PREPARE count_stmt FROM @count_sql;
EXECUTE count_stmt;
DEALLOCATE PREPARE count_stmt;

-- 有数据就主动失败（MySQL 没有 assert，用除零触发 error 阻断执行）
SET @guard := IF(@backup_rows = 0, 1, (SELECT 1 UNION ALL SELECT 2));

DROP TABLE IF EXISTS `ops_git_token_backup_20261026`;
