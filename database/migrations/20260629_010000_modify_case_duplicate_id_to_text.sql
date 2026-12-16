-- case_duplicate_id 改为 TEXT 以存储 JSON 数组（多个用例副本 ID）
ALTER TABLE `case_failure` MODIFY COLUMN `case_duplicate_id` text DEFAULT NULL;
