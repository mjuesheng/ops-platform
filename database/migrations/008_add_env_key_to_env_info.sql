-- env_info 加抽象环境键 env_key + 环境类型 env_type
-- 目的：与 hardware_db.environment 解耦，单节点环境（cluster_ip 为空）也能纳入管理
-- env_key 由适配层生成，集群 = 'cluster-{ip}'，单节点 = 'single-{hardware_db.environment.id}'

-- Step 1: 加 env_key + env_type 字段（不加 UNIQUE 约束，避免回填前冲突）
ALTER TABLE `env_info`
    ADD COLUMN `env_key` varchar(64) NOT NULL DEFAULT '' COMMENT '抽象环境键（与 hardware_db 解耦）' AFTER `cluster_ip`,
    ADD COLUMN `env_type` varchar(16) NOT NULL DEFAULT 'CLUSTER' COMMENT '环境类型：CLUSTER/SINGLE' AFTER `env_key`,
    MODIFY COLUMN `cluster_ip` varchar(64) NULL COMMENT '集群IP（仅集群环境有，单节点为 NULL）';

-- Step 2: 回填 env_key：现存所有环境都是集群型，按 cluster_ip 生成
UPDATE `env_info` SET `env_key` = CONCAT('cluster-', `cluster_ip`) WHERE `env_key` = '' AND `cluster_ip` IS NOT NULL AND `cluster_ip` != '';

-- Step 3: 加 UNIQUE 约束（此时 env_key 已唯一）
ALTER TABLE `env_info` ADD UNIQUE KEY `uk_env_key` (`env_key`);
