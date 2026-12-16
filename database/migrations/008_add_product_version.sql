-- 在 env_info 表新增 product_version 字段
-- 版本信息通过定时任务从 hardware_db.node/vnode 表同步，避免跨库实时查询

ALTER TABLE `env_info` ADD COLUMN `product_version` varchar(128) DEFAULT NULL COMMENT '产品版本（定时从hardware_db同步）';
