CREATE TABLE IF NOT EXISTS platform_monitor_binding (
  env_id INT NOT NULL,
  cluster_ip VARCHAR(64) NOT NULL,
  product_code VARCHAR(64) NOT NULL,
  remote_id VARCHAR(128) NOT NULL,
  cluster VARCHAR(160) NOT NULL,
  PRIMARY KEY (env_id),
  UNIQUE KEY platform_monitor_remote (remote_id),
  KEY platform_monitor_product (product_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS platform_monitor_attempt (
  id CHAR(36) NOT NULL,
  env_id INT NOT NULL,
  product_code VARCHAR(64) NOT NULL,
  cluster_ip VARCHAR(64) NOT NULL,
  actor VARCHAR(128) NOT NULL,
  operation VARCHAR(16) NOT NULL,
  state VARCHAR(24) NOT NULL,
  steps_json LONGTEXT NOT NULL,
  active_env_id INT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY platform_monitor_busy (active_env_id),
  KEY platform_monitor_attempt_product (product_code,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

