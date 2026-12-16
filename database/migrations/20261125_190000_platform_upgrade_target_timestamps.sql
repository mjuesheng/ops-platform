ALTER TABLE platform_upgrade_target
  ADD COLUMN created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER worker_id,
  ADD COLUMN started_at DATETIME NULL AFTER created_at,
  ADD COLUMN finished_at DATETIME NULL AFTER started_at,
  ADD COLUMN exit_code INT NULL AFTER finished_at;