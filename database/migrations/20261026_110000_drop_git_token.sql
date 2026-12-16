-- 删除上一版遗留的 git 专用凭据表 ops_git_token
--
-- 背景：凭据表已演进为通用的 ops_credential（见 20261026_100000_credential.sql），
-- provider 区分服务，gitlab 只是其中一个值。ops_git_token 不再被任何代码引用。
--
-- 顺序说明：20261026_100000_credential.sql 里的 ops_credential 是**新建**的独立表，
-- 不是从 ops_git_token 改名而来（因为原表在设计期就只在调试环境出现过、且为空）。
-- 因此这里无需搬迁数据，直接删除即可。
--
-- 若某个环境的 ops_git_token 里确实有数据，本迁移不会静默丢弃：
-- 先备份到 ops_git_token_backup_20261026，再删原表。
--
-- 兼容性：部分环境（如调试环境）从未建过 ops_git_token。此时直接
-- CREATE TABLE ... AS SELECT 会因源表不存在报错，导致服务启动迁移失败后
-- 反复重启。这里先用 information_schema 判断，源表不存在就跳过备份。

SET @src_exists := (
  SELECT COUNT(*) FROM information_schema.tables
  WHERE table_schema = DATABASE() AND table_name = 'ops_git_token'
);

SET @backup_sql := IF(@src_exists > 0,
  'CREATE TABLE IF NOT EXISTS `ops_git_token_backup_20261026` AS SELECT * FROM `ops_git_token`',
  'DO 0');

PREPARE backup_stmt FROM @backup_sql;
EXECUTE backup_stmt;
DEALLOCATE PREPARE backup_stmt;

DROP TABLE IF EXISTS `ops_git_token`;
