-- 扩大 result_summary 字段长度
-- 问题：varchar(256) 无法存储脚本巡检的完整输出（可能包含 JSON 或长文本）
-- 解决：改为 text 类型，无长度限制
ALTER TABLE inspection_items MODIFY COLUMN result_summary TEXT COMMENT '结果摘要';