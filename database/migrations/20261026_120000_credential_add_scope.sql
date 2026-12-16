-- 补上 ops_credential.scope
--
-- 20261026_100000_credential.sql 的注释里描述了 scope（read/write，git 语境：
-- 只读凭据不能用于 push），但列定义漏了。store.find 在 provider='gitlab' 时
-- 会按 scope 过滤，没有这列会直接报 Unknown column。
--
-- 默认 read：既有行（如有）都是只读用途，写入路径会显式传 write。

ALTER TABLE `ops_credential`
  ADD COLUMN `scope` VARCHAR(16) NOT NULL DEFAULT 'read'
    COMMENT 'read/write（git 语境：只读凭据不能用于 push）'
    AFTER `extra_json`;
