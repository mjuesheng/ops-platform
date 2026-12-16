-- 新增测试框架、产品仓库分支、产品仓库地址字段
ALTER TABLE `pipeline_config` ADD COLUMN `testclaw_product_branch` varchar(255) DEFAULT NULL COMMENT '产品仓库分支';
ALTER TABLE `pipeline_config` ADD COLUMN `testclaw_product_url` varchar(512) DEFAULT NULL COMMENT '产品仓库地址';
ALTER TABLE `pipeline_config` ADD COLUMN `git_repo` varchar(255) DEFAULT NULL COMMENT '测试框架';
