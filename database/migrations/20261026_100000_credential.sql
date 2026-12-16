-- 平台凭据统一管理：按「服务标识 + 地址 + 归属人 + 名称」存，服务端可读
--
-- 为什么需要这张表：
--  - 原来 token 存在浏览器 cookie（`gitlab_tokens`，{domain: token}），只有
--    前端能读。执行机上的技能要拉经验库/知识库，拿不到任何人的 cookie；
--  - 平台侧推送经验库用的是环境变量里的单一 token，无法追溯到具体的人；
--  - 目标：一个服务地址一份有效凭据，既能给技能用，也能让 commit 归到人。
--
-- 为什么是通用表而不是 git 专用表：
--  - CRH / 千流 / 采集 JWT / DIM 机器人 / SMTP / IDTrust 等凭据眼下仍散落在
--    yaml 里，且以明文提交进了仓库。若表只为 GitLab 而建，就永远只能覆盖一半问题。
--  - 用 provider 区分服务，新接入一个服务只是多一个 provider 值，不需要建新表。
--    目前只启用了 provider='gitlab'，其余预留。
--
-- 设计要点：
--  - provider = 服务标识（gitlab/crh/qianliu/collect/dim/...）。
--  - owner_id = 工号。为空表示「平台共享凭据」，供无人值守的自动同步使用；
--    非空表示某人的个人凭据，优先级高于共享凭据。
--  - scope = read / write。只读凭据不能用于 push；写入路径必须取 write。
--    这是 git 语境的语义；其他 provider 若不区分读写，忽略此列即可。
--  - secret 明文存库是**已知的妥协**：库本身需要同等级的保护，且绝不能
--    出现在日志、API 响应、错误信息里。取用时统一走脱敏出口。
--  - **一个用户在同一 provider+host 下可以有多条凭据**（不同项目/不同权限/
--    不同用途），所以唯一键是 UNIQUE(provider, host, owner_id, label)，label
--    是用户自己起的名字（如 "日常"/"只读"/"某项目"）。同一 label 重复保存
--    就是更新那一条。共享凭据用 owner_id='' 区分（MySQL 唯一索引允许多个
--    NULL，所以不用 NULL）。
--  - is_default: 同一 provider+host+owner 下取用时优先用它。允许 0 条默认
--    （按 id 取最新）。
--  - secret_type 只是给人看的语义标注（token/password/client_secret/jwt），
--    不参与任何判定——怎么用由各 provider 的调用方决定。
--  - extra_json 承载 provider 自己的附加字段（GitLab 的 scope、IDTrust 的
--    client_id 等），只做透传，不参与取用排序。
--  - checked_at / check_error 记录最近一次连通性验证，便于页面显示凭据是否失效。

CREATE TABLE IF NOT EXISTS `ops_credential` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `provider` VARCHAR(64) NOT NULL DEFAULT 'gitlab' COMMENT '服务标识，如 gitlab/crh/qianliu/collect/dim',
  `host` VARCHAR(191) NOT NULL DEFAULT '' COMMENT '服务地址或域名，如 example.internal；单例密钥留空',
  `owner_id` VARCHAR(128) NOT NULL DEFAULT '' COMMENT '工号；空串=平台共享凭据',
  `owner_name` VARCHAR(128) NULL COMMENT '显示名，仅用于展示',
  `label` VARCHAR(64) NOT NULL DEFAULT 'default' COMMENT '同一人同服务多份凭据的自取名（日常/只读/项目名…）',
  `secret` VARCHAR(1024) NOT NULL COMMENT '凭据明文（token/密码/密钥），受库权限保护',
  `secret_type` VARCHAR(32) NOT NULL DEFAULT 'token' COMMENT 'token/password/client_secret/jwt，仅作语义标注',
  `username` VARCHAR(128) NOT NULL DEFAULT 'oauth2' COMMENT 'HTTP Basic 用户名；git 用 oauth2，其余可空',
  `extra_json` TEXT NULL COMMENT 'provider 附加字段（scope/client_id/base_url 等），JSON，仅透传',
  `is_default` TINYINT NOT NULL DEFAULT 0 COMMENT '1=同一 provider+host+owner 下取用优先',
  `note` VARCHAR(255) NULL COMMENT '备注，如来源与用途',
  `enabled` TINYINT NOT NULL DEFAULT 1 COMMENT '1 启用；0 停用（保留记录）',
  `checked_at` DATETIME NULL COMMENT '最近一次验证时间',
  `check_error` VARCHAR(512) NULL COMMENT '最近一次验证失败原因（已脱敏）',
  `created_by` VARCHAR(128) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_credential_provider_host_owner_label` (`provider`, `host`, `owner_id`, `label`),
  KEY `idx_credential_lookup` (`provider`, `host`, `owner_id`, `enabled`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='平台凭据（按服务标识 + 地址 + 归属人；供技能同步与平台推送）';

-- 本表由 git 专用表演进而来（原名 ops_git_token）。原表在设计期就未进生产，
-- 这里不再做数据搬迁；若某个环境已手工建过 ops_git_token，可自行 DROP。
