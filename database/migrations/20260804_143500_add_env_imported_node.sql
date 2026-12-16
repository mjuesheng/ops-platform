-- 新增 env_imported_node 表：记录环境导入时选中的节点子集
-- dfx-ops-console 不存节点的静态业务字段（manage_ip/brand/esn 等），只记录"被选中的 node_id"
-- 节点详情使用时从 hardware_db 实时查

CREATE TABLE IF NOT EXISTS `env_imported_node` (
  `id`          BIGINT AUTO_INCREMENT PRIMARY KEY,
  `env_key`     VARCHAR(128) NOT NULL COMMENT 'ops env_info.env_key，如 cluster-198.51.100.49 / single-42',
  `node_id`     BIGINT NOT NULL COMMENT 'hardware_db.node.id',
  `imported_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uk_env_node` (`env_key`, `node_id`),
  KEY `idx_env_key` (`env_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT '环境导入时选中的节点子集';
