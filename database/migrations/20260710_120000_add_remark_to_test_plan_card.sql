-- test_plan_card 新增 remark 字段，用于周计划编辑器中的"备注"项。
-- 兼容性：现有数据 remark 默认 NULL，不影响读取；新写入按需填入。
ALTER TABLE test_plan_card
  ADD COLUMN remark varchar(500) DEFAULT NULL COMMENT '备注（周计划进展段填写）' AFTER status_text;
