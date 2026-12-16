-- ACG 环境新增「前端密码」：控制台前端登录口令。
-- 与 SSH 密码（collect_password）、XASSOS 密码（acg_password）并存，三者互不派生。
-- 历史 ACG 环境按默认值 Admin@123 补齐；新建时由接口兜底写入同一默认值。
ALTER TABLE `env_info`
  ADD COLUMN `front_password` varchar(256) DEFAULT NULL
  COMMENT '前端密码（ACG 控制台前端登录口令，默认 Admin@123）'
  AFTER `acg_password`;

UPDATE `env_info`
   SET `front_password` = 'Admin@123'
 WHERE `platform_product_code` = 'acg'
   AND (`front_password` IS NULL OR `front_password` = '');
