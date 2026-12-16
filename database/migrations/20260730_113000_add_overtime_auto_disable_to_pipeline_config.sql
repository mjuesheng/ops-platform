-- 流水线配置表新增"超时自动禁用"开关字段
-- 对应 CRH 流水线编辑界面的 is_overtime_auto_disable 字段（bool）
-- 集成到 dfx-ops-console 流水线批量编辑功能中，支持批量开启/关闭
ALTER TABLE `pipeline_config` ADD COLUMN `is_overtime_auto_disable` tinyint(1) DEFAULT 0 COMMENT '超时自动禁用流水线开关(0=关闭,1=开启)';
