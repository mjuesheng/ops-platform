-- ACG 环境 SSH 接入与探活字段（仅测试环境实施）
ALTER TABLE env_info
  ADD COLUMN ssh_port INT NULL COMMENT 'SSH 端口' AFTER env_type,
  ADD COLUMN ssh_user VARCHAR(64) NULL COMMENT 'SSH 用户' AFTER ssh_port,
  ADD COLUMN acg_password VARCHAR(512) NULL COMMENT 'ACG XASSOS 登录密码' AFTER ssh_user,
  ADD COLUMN acg_username VARCHAR(128) NULL COMMENT 'ACG XASSOS 登录账号' AFTER acg_password,
  ADD COLUMN probe_status VARCHAR(16) NULL COMMENT '探活状态 online/offline' AFTER acg_username,
  ADD COLUMN probe_at DATETIME NULL COMMENT '最近探活时间' AFTER probe_status,
  ADD COLUMN probe_error VARCHAR(512) NULL COMMENT '最近探活错误' AFTER probe_at,
  ADD COLUMN node_ips TEXT NULL COMMENT '探活采集的节点 IP 列表(JSON)' AFTER probe_error,
  ADD COLUMN arch VARCHAR(16) NULL COMMENT '探活采集的架构' AFTER node_ips,
  ADD COLUMN node_count INT NULL COMMENT '探活采集的节点数' AFTER arch,
  ADD COLUMN env_usage VARCHAR(256) NULL COMMENT '环境用途' AFTER node_count,
  ADD COLUMN env_user VARCHAR(128) NULL COMMENT '环境使用人' AFTER env_usage;
