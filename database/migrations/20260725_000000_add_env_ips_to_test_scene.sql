-- 测试场景新增 env_ips 字段
-- 用于在场景级配置定时任务时统一指定要跑的环境列表，
-- 不再依赖各流水线单独配置的 env_ips

ALTER TABLE `test_scene`
    ADD COLUMN `env_ips` varchar(500) DEFAULT '' COMMENT '场景级环境 IP 列表（逗号分隔，如 198.51.100.67,198.51.100.56）'
    AFTER `description`;
