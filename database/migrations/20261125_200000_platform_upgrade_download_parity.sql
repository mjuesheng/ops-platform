-- ACG 下载任务补齐参考平台展示字段：下载地址、落盘路径、架构。
ALTER TABLE platform_upgrade_download
  ADD COLUMN url VARCHAR(1024) NULL AFTER product_code,
  ADD COLUMN target_path VARCHAR(512) NULL AFTER filename,
  ADD COLUMN arch VARCHAR(16) NULL AFTER target_path;
