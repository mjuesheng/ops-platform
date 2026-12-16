CREATE TABLE IF NOT EXISTS platform_upgrade_package (
  id CHAR(36) PRIMARY KEY, product_code VARCHAR(64) NOT NULL, version VARCHAR(90) NOT NULL,
  filename VARCHAR(240) NOT NULL, sha256 CHAR(64) NOT NULL, size_bytes BIGINT UNSIGNED NOT NULL,
  created_by VARCHAR(128) NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  retired_at DATETIME NULL, KEY idx_product_packages(product_code, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS platform_upgrade_batch (
  id CHAR(36) PRIMARY KEY, product_code VARCHAR(64) NOT NULL, name VARCHAR(128) NOT NULL,
  package_id CHAR(36) NULL, dry_run TINYINT NOT NULL DEFAULT 0,
  request_key CHAR(36) NOT NULL, input_sha CHAR(64) NOT NULL,
  created_by VARCHAR(128) NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_upgrade_request(product_code,created_by,request_key), KEY idx_upgrade_batch(product_code,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS platform_upgrade_target (
  id CHAR(36) PRIMARY KEY, batch_id CHAR(36) NOT NULL, env_id BIGINT NOT NULL,
  cluster_ip VARCHAR(64) NOT NULL, active_ip VARCHAR(64) NULL, legacy_id BIGINT NULL,
  status VARCHAR(24) NOT NULL, message VARCHAR(1024) NULL, pid BIGINT NULL,
  worker_id VARCHAR(160) NOT NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_upgrade_active_target(active_ip), KEY idx_upgrade_batch_targets(batch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS platform_upgrade_download (
  id CHAR(36) PRIMARY KEY, product_code VARCHAR(64) NOT NULL, filename VARCHAR(240) NOT NULL,
  published_sha CHAR(64) NULL,
  active_file VARCHAR(240) NULL, status VARCHAR(24) NOT NULL, bytes_done BIGINT UNSIGNED NOT NULL DEFAULT 0,
  total_bytes BIGINT UNSIGNED NULL, message VARCHAR(512), created_by VARCHAR(128) NOT NULL, worker_id VARCHAR(160) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_platform_download_active(active_file), KEY idx_product_download(product_code,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

