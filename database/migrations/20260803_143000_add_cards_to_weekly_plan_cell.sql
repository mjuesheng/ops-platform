-- weekly_plan_cell 新增 cards JSON 字段，存储结构化卡片数组。
-- 兼容性：现有数据 cards 默认 NULL，前端读取时按空数组处理；day_plan 字段保留以兼容旧数据。
-- cards JSON 结构：[{ status, status_text, name, owner, workload, remark }]，与 test_plan_card 字段对齐。

ALTER TABLE weekly_plan_cell
  ADD COLUMN cards json DEFAULT NULL COMMENT '当日计划/进展结构化卡片数组（与 day_plan 互为兼容，cards 优先）' AFTER day_plan;
