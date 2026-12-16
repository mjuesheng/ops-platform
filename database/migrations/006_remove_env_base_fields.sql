-- 删除 env_info 中由 hardware_db 提供的基础信息字段
-- version/arch/cpu_model/storage_types 从 hardware_db.node/component_cpu 获取
-- tags 从 hardware_db.cluster 获取
-- status 改为从 hardware_db.cluster.cluster_status 映射，不再由本平台存储

ALTER TABLE `env_info`
  DROP COLUMN `version`,
  DROP COLUMN `cluster_version`,
  DROP COLUMN `arch`,
  DROP COLUMN `cpu_model`,
  DROP COLUMN `storage_types`,
  DROP COLUMN `tags`,
  DROP COLUMN `status`;