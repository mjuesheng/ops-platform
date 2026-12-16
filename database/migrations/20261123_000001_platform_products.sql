-- env_info.id is the local identity. Imported environments stay unassigned until there is evidence.
SET @column_exists = (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE()
  AND table_name='env_info' AND column_name='platform_product_code');
SET @ddl = IF(@column_exists=0, 'ALTER TABLE env_info ADD COLUMN platform_product_code VARCHAR(64) NULL, ADD INDEX idx_env_platform_product(platform_product_code)', 'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS platform_module_session (
  token_hash CHAR(64) CHARACTER SET ascii NOT NULL PRIMARY KEY,
  subject VARCHAR(128) NOT NULL,
  expires_at DATETIME NOT NULL,
  KEY idx_platform_session_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

