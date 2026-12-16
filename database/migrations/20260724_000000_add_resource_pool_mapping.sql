-- 资源池映射表：记录 dfx-ops-console 环境与资源池中 resource 的对应关系
-- 用于：本地环境 ↔ 资源池集群 RESOURCE._id 的双向查询
-- 字段说明：
--   cluster_ip     环境集群 IP（与 env_info.cluster_ip / cluster.cluster_ip 对应）
--   resource_id    资源池中 RESOURCE._id（UUID）
--   product        产品类型（hci/scp/ske 等），默认 hci
--   registered_by  注册人工号
--   registered_at  注册时间
CREATE TABLE IF NOT EXISTS resource_pool_mapping (
  id int NOT NULL AUTO_INCREMENT,
  cluster_ip varchar(64) NOT NULL COMMENT '环境集群 IP',
  resource_id varchar(64) NOT NULL COMMENT '资源池中的 RESOURCE._id',
  product varchar(32) NOT NULL DEFAULT 'hci' COMMENT '产品类型',
  registered_by varchar(64) DEFAULT NULL COMMENT '注册人工号',
  registered_at datetime DEFAULT CURRENT_TIMESTAMP COMMENT '注册时间',
  create_time datetime DEFAULT CURRENT_TIMESTAMP,
  update_time datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_cluster_ip (cluster_ip),
  UNIQUE KEY uk_resource_id (resource_id),
  KEY idx_product (product)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='资源池映射表';
