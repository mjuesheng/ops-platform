-- 新增主机监控展示项字段
-- 用于控制监控详情页展示哪些主机指标（CPU/内存/磁盘/网络等）
ALTER TABLE env_info ADD COLUMN monitor_metrics VARCHAR(128) DEFAULT NULL COMMENT '主机监控展示项，逗号分隔：cpu,mem,disk,net,load';