-- 巡检日志表（inspection_log）新增 HCI ulog 字段
-- 用于巡检日志详情列展示：行为/对象/开始时间/结束时间/操作人/对象类型
-- 列表只展示 行为/对象/开始时间/错误码/描述，其他字段（对象类型/状态/操作人/结束时间/主机名）放在详情里

ALTER TABLE `inspection_log`
  ADD COLUMN `start_time` datetime DEFAULT NULL COMMENT '开始时间(HCI ulog)' AFTER `errcode_tracing`,
  ADD COLUMN `end_time` datetime DEFAULT NULL COMMENT '结束时间(HCI ulog)' AFTER `start_time`,
  ADD COLUMN `operator` varchar(128) DEFAULT NULL COMMENT '操作人(HCI ulog)' AFTER `end_time`;
