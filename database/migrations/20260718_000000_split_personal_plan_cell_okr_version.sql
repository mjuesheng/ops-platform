-- personal_plan_cell 拆字段：content → okr_content（可编辑）+ version_content（保留列、本期不写）
-- 旧数据原样保留：CHANGE COLUMN 改名不丢数据，原 content 文本成为 okr_content
-- version_content 由后端实时 JOIN test_plan_card 生成、不持久化；保留列仅为未来扩展

ALTER TABLE personal_plan_cell
  CHANGE COLUMN content okr_content text COMMENT 'OKR事项正文（可编辑，自由多行文本）',
  ADD COLUMN version_content text COMMENT '版本事项汇总正文（保留列，本期由后端实时 JOIN 生成，不写入）' AFTER okr_content;
