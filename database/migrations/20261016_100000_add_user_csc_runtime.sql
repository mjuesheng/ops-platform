-- csc 运行时绑定表：按 (employee_id, device_id) 存 shenma 设备→工作区映射 + 云端 token
--
-- 背景：用户在 dfx-ops-console 配置 csc（CoStrict 运行时）后，平台需持有该用户的云端 token
-- 与 shenma 设备/工作空间映射，才能复用 shenma cloud proxy 读写该用户运行时的 AI 会话。
--
-- 设计要点：
--   * token 是用户级的（同一工号在多台机器上 subject 一致），但工作空间是每设备一个
--     （一人多台 → 多行），故独立成表，不污染 user_config.config_value（该 blob 被
--     ops.js loadCscConfigForMaintainer 直接 JSON.parse，不能塞嵌套结构）。
--   * 唯一键 uk_emp_device 保证同一用户的同一设备只一行，重复 bootstrap 幂等。
--
-- CREATE TABLE IF NOT EXISTS，重复执行安全。

CREATE TABLE IF NOT EXISTS `user_csc_runtime` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `employee_id` VARCHAR(32) NOT NULL COMMENT '工号（IDTrust name 字段）',
  `employee_name` VARCHAR(64) NULL COMMENT '姓名',
  `cloud_ip` VARCHAR(64) NOT NULL COMMENT 'csc 运行时机器 IP',
  `daemon_id` VARCHAR(128) NULL COMMENT 'cs-cloud daemon_id（长 hex，设备真实身份）',
  `device_id` VARCHAR(64) NULL COMMENT 'shenma 短 uuid（devices[].id）',
  `workspace_id` VARCHAR(64) NULL COMMENT 'shenma workspace id',
  `workspace_name` VARCHAR(128) NULL COMMENT '工作区名（固定 dfx_env_ops）',
  `workspace_path` VARCHAR(255) NULL COMMENT '工作区目录物理路径',
  `is_default` TINYINT NOT NULL DEFAULT 0 COMMENT '是否该用户默认运行时（一人多台时）',
  `shenma_token` TEXT NULL COMMENT 'casdoor access_token（JWT）',
  `shenma_refresh_token` TEXT NULL COMMENT 'casdoor refresh_token',
  `token_state` VARCHAR(256) NULL COMMENT 'casdoor state（刷新用）',
  `base_url` VARCHAR(128) NULL COMMENT 'shenma base_url',
  `token_expiry_at` DATETIME NULL COMMENT 'access_token exp（解码得出）',
  `lk_key` VARCHAR(256) NULL COMMENT 'cs-cloud 本地控制面 lk-key（备用直连）',
  `status` VARCHAR(32) NOT NULL DEFAULT 'pending'
    COMMENT 'pending/ok/no_auth/user_mismatch/refresh_failed/device_unresolved/create_failed',
  `last_error` VARCHAR(512) NULL COMMENT '最近一次失败原因',
  `create_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `update_time` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_emp_device` (`employee_id`, `device_id`),
  KEY `idx_employee_id` (`employee_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='csc 运行时 shenma 设备/工作区绑定与云端 token';
